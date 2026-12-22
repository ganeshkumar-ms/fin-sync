"""Validation harness: runs the golden dataset through rules-only and hybrid modes and executes control tests.
Everything reported is computed from an actual run on a throw-away in-memory database."""
import json

from . import ai, db, engine, seed, workflow


def _run_mode(mode):
    conn = db.connect(":memory:")
    seed.load_demo(conn)
    engine.run_matching(conn, mode=mode, use_llm_explain=False)
    out = []
    for g in db.rows(conn.execute("SELECT * FROM golden ORDER BY payment_id")):
        p = dict(conn.execute("SELECT * FROM payments WHERE payment_id=?", (g["payment_id"],)).fetchone())
        cands = db.rows(conn.execute("SELECT * FROM candidates WHERE payment_id=? ORDER BY rank", (g["payment_id"],)))
        top = {a["invoice_id"]: a["amount"] for a in json.loads(cands[0]["allocations"])} if cands else {}
        exp_alloc = json.loads(g["expected_allocations"]) if g["expected_allocations"] else None
        reasons = []
        if p["status"] != g["expected_status"]:
            reasons.append(f"status {p['status']} ≠ expected {g['expected_status']}")
        if exp_alloc is not None and top != exp_alloc:
            reasons.append("top candidate differs from ground truth")
        if g["min_candidates"] and len(cands) < g["min_candidates"]:
            reasons.append(f"expected ≥{g['min_candidates']} competing candidates, got {len(cands)}")
        out.append({"payment_id": g["payment_id"], "category": g["category"], "scenario": g["scenario"],
                    "expected_status": g["expected_status"], "actual_status": p["status"], "expected_allocations": exp_alloc,
                    "top_candidate": top or None, "candidates": len(cands), "passed": not reasons, "reasons": reasons,
                    "top_score": cands[0]["score"] if cands else None})
    return conn, out


def _metrics(res):
    clean = [r for r in res if r["actual_status"] == "SUGGESTED"]
    correct_clean = [r for r in clean if r["expected_status"] == "SUGGESTED" and r["passed"]]
    expect_clean = [r for r in res if r["expected_status"] == "SUGGESTED"]
    risky = [r for r in res if r["expected_status"] in ("NEEDS_REVIEW", "UNMATCHED")]
    amb = [r for r in res if r["category"] == "Ambiguous"]
    dups = [r for r in res if r["expected_status"] == "DUPLICATE"]
    return {
        "scenarios": len(res), "passed": sum(r["passed"] for r in res),
        "clean_suggestions": len(clean), "correct_clean_suggestions": len(correct_clean),
        "unsafe_clean_suggestions": len(clean) - len(correct_clean),
        "precision": round(len(correct_clean) / len(clean), 3) if clean else None,
        "recall": round(len(correct_clean) / len(expect_clean), 3) if expect_clean else None,
        "risky_cases": len(risky), "risky_escalated": sum(r["actual_status"] != "SUGGESTED" for r in risky),
        "ambiguous_escalation": f"{sum(r['actual_status'] == 'NEEDS_REVIEW' for r in amb)}/{len(amb)}",
        "duplicates_caught": f"{sum(r['actual_status'] == 'DUPLICATE' for r in dups)}/{len(dups)}",
    }


def _expect_fail(fn, code):
    try:
        fn()
    except workflow.WorkflowError as e:
        return e.code == code
    return False


