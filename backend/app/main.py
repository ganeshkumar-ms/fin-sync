"""RECONLY API (FastAPI). Mock IAM: identity comes from X-User / X-Role headers (replace with SSO/IAM in production)."""
import csv
import io
import json
import os

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import ai, db, engine, evaluate, guardrails, seed, workflow

app = FastAPI(title="Fin Sync — Smart Invoice Matching", version="1.0")
FRONTEND_DIST = os.path.join(os.path.dirname(__file__), "..", "..", "frontend", "dist")


def get_conn():
    conn = db.connect()
    try:
        yield conn
    finally:
        conn.close()


class Actor:
    def __init__(self, x_user: str = Header("user3"), x_role: str = Header("drafter")):
        self.user, self.role = x_user, x_role if x_role in workflow.ROLE_PERMS else "drafter"


@app.exception_handler(workflow.WorkflowError)
async def wf_handler(_, e: workflow.WorkflowError):
    return JSONResponse(status_code=e.status, content={"detail": e.message, "code": e.code})


@app.on_event("startup")
def startup():
    conn = db.connect()
    if conn.execute("SELECT COUNT(*) n FROM payments").fetchone()["n"] == 0:
        seed.load_demo(conn)
        engine.run_matching(conn, use_llm_explain=False)
    conn.close()


def _j(v, default=None):
    return json.loads(v) if v else default


def _payment_row(p):
    p["flags"] = _j(p["flags"], [])
    p["extraction"] = _j(p["extraction"])
    p["rejected"] = _j(p["rejected"], [])
    return p


@app.get("/api/health")
def health(conn=Depends(get_conn)):
    return {"ok": True, "ai": ai.status(), "guardrails": guardrails.status(), "audit_chain": db.verify_audit_chain(conn)}


@app.get("/api/summary")
def summary(conn=Depends(get_conn)):
    counts = {r["status"]: r["n"] for r in conn.execute("SELECT status, COUNT(*) n FROM payments GROUP BY status")}
    total = sum(counts.values())
    awaiting_by_currency = {
        r["currency"]: r["s"]
        for r in conn.execute(
            "SELECT currency, COALESCE(SUM(amount),0) s FROM payments "
            "WHERE status IN ('SUGGESTED','NEEDS_REVIEW','APPROVED') GROUP BY currency ORDER BY s DESC"
        )
    }
    posted_by_currency = {
        r["currency"]: r["s"]
        for r in conn.execute(
            "SELECT currency, COALESCE(SUM(amount),0) s FROM payments "
            "WHERE status='POSTED' GROUP BY currency ORDER BY s DESC"
        )
    }
    open_inv_count = conn.execute("SELECT COUNT(*) n FROM invoices WHERE outstanding_amount>0").fetchone()["n"]
    open_invoice_by_currency = {
        r["currency"]: r["s"]
        for r in conn.execute(
            "SELECT currency, COALESCE(SUM(outstanding_amount),0) s FROM invoices "
            "WHERE outstanding_amount>0 GROUP BY currency ORDER BY s DESC"
        )
    }
    return {"total": total, "counts": counts,
            "pending_approvals": counts.get("SUGGESTED", 0) + counts.get("NEEDS_REVIEW", 0),
            "ambiguous": conn.execute("SELECT COUNT(DISTINCT payment_id) n FROM candidates WHERE conflicts LIKE '%AMBIGUOUS%'").fetchone()["n"],
            "awaiting_by_currency": awaiting_by_currency,
            "posted_by_currency": posted_by_currency,
            "open_invoices": open_inv_count,
            "open_invoice_by_currency": open_invoice_by_currency,
            "audit_events": conn.execute("SELECT COUNT(*) n FROM audit_events").fetchone()["n"]}


@app.get("/api/payments")
def list_payments(status: str = None, q: str = None, conn=Depends(get_conn)):
    sql, args = "SELECT p.*, (SELECT MAX(score) FROM candidates c WHERE c.payment_id=p.payment_id) top_score, " \
                "(SELECT COUNT(*) FROM candidates c WHERE c.payment_id=p.payment_id) n_candidates FROM payments p WHERE 1=1", []
    if status and status != "all":
        sql += " AND p.status=?"
        args.append(status)
    if q:
        sql += " AND (p.payment_id LIKE ? OR p.payer_name LIKE ? OR p.bank_txn_id LIKE ?)"
        args += [f"%{q}%"] * 3
    out = []
    for p in db.rows(conn.execute(sql + " ORDER BY p.seq", args)):
        p = _payment_row(p)
        p.pop("remittance_text", None)
        top = conn.execute("SELECT allocations FROM candidates WHERE payment_id=? AND status!='SUPERSEDED' ORDER BY rank LIMIT 1", (p["payment_id"],)).fetchone()
        p["top_invoices"] = [a["invoice_id"] for a in json.loads(top["allocations"])] if top else []
        out.append(p)
    return out


