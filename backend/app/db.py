"""SQLite persistence + tamper-evident, append-only audit log."""
import hashlib
import json
import os
import sqlite3
from datetime import datetime, timezone

DB_PATH = os.getenv("RECONLY_DB", os.path.join(os.path.dirname(__file__), "..", "data", "reconly.db"))
S3_STATE_BUCKET = os.getenv("S3_STATE_BUCKET", "")
S3_STATE_KEY = os.getenv("S3_STATE_KEY", "finsync.db")
_s3_client = None
_last_etag = None


def _s3():
    global _s3_client
    if _s3_client is None and S3_STATE_BUCKET:
        import boto3
        _s3_client = boto3.client("s3")
    return _s3_client


def _pull_state(path: str):
    global _last_etag
    if not S3_STATE_BUCKET or path == ":memory:":
        return
    try:
        c = _s3()
        head = c.head_object(Bucket=S3_STATE_BUCKET, Key=S3_STATE_KEY)
        etag = head.get("ETag")
        if etag and etag == _last_etag and os.path.exists(path):
            return
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        tmp = path + ".dl"
        c.download_file(S3_STATE_BUCKET, S3_STATE_KEY, tmp)
        os.replace(tmp, path)
        _last_etag = etag
    except Exception:
        pass


def _push_state(path: str):
    global _last_etag
    if not S3_STATE_BUCKET or path == ":memory:" or not os.path.exists(path):
        return
    try:
        c = _s3()
        with open(path, "rb") as f:
            resp = c.put_object(Bucket=S3_STATE_BUCKET, Key=S3_STATE_KEY, Body=f.read())
        _last_etag = resp.get("ETag")
    except Exception:
        pass


class _SyncedConn:
    """Thin proxy around sqlite3.Connection that pushes commits to S3 when S3_STATE_BUCKET is configured."""
    def __init__(self, inner: sqlite3.Connection, path: str):
        self._inner = inner
        self._path = path

    def commit(self):
        self._inner.commit()
        _push_state(self._path)

    def __getattr__(self, name):
        return getattr(self._inner, name)

SCHEMA = """
CREATE TABLE IF NOT EXISTS customers(
  customer_id TEXT PRIMARY KEY, name TEXT NOT NULL, aliases TEXT DEFAULT '[]', virtual_account TEXT);
CREATE TABLE IF NOT EXISTS invoices(
  invoice_id TEXT PRIMARY KEY, customer_id TEXT NOT NULL, original_amount REAL NOT NULL,
  outstanding_amount REAL NOT NULL, currency TEXT NOT NULL, issue_date TEXT, due_date TEXT,
  status TEXT NOT NULL DEFAULT 'OPEN');
CREATE TABLE IF NOT EXISTS payments(
  payment_id TEXT PRIMARY KEY, seq INTEGER, bank_txn_id TEXT, payer_name TEXT, virtual_account TEXT,
  payer_id TEXT, payer_basis TEXT, amount REAL NOT NULL, currency TEXT NOT NULL, payment_date TEXT,
  reference TEXT, remittance_text TEXT, extraction TEXT, rejected TEXT DEFAULT '[]',
  flags TEXT DEFAULT '[]', status TEXT NOT NULL DEFAULT 'RECEIVED', duplicate_of TEXT,
  clarification TEXT, approved_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS candidates(
  candidate_id INTEGER PRIMARY KEY AUTOINCREMENT, payment_id TEXT NOT NULL, rank INTEGER, kind TEXT,
  allocations TEXT, score INTEGER, breakdown TEXT, evidence TEXT, conflicts TEXT, explanation TEXT,
  explanation_source TEXT, status TEXT NOT NULL DEFAULT 'OPEN', override_reason TEXT);
CREATE TABLE IF NOT EXISTS ledger_entries(
  entry_id INTEGER PRIMARY KEY AUTOINCREMENT, idempotency_key TEXT UNIQUE NOT NULL, payment_id TEXT NOT NULL,
  candidate_id INTEGER NOT NULL, allocations TEXT, status TEXT NOT NULL, posted_at TEXT, posted_by TEXT,
  reversed_at TEXT, reversed_by TEXT, reversal_reason TEXT);
CREATE TABLE IF NOT EXISTS golden(
  payment_id TEXT PRIMARY KEY, scenario TEXT, category TEXT, expected_status TEXT, expected_allocations TEXT,
  min_candidates INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS audit_events(
  event_id INTEGER PRIMARY KEY AUTOINCREMENT, entity_id TEXT, entity_type TEXT, action TEXT, actor_id TEXT,
  ts TEXT, previous_status TEXT, new_status TEXT, detail TEXT, evidence_reference TEXT, prev_hash TEXT, hash TEXT);
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_events
BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_events
BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END;
"""

TABLES = ["audit_events", "ledger_entries", "candidates", "golden", "payments", "invoices", "customers"]


def now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def connect(path=None):
    path = path or DB_PATH
    if path != ":memory:":
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        _pull_state(path)
    conn = sqlite3.connect(path, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.executescript(SCHEMA)
    if S3_STATE_BUCKET and path != ":memory:":
        return _SyncedConn(conn, path)
    return conn


def reset(conn):
    for t in TABLES:
        conn.execute(f"DROP TABLE IF EXISTS {t}")
    conn.executescript(SCHEMA)
    conn.commit()


def audit(conn, entity_id, entity_type, action, actor, prev=None, new=None, detail=None, evidence=None):
    last = conn.execute("SELECT hash FROM audit_events ORDER BY event_id DESC LIMIT 1").fetchone()
    prev_hash = last["hash"] if last else "GENESIS"
    ts = now()
    detail_s = json.dumps(detail or {}, sort_keys=True, default=str)
    payload = "|".join(str(x) for x in (prev_hash, entity_id, entity_type, action, actor, ts, prev, new, detail_s, evidence))
    h = hashlib.sha256(payload.encode()).hexdigest()
    conn.execute(
        "INSERT INTO audit_events(entity_id,entity_type,action,actor_id,ts,previous_status,new_status,detail,"
        "evidence_reference,prev_hash,hash) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
        (entity_id, entity_type, action, actor, ts, prev, new, detail_s, evidence, prev_hash, h))


def verify_audit_chain(conn):
    prev_hash, n = "GENESIS", 0
    for r in conn.execute("SELECT * FROM audit_events ORDER BY event_id"):
        payload = "|".join(str(x) for x in (prev_hash, r["entity_id"], r["entity_type"], r["action"], r["actor_id"],
                                            r["ts"], r["previous_status"], r["new_status"], r["detail"], r["evidence_reference"]))
        if r["prev_hash"] != prev_hash or hashlib.sha256(payload.encode()).hexdigest() != r["hash"]:
            return {"valid": False, "broken_at": r["event_id"], "events": n}
        prev_hash, n = r["hash"], n + 1
    return {"valid": True, "events": n}


def rows(cur):
    return [dict(r) for r in cur.fetchall()]