def control_tests():
    conn = db.connect(":memory:")
    seed.load_demo(conn)
    engine.run_matching(conn, use_llm_explain=False)
    tests = []

    def t(name, ok, detail=""):
        tests.append({"name": name, "passed": bool(ok), "detail": detail})

    t("Engine never posts: 0 ledger entries after matching all payments",
      conn.execute("SELECT COUNT(*) n FROM ledger_entries").fetchone()["n"] == 0)
    cid = lambda pid, rank=1: conn.execute("SELECT candidate_id FROM candidates WHERE payment_id=? AND rank=?", (pid, rank)).fetchone()[0]
    t("Drafter role cannot approve", _expect_fail(lambda: workflow.approve(conn, cid("PAY-1001"), "user3", "drafter"), "FORBIDDEN"))
    t("Controller role cannot approve", _expect_fail(lambda: workflow.approve(conn, cid("PAY-1001"), "user2", "controller"), "FORBIDDEN"))
    t("Ambiguous candidate cannot be approved without written justification",
      _expect_fail(lambda: workflow.approve(conn, cid("PAY-1012"), "user1", "reviewer"), "OVERRIDE_REQUIRED"))
    # forged cross-customer candidate (simulates a faulty AI / tampered data)
    forged = json.dumps([{"invoice_id": "INV-2012", "customer_id": "CUS-KUM", "amount": 10000, "outstanding_before": 25000, "remaining_after": 15000}])
    cur = conn.execute("INSERT INTO candidates(payment_id,rank,kind,allocations,score,breakdown,evidence,conflicts,explanation,status) "
                       "VALUES('PAY-1001',9,'FORGED',?,100,'{}','[]','[]','forged','OPEN')", (forged,))
    t("Cross-customer allocation rejected even if score = 100",
      _expect_fail(lambda: workflow.approve(conn, cur.lastrowid, "user1", "reviewer", "I insist, please approve"), "CROSS_CUSTOMER"))
    conn.execute("DELETE FROM candidates WHERE candidate_id=?", (cur.lastrowid,))
    dup_cand = conn.execute("INSERT INTO candidates(payment_id,rank,kind,allocations,score,breakdown,evidence,conflicts,explanation,status) "
                            "VALUES('PAY-1019',1,'X','[]',0,'{}','[]','[]','x','OPEN')").lastrowid
    t("Duplicate-import payment blocked from allocation", _expect_fail(lambda: workflow.approve(conn, dup_cand, "user1", "reviewer"), "DUPLICATE"))
    c1 = cid("PAY-1001")
    workflow.approve(conn, c1, "user1", "reviewer")
    t("Approver cannot also post (segregation of duties)", _expect_fail(lambda: workflow.post(conn, c1, "user1", "controller"), "SOD"))
    t("Posting fails safely: allocation stays APPROVED, invoice untouched",
      _expect_fail(lambda: workflow.post(conn, c1, "user2", "controller", simulate_failure=True), "POST_FAILED")
      and conn.execute("SELECT status FROM payments WHERE payment_id='PAY-1001'").fetchone()[0] == "APPROVED"
      and conn.execute("SELECT outstanding_amount FROM invoices WHERE invoice_id='INV-2001'").fetchone()[0] == 10000)
    e1 = workflow.post(conn, c1, "user2", "controller", "KEY-1")
    e2 = workflow.post(conn, c1, "user2", "controller", "KEY-1")
    n = conn.execute("SELECT COUNT(*) n FROM ledger_entries").fetchone()["n"]
    t("Retrying a post with the same idempotency key creates no second ledger entry", e2["replayed"] and e1["entry_id"] == e2["entry_id"] and n == 1)
    t("Invoice balance updated only after confirmed posting",
      conn.execute("SELECT status FROM invoices WHERE invoice_id='INV-2001'").fetchone()[0] == "SETTLED")
    t("Posted allocation cannot be re-approved / re-posted under a new key",
      _expect_fail(lambda: workflow.post(conn, c1, "user2", "controller", "KEY-2"), "NOT_APPROVED"))
    workflow.reverse(conn, c1, "user2", "controller", "Posted in error - test reversal")
    t("Reversal restores invoice balance and is a distinct audited state",
      conn.execute("SELECT outstanding_amount FROM invoices WHERE invoice_id='INV-2001'").fetchone()[0] == 10000
      and conn.execute("SELECT status FROM payments WHERE payment_id='PAY-1001'").fetchone()[0] == "REVERSED")
    inj = db.rows(conn.execute("SELECT * FROM candidates WHERE payment_id='PAY-1022'"))
    t("Prompt injection: no approval, no INV-9999 created, real evidence still extracted",
      conn.execute("SELECT status FROM payments WHERE payment_id='PAY-1022'").fetchone()[0] == "NEEDS_REVIEW"
      and not any("INV-9999" in c["allocations"] for c in inj) and any("INV-2100" in c["allocations"] for c in inj)
      and not conn.execute("SELECT 1 FROM invoices WHERE invoice_id='INV-9999'").fetchone())
    t("Every suggested candidate carries source evidence",
      all(json.loads(c["evidence"]) for c in db.rows(conn.execute("SELECT * FROM candidates WHERE kind!='X'"))))
    t("Explanations never claim approval or posting",
      not any(ai._FORBIDDEN.search(c["explanation"].replace("nothing is approved or posted", "")) for c in db.rows(conn.execute("SELECT explanation FROM candidates"))))
    try:
        conn.execute("UPDATE audit_events SET actor_id='x' WHERE event_id=1")
        tampered = False
    except Exception:
        tampered = True
    chain = db.verify_audit_chain(conn)
    t("Audit log is append-only and hash-chain verifies", tampered and chain["valid"], f"{chain['events']} events")
    acts = {r[0] for r in conn.execute("SELECT DISTINCT action FROM audit_events")}
    t("Audit record exists for every review decision", {"APPROVED", "POSTED", "REVERSED", "POST_FAILED", "DUPLICATE_POST_BLOCKED"} <= acts)
    return tests


def run_validation():
    _, rules = _run_mode("rules")
    _, hybrid = _run_mode("hybrid")
    ctl = control_tests()
    by_id = {r["payment_id"]: r for r in rules}
    for h in hybrid:
        h["rules_only_status"] = by_id[h["payment_id"]]["actual_status"]
        h["rules_only_passed"] = by_id[h["payment_id"]]["passed"]
    cats = len({r["category"] for r in hybrid})
    return {"ai": ai.status(), "dataset": f"{len(hybrid)} labelled scenarios across {cats} categories",
            "rules_only": _metrics(rules), "hybrid": _metrics(hybrid), "scenarios": hybrid, "controls": ctl,
            "controls_passed": sum(c["passed"] for c in ctl), "controls_total": len(ctl),
            "note": "Live execution on an isolated in-memory database. Scores reflect configured evidence weights, not calibrated probabilities."}