def _candidates(conn, pid):
    out = []
    for c in db.rows(conn.execute("SELECT * FROM candidates WHERE payment_id=? ORDER BY rank", (pid,))):
        for k in ("allocations", "breakdown", "evidence", "conflicts"):
            c[k] = _j(c[k], [])
        ent = conn.execute("SELECT * FROM ledger_entries WHERE candidate_id=? ORDER BY entry_id DESC LIMIT 1", (c["candidate_id"],)).fetchone()
        c["ledger"] = dict(ent) if ent else None
        c["needs_override"] = bool(set(c["conflicts"]) & workflow.BLOCKING_NEED_OVERRIDE)
        out.append(c)
    return out


@app.get("/api/payments/{pid}")
def get_payment(pid: str, conn=Depends(get_conn)):
    r = conn.execute("SELECT * FROM payments WHERE payment_id=?", (pid,)).fetchone()
    if not r:
        raise HTTPException(404, "Payment not found")
    p = _payment_row(dict(r))
    p["candidates"] = _candidates(conn, pid)
    p["audit"] = db.rows(conn.execute("SELECT * FROM audit_events WHERE entity_id=? ORDER BY event_id", (pid,)))
    for a in p["audit"]:
        a["detail"] = _j(a["detail"], {})
    p["conflict_text"] = engine.CONFLICT_TEXT
    p["weights"] = engine.WEIGHTS
    return p


@app.get("/api/matches/{cid}")
def get_match(cid: int, conn=Depends(get_conn)):
    r = conn.execute("SELECT payment_id FROM candidates WHERE candidate_id=?", (cid,)).fetchone()
    if not r:
        raise HTTPException(404, "Candidate not found")
    return next(c for c in _candidates(conn, r["payment_id"]) if c["candidate_id"] == cid)


@app.get("/api/invoices")
def list_invoices(conn=Depends(get_conn)):
    return db.rows(conn.execute("SELECT i.*, c.name customer_name FROM invoices i JOIN customers c USING(customer_id) ORDER BY invoice_id"))


class CreateInvoiceReq(BaseModel):
    invoice_id: str
    customer_id: str
    customer_name: str
    original_amount: float
    currency: str
    issue_date: str
    due_date: str
    virtual_account: str = ""


@app.post("/api/invoices")
def create_invoice(req: CreateInvoiceReq, a=Depends(Actor), conn=Depends(get_conn)):
    inv_id = guardrails.sanitize_text(req.invoice_id, 64)
    cust_id = guardrails.sanitize_text(req.customer_id, 64)
    cust_name = guardrails.sanitize_text(req.customer_name, 160)
    cur = guardrails.sanitize_text(req.currency, 8).upper()
    issue_dt = guardrails.sanitize_text(req.issue_date, 32)
    due_dt = guardrails.sanitize_text(req.due_date, 32)
    va = guardrails.sanitize_text(req.virtual_account, 64) or None

    if not inv_id or not cust_id or not cust_name or not cur or len(cur) != 3:
        raise HTTPException(422, "Invoice ID, Customer ID, Customer Name, and 3-letter Currency are required.")
    if req.original_amount <= 0:
        raise HTTPException(422, "Invoice amount must be greater than zero.")
    for field_val in (inv_id, cust_id, cust_name, cur, issue_dt, due_dt):
        if guardrails.detect_security_hacks(field_val):
            raise HTTPException(400, "Suspicious payload blocked by Python Guardrails.")
    if conn.execute("SELECT 1 FROM invoices WHERE invoice_id=?", (inv_id,)).fetchone():
        raise HTTPException(409, f"Invoice {inv_id} already exists.")

    conn.execute(
        "INSERT OR IGNORE INTO customers(customer_id,name,aliases,virtual_account) VALUES(?,?,'[]',?)",
        (cust_id, cust_name, va),
    )
    conn.execute(
        "INSERT INTO invoices VALUES(?,?,?,?,?,?,?,'OPEN')",
        (inv_id, cust_id, float(req.original_amount), float(req.original_amount), cur, issue_dt, due_dt),
    )
    db.audit(
        conn,
        inv_id,
        "invoice",
        "INVOICE_CREATED",
        a.user,
        None,
        "OPEN",
        {"customer_id": cust_id, "customer_name": cust_name, "amount": float(req.original_amount), "currency": cur},
    )
    conn.commit()
    return {
        "invoice_id": inv_id,
        "customer_id": cust_id,
        "customer_name": cust_name,
        "original_amount": float(req.original_amount),
        "outstanding_amount": float(req.original_amount),
        "currency": cur,
        "issue_date": issue_dt,
        "due_date": due_dt,
        "status": "OPEN",
    }


