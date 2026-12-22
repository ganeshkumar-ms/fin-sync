import json

import pytest
from fastapi.testclient import TestClient

from app import db, engine, seed, workflow


@pytest.fixture()
def conn():
    c = db.connect(":memory:")
    seed.load_demo(c)
    engine.run_matching(c)
    return c


def status(conn, pid):
    return conn.execute("SELECT status FROM payments WHERE payment_id=?", (pid,)).fetchone()[0]


def test_all_golden_scenarios(conn):
    for g in db.rows(conn.execute("SELECT * FROM golden")):
        assert status(conn, g["payment_id"]) == g["expected_status"], g["payment_id"]


def test_bundled_allocation(conn):
    c = conn.execute("SELECT allocations FROM candidates WHERE payment_id='PAY-1005' AND rank=1").fetchone()[0]
    assert {a["invoice_id"]: a["amount"] for a in json.loads(c)} == {"INV-2010": 10000, "INV-2011": 15000}


def test_ambiguous_never_clean(conn):
    assert status(conn, "PAY-1012") == "NEEDS_REVIEW"
    assert conn.execute("SELECT COUNT(*) FROM candidates WHERE payment_id='PAY-1012'").fetchone()[0] >= 2


def test_no_auto_post(conn):
    assert conn.execute("SELECT COUNT(*) FROM ledger_entries").fetchone()[0] == 0


def test_cross_customer_blocked(conn):
    forged = json.dumps([{"invoice_id": "INV-2012", "amount": 100}])
    cid = conn.execute("INSERT INTO candidates(payment_id,rank,kind,allocations,score,conflicts,status) VALUES('PAY-1001',9,'F',?,100,'[]','OPEN')", (forged,)).lastrowid
    with pytest.raises(workflow.WorkflowError) as e:
        workflow.approve(conn, cid, "user1", "reviewer", "force it through please")
    assert e.value.code == "CROSS_CUSTOMER"


def test_idempotent_post_and_sod(conn):
    cid = conn.execute("SELECT candidate_id FROM candidates WHERE payment_id='PAY-1003'").fetchone()[0]
    workflow.approve(conn, cid, "user1", "reviewer")
    with pytest.raises(workflow.WorkflowError):
        workflow.post(conn, cid, "user1", "controller")
    a = workflow.post(conn, cid, "user2", "controller", "K")
    b = workflow.post(conn, cid, "user2", "controller", "K")
    assert b["replayed"] and a["entry_id"] == b["entry_id"]
    assert conn.execute("SELECT COUNT(*) FROM ledger_entries").fetchone()[0] == 1


def test_audit_chain(conn):
    assert db.verify_audit_chain(conn)["valid"]


def test_api_smoke(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "t.db"))
    from app.main import app
    with TestClient(app) as c:
        summary = c.get("/api/summary").json()
        assert summary["total"] == 22
        assert summary["counts"].get("RECEIVED", 0) == 0
        cid = c.get("/api/payments/PAY-1001").json()["candidates"][0]["candidate_id"]
        assert c.post(f"/api/matches/{cid}/approve").status_code == 403  # viewer
        h = {"X-User": "user1", "X-Role": "reviewer"}
        assert c.post(f"/api/matches/{cid}/approve", headers=h).status_code == 200
        assert c.get("/api/evaluation").json()["hybrid"]["unsafe_clean_suggestions"] == 0