class MatchReq(BaseModel):
    payment_ids: list[str] | None = None
    mode: str = "hybrid"


@app.post("/api/matches/generate")
def generate(req: MatchReq = MatchReq(), conn=Depends(get_conn)):
    return engine.run_matching(conn, req.payment_ids, req.mode)


class Decision(BaseModel):
    reason: str | None = None


@app.post("/api/matches/{cid}/approve")
def approve(cid: int, body: Decision = Decision(), a=Depends(Actor), conn=Depends(get_conn)):
    workflow.approve(conn, cid, a.user, a.role, body.reason)
    return {"ok": True}


@app.post("/api/matches/{cid}/reject")
def reject(cid: int, body: Decision = Decision(), a=Depends(Actor), conn=Depends(get_conn)):
    workflow.reject(conn, cid, a.user, a.role, body.reason)
    return {"ok": True}


@app.post("/api/payments/{pid}/clarify")
def clarify(pid: str, body: Decision = Decision(), a=Depends(Actor), conn=Depends(get_conn)):
    workflow.clarify(conn, pid, a.user, a.role, body.reason)
    return {"ok": True}


@app.post("/api/allocations/{cid}/post")
def post_alloc(cid: int, simulate_failure: bool = False, idempotency_key: str = Header(None), a=Depends(Actor), conn=Depends(get_conn)):
    return workflow.post(conn, cid, a.user, a.role, idempotency_key, simulate_failure)


@app.post("/api/allocations/{cid}/reverse")
def reverse_alloc(cid: int, body: Decision = Decision(), a=Depends(Actor), conn=Depends(get_conn)):
    workflow.reverse(conn, cid, a.user, a.role, body.reason)
    return {"ok": True}


@app.get("/api/audit")
def audit_log(payment_id: str = None, limit: int = Query(300, le=2000), conn=Depends(get_conn)):
    sql, args = "SELECT * FROM audit_events", []
    if payment_id:
        sql += " WHERE entity_id=?"
        args.append(payment_id)
    out = db.rows(conn.execute(sql + " ORDER BY event_id DESC LIMIT ?", args + [limit]))
    for e in out:
        e["detail"] = _j(e["detail"], {})
    return {"events": out, "chain": db.verify_audit_chain(conn)}


def _read_csv(f: UploadFile):
    raw = f.file.read()
    v = guardrails.validate_upload(f.filename, len(raw), {".csv"}, raw_bytes=raw, content_kind="csv")
    if not v["allowed"]:
        raise HTTPException(400, v["detail"])
    rows_ = list(csv.DictReader(io.StringIO(raw.decode("utf-8-sig"))))
    return [{k: guardrails.sanitize_csv_cell(val) for k, val in row.items()} for row in rows_]


def _need(rows_, cols):
    if not rows_:
        raise HTTPException(422, "CSV is empty")
    missing = [c for c in cols if c not in rows_[0]]
    if missing:
        raise HTTPException(422, f"Missing columns: {', '.join(missing)}")


@app.post("/api/invoices/upload")
def upload_invoices(file: UploadFile = File(...), a=Depends(Actor), conn=Depends(get_conn)):
    r = _read_csv(file)
    _need(r, ["invoice_id", "customer_id", "customer_name", "original_amount", "currency", "issue_date", "due_date"])
    for x in r:
        conn.execute("INSERT OR IGNORE INTO customers(customer_id,name,aliases,virtual_account) VALUES(?,?,'[]',?)",
                     (x["customer_id"], x["customer_name"], x.get("virtual_account") or None))
        out = float(x.get("outstanding_amount") or x["original_amount"])
        conn.execute("INSERT OR REPLACE INTO invoices VALUES(?,?,?,?,?,?,?,?)",
                     (x["invoice_id"], x["customer_id"], float(x["original_amount"]), out, x["currency"].upper(),
                      x["issue_date"], x["due_date"], "OPEN" if out > 0 else "SETTLED"))
    db.audit(conn, "invoices", "import", "INVOICES_IMPORTED", a.user, None, None, {"rows": len(r), "file": file.filename})
    conn.commit()
    return {"imported": len(r)}


@app.post("/api/payments/upload")
def upload_payments(file: UploadFile = File(...), a=Depends(Actor), conn=Depends(get_conn)):
    r = _read_csv(file)
    _need(r, ["payment_id", "bank_txn_id", "payer_name", "amount", "currency", "payment_date"])
    seq = conn.execute("SELECT COALESCE(MAX(seq),0) m FROM payments").fetchone()["m"]
    for x in r:
        seq += 1
        conn.execute("INSERT OR REPLACE INTO payments(payment_id,seq,bank_txn_id,payer_name,virtual_account,amount,currency,payment_date,"
                     "reference,remittance_text,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,'RECEIVED',?)",
                     (x["payment_id"], seq, x["bank_txn_id"], x["payer_name"], x.get("virtual_account") or "", float(x["amount"]),
                      x["currency"].upper(), x["payment_date"], x.get("reference") or "", x.get("remittance_text") or "", db.now()))
        db.audit(conn, x["payment_id"], "payment", "IMPORTED", a.user, None, "RECEIVED", {"bank_txn_id": x["bank_txn_id"], "file": file.filename})
    conn.commit()
    return {"imported": len(r)}


def _auto_match_payment(conn, text: str) -> str | None:
    """Auto-detects the best matching payment for an unstructured remittance document using pure logic."""
    payments = db.rows(conn.execute("SELECT * FROM payments ORDER BY seq"))
    if not payments:
        return None
    low = (text or "").lower()
    ext = ai.extract_remittance(text)
    ext_amt = ext.get("mentioned_amount")
    ext_cur = (ext.get("currency") or "").upper()
    from .normalize import name_similarity

    best_pid, best_score = None, 0
    for p in payments:
        score = 0
        if p["payment_id"] and p["payment_id"].lower() in low:
            score += 100
        if p["bank_txn_id"] and p["bank_txn_id"].lower() in low:
            score += 100
        if ext_amt is not None and abs(float(p["amount"]) - float(ext_amt)) <= 0.01:
            score += 50
        if ext_cur and (p["currency"] or "").upper() == ext_cur:
            score += 10
        if p["payer_name"]:
            # Check substring or token overlap with payer name
            pname = p["payer_name"].lower()
            if pname in low:
                score += 40
            else:
                sim = max((name_similarity(pname, line) for line in low.splitlines() if line.strip()), default=0.0)
                score += int(sim * 35)
        if p["status"] not in ("POSTED", "DUPLICATE"):
            score += 5
        if score > best_score:
            best_score, best_pid = score, p["payment_id"]
    return best_pid if best_score >= 30 else None


@app.post("/api/remittance/upload")
def upload_remittance(payment_id: str = Form(""), file: UploadFile = File(...), a=Depends(Actor), conn=Depends(get_conn)):
    raw = file.file.read()
    v = guardrails.validate_upload(file.filename, len(raw), {".txt", ".pdf"}, raw_bytes=raw, content_kind="remittance")
    if not v["allowed"]:
        raise HTTPException(400, v["detail"])
    if file.filename.lower().endswith(".pdf"):
        try:
            import fitz  # PyMuPDF
            text = "\n".join(pg.get_text() for pg in fitz.open(stream=raw, filetype="pdf"))
        except ImportError:
            raise HTTPException(422, "PDF parsing needs PyMuPDF (pip install pymupdf); upload .txt instead")
    else:
        text = raw.decode("utf-8-sig", "replace")

    target_pid = (payment_id or "").strip()
    auto_matched = False
    if not target_pid:
        target_pid = _auto_match_payment(conn, text)
        auto_matched = True
        if not target_pid:
            raise HTTPException(
                422,
                "Could not auto-match this remittance to a loaded payment. Include payer name, amount, or transaction ID in the document.",
            )
    elif not conn.execute("SELECT 1 FROM payments WHERE payment_id=?", (target_pid,)).fetchone():
        raise HTTPException(404, "Payment not found")

    conn.execute("UPDATE payments SET remittance_text=? WHERE payment_id=?", (text[:20000], target_pid))
    db.audit(
        conn,
        target_pid,
        "payment",
        "REMITTANCE_ATTACHED",
        a.user,
        None,
        None,
        {"file": file.filename, "chars": len(text), "auto_matched": auto_matched},
    )
    conn.commit()
    return {"attached": True, "payment_id": target_pid, "auto_matched": auto_matched, "chars": len(text)}


@app.get("/api/evaluation")
def evaluation():
    return evaluate.run_validation()


@app.get("/api/ledger/db")
def ledger_db(a=Depends(Actor), conn=Depends(get_conn)):
    if a.role != "admin":
        raise HTTPException(403, "Ledger DB explorer is restricted to the Admin role.")
    ledger_entries = db.rows(conn.execute("SELECT * FROM ledger_entries ORDER BY entry_id DESC"))
    for e in ledger_entries:
        e["allocations"] = _j(e["allocations"], [])
    invoices = db.rows(conn.execute("SELECT i.*, c.name AS customer_name FROM invoices i LEFT JOIN customers c USING(customer_id) ORDER BY invoice_id"))
    payments = db.rows(conn.execute(
        "SELECT payment_id, bank_txn_id, payer_name, virtual_account, amount, currency, payment_date, status, approved_by, duplicate_of "
        "FROM payments ORDER BY seq"
    ))
    customers = db.rows(conn.execute("SELECT * FROM customers ORDER BY customer_id"))
    for c in customers:
        c["aliases"] = _j(c["aliases"], [])
    candidates = db.rows(conn.execute(
        "SELECT candidate_id, payment_id, rank, kind, score, status, allocations, conflicts "
        "FROM candidates ORDER BY payment_id, rank"
    ))
    for c in candidates:
        c["allocations"] = _j(c["allocations"], [])
        c["conflicts"] = _j(c["conflicts"], [])
    audit_events = db.rows(conn.execute(
        "SELECT event_id, ts, entity_id, entity_type, action, actor_id, previous_status, new_status "
        "FROM audit_events ORDER BY event_id DESC LIMIT 200"
    ))
    tables = {
        "ledger_entries": ledger_entries,
        "invoices": invoices,
        "payments": payments,
        "customers": customers,
        "candidates": candidates,
        "audit_events": audit_events,
    }
    return {
        "meta": {
            "engine": "SQLite",
            "s3_synced": bool(db.S3_STATE_BUCKET),
            "audit_chain": db.verify_audit_chain(conn),
        },
        "counts": {k: len(v) for k, v in tables.items()},
        "tables": tables,
    }


class ChatReq(BaseModel):
    message: str
    history: list[dict] = []


@app.post("/api/chat")
def chat_endpoint(req: ChatReq, conn=Depends(get_conn)):
    s = summary(conn)
    pays = []
    for p in list_payments(conn=conn):
        top = conn.execute(
            "SELECT explanation FROM candidates WHERE payment_id=? AND status!='SUPERSEDED' ORDER BY rank LIMIT 1",
            (p["payment_id"],),
        ).fetchone()
        pays.append({
            "payment_id": p["payment_id"], "payer_name": p["payer_name"], "amount": p["amount"],
            "currency": p["currency"], "status": p["status"], "flags": p["flags"],
            "duplicate_of": p["duplicate_of"], "top_invoices": p["top_invoices"],
            "top_score": p["top_score"], "top_explanation": top["explanation"] if top else None,
        })
    return ai.chat(req.message, req.history, {"summary": s, "payments": pays})


@app.post("/api/demo/reset")
def demo_reset(load: bool = True, conn=Depends(get_conn)):
    db.reset(conn)
    return seed.load_demo(conn) if load else {}


if os.path.isdir(FRONTEND_DIST):
    assets_dir = os.path.join(FRONTEND_DIST, "assets")
    if os.path.isdir(assets_dir):
        app.mount("/assets", StaticFiles(directory=assets_dir), name="assets")

    @app.get("/finsync-logo.png")
    def logo():
        return FileResponse(os.path.join(FRONTEND_DIST, "finsync-logo.png"))

    @app.get("/")
    def index():
        return FileResponse(
            os.path.join(FRONTEND_DIST, "index.html"),
            headers={"Cache-Control": "no-store, no-cache, must-revalidate"},
        )
