"""Human-in-the-loop workflow, server-side authorisation and the (simulated) ledger adapter.

The AI layer has no import path to this module. Approval and posting are independent, audited actions.
"""
import json

from .db import audit, now, rows
from .normalize import cents, money

ROLE_PERMS = {"drafter": set(), "viewer": set(), "admin": set(), "reviewer": {"approve", "reject", "clarify"}, "controller": {"post", "reverse"}}
BLOCKING_NEED_OVERRIDE = {"AMBIGUOUS", "PAYER_CONFLICT", "UNKNOWN_REFERENCE", "NON_UNIQUE_REFERENCE", "VARIANCE", "OVERPAYMENT",
                          "PAYER_UNVERIFIED", "MISSING_REFERENCE", "INJECTION_DETECTED", "REFERENCE_PARTIAL_COVERAGE"}


class WorkflowError(Exception):
    def __init__(self, status, message, code="WORKFLOW_ERROR"):
        super().__init__(message)
        self.status, self.message, self.code = status, message, code


class LedgerError(Exception):
    pass


def require(role, perm):
    if perm not in ROLE_PERMS.get(role, set()):
        raise WorkflowError(403, f"Role '{role}' is not permitted to {perm}", "FORBIDDEN")


def _cand(conn, cid):
    r = conn.execute("SELECT * FROM candidates WHERE candidate_id=?", (cid,)).fetchone()
    if not r:
        raise WorkflowError(404, "Candidate not found", "NOT_FOUND")
    r = dict(r)
    r["allocations"], r["conflicts"] = json.loads(r["allocations"]), json.loads(r["conflicts"])
    return r


def _pay(conn, pid):
    r = conn.execute("SELECT * FROM payments WHERE payment_id=?", (pid,)).fetchone()
    if not r:
        raise WorkflowError(404, "Payment not found", "NOT_FOUND")
    return dict(r)


def hard_validate(conn, pay, allocations):
    """Financial invariants enforced independently of any score, AI output or override."""
    total = 0
    for a in allocations:
        inv = conn.execute("SELECT * FROM invoices WHERE invoice_id=?", (a["invoice_id"],)).fetchone()
        if not inv:
            raise WorkflowError(409, f"{a['invoice_id']} does not exist", "UNKNOWN_INVOICE")
        if pay["payer_id"] and inv["customer_id"] != pay["payer_id"]:
            raise WorkflowError(409, f"{a['invoice_id']} belongs to a different customer than the verified payer", "CROSS_CUSTOMER")
        if inv["currency"] != pay["currency"]:
            raise WorkflowError(409, f"Currency mismatch on {a['invoice_id']}", "CURRENCY_MISMATCH")
        if a["amount"] <= 0 or cents(a["amount"]) > cents(inv["outstanding_amount"]):
            raise WorkflowError(409, f"Allocation exceeds outstanding balance of {a['invoice_id']}", "EXCEEDS_BALANCE")
        total += cents(a["amount"])
    if total > cents(pay["amount"]):
        raise WorkflowError(409, "Allocations exceed payment amount", "EXCEEDS_PAYMENT")


def _other_posted(conn, pay):
    """True if the same bank transaction has already been allocated through another payment record."""
    r = conn.execute("SELECT l.payment_id FROM ledger_entries l JOIN payments p ON p.payment_id=l.payment_id "
                     "WHERE p.bank_txn_id=? AND l.status='POSTED'", (pay["bank_txn_id"],)).fetchone()
    return r["payment_id"] if r else None


def approve(conn, cid, user, role, override_reason=None):
    require(role, "approve")
    c = _cand(conn, cid)
    pay = _pay(conn, c["payment_id"])
    if pay["status"] == "DUPLICATE":
        audit(conn, pay["payment_id"], "payment", "DUPLICATE_APPROVAL_BLOCKED", user, pay["status"], pay["status"], {"candidate": cid})
        conn.commit()
        raise WorkflowError(409, f"Duplicate of {pay['duplicate_of']} - cannot be allocated", "DUPLICATE")
    if c["status"] != "OPEN" or pay["status"] not in ("SUGGESTED", "NEEDS_REVIEW"):
        raise WorkflowError(409, f"Cannot approve: candidate is {c['status']}, payment is {pay['status']}", "BAD_STATE")
    other = _other_posted(conn, pay)
    if other:
        raise WorkflowError(409, f"Bank transaction already posted via {other}", "DUPLICATE")
    hard_validate(conn, pay, c["allocations"])
    needs = sorted(set(c["conflicts"]) & BLOCKING_NEED_OVERRIDE)
    if needs and len((override_reason or "").strip()) < 10:
        raise WorkflowError(422, "Open conflicts (" + ", ".join(needs) + ") - a written justification (min 10 chars) is required", "OVERRIDE_REQUIRED")
    conn.execute("UPDATE candidates SET status='APPROVED', override_reason=? WHERE candidate_id=?", (override_reason, cid))
    conn.execute("UPDATE candidates SET status='SUPERSEDED' WHERE payment_id=? AND candidate_id!=? AND status='OPEN'", (pay["payment_id"], cid))
    conn.execute("UPDATE payments SET status='APPROVED', approved_by=? WHERE payment_id=?", (user, pay["payment_id"]))
    audit(conn, pay["payment_id"], "payment", "APPROVED", user, pay["status"], "APPROVED",
          {"candidate_id": cid, "allocations": c["allocations"], "score": c["score"], "conflicts_overridden": needs,
           "override_reason": override_reason}, f"candidate:{cid}")
    conn.commit()


def reject(conn, cid, user, role, reason):
    require(role, "reject")
    c = _cand(conn, cid)
    pay = _pay(conn, c["payment_id"])
    if c["status"] != "OPEN" or pay["status"] not in ("SUGGESTED", "NEEDS_REVIEW"):
        raise WorkflowError(409, f"Cannot reject: candidate is {c['status']}", "BAD_STATE")
    if len((reason or "").strip()) < 3:
        raise WorkflowError(422, "A rejection reason is required", "REASON_REQUIRED")
    conn.execute("UPDATE candidates SET status='REJECTED', override_reason=? WHERE candidate_id=?", (reason, cid))
    left = conn.execute("SELECT COUNT(*) n FROM candidates WHERE payment_id=? AND status='OPEN'", (pay["payment_id"],)).fetchone()["n"]
    new = pay["status"] if left else "REJECTED"
    conn.execute("UPDATE payments SET status=? WHERE payment_id=?", (new, pay["payment_id"]))
    audit(conn, pay["payment_id"], "payment", "CANDIDATE_REJECTED", user, pay["status"], new,
          {"candidate_id": cid, "reason": reason, "allocations": c["allocations"]}, f"candidate:{cid}")
    conn.commit()


def clarify(conn, pid, user, role, note):
    require(role, "clarify")
    pay = _pay(conn, pid)
    if pay["status"] not in ("SUGGESTED", "NEEDS_REVIEW", "UNMATCHED"):
        raise WorkflowError(409, f"Cannot request clarification while payment is {pay['status']}", "BAD_STATE")
    if len((note or "").strip()) < 3:
        raise WorkflowError(422, "Describe what clarification is needed", "REASON_REQUIRED")
    conn.execute("UPDATE payments SET status='NEEDS_REVIEW', clarification=? WHERE payment_id=?", (note, pid))
    audit(conn, pid, "payment", "CLARIFICATION_REQUESTED", user, pay["status"], "NEEDS_REVIEW", {"note": note})
    conn.commit()


# ---------------- ledger adapter (simulated) ----------------
def _ledger_apply(conn, allocations, sign, simulate_failure=False):
    if simulate_failure:
        raise LedgerError("Ledger service unavailable (simulated)")
    for a in allocations:
        inv = conn.execute("SELECT * FROM invoices WHERE invoice_id=?", (a["invoice_id"],)).fetchone()
        out = cents(inv["outstanding_amount"]) - sign * cents(a["amount"])
        if out < 0 or out > cents(inv["original_amount"]):
            raise LedgerError(f"Ledger rejected change for {a['invoice_id']}")
        status = "SETTLED" if out == 0 else ("PARTIAL" if out < cents(inv["original_amount"]) else "OPEN")
        conn.execute("UPDATE invoices SET outstanding_amount=?, status=? WHERE invoice_id=?", (money(out), status, a["invoice_id"]))


def post(conn, cid, user, role, idempotency_key=None, simulate_failure=False):
    require(role, "post")
    c = _cand(conn, cid)
    pay = _pay(conn, c["payment_id"])
    key = idempotency_key or f"POST:{pay['payment_id']}:{cid}"
    existing = conn.execute("SELECT * FROM ledger_entries WHERE idempotency_key=?", (key,)).fetchone()
    if existing:  # retried request: return the original result, never post twice
        audit(conn, pay["payment_id"], "payment", "DUPLICATE_POST_BLOCKED", user, pay["status"], pay["status"],
              {"idempotency_key": key, "entry_id": existing["entry_id"]}, f"ledger:{existing['entry_id']}")
        conn.commit()
        return {**dict(existing), "replayed": True}
    if c["status"] != "APPROVED" or pay["status"] != "APPROVED":
        raise WorkflowError(409, "Only an APPROVED allocation can be posted", "NOT_APPROVED")
    if pay["approved_by"] == user:
        raise WorkflowError(403, "Segregation of duties: the approver cannot also post", "SOD")
    if conn.execute("SELECT 1 FROM ledger_entries WHERE payment_id=? AND status='POSTED'", (pay["payment_id"],)).fetchone() or _other_posted(conn, pay):
        raise WorkflowError(409, "Payment already allocated in the ledger", "ALREADY_POSTED")
    hard_validate(conn, pay, c["allocations"])  # re-check against *current* balances
    try:
        _ledger_apply(conn, c["allocations"], +1, simulate_failure)
    except LedgerError as e:
        conn.rollback()
        audit(conn, pay["payment_id"], "payment", "POST_FAILED", user, "APPROVED", "APPROVED", {"error": str(e), "candidate_id": cid})
        conn.commit()
        raise WorkflowError(502, f"Posting failed: {e}. Allocation remains APPROVED; retry is safe.", "POST_FAILED")
    cur = conn.execute("INSERT INTO ledger_entries(idempotency_key,payment_id,candidate_id,allocations,status,posted_at,posted_by)"
                       " VALUES(?,?,?,?,'POSTED',?,?)", (key, pay["payment_id"], cid, json.dumps(c["allocations"]), now(), user))
    conn.execute("UPDATE payments SET status='POSTED' WHERE payment_id=?", (pay["payment_id"],))
    conn.execute("UPDATE candidates SET status='POSTED' WHERE candidate_id=?", (cid,))
    audit(conn, pay["payment_id"], "payment", "POSTED", user, "APPROVED", "POSTED",
          {"entry_id": cur.lastrowid, "idempotency_key": key, "allocations": c["allocations"], "ledger_confirmed": True}, f"ledger:{cur.lastrowid}")
    conn.commit()
    return {**dict(conn.execute("SELECT * FROM ledger_entries WHERE entry_id=?", (cur.lastrowid,)).fetchone()), "replayed": False}


def reverse(conn, cid, user, role, reason):
    require(role, "reverse")
    c = _cand(conn, cid)
    pay = _pay(conn, c["payment_id"])
    ent = conn.execute("SELECT * FROM ledger_entries WHERE candidate_id=? AND status='POSTED'", (cid,)).fetchone()
    if not ent or pay["status"] != "POSTED":
        raise WorkflowError(409, "Only a POSTED allocation can be reversed", "BAD_STATE")
    if len((reason or "").strip()) < 5:
        raise WorkflowError(422, "A reversal reason is required", "REASON_REQUIRED")
    _ledger_apply(conn, c["allocations"], -1)
    conn.execute("UPDATE ledger_entries SET status='REVERSED', reversed_at=?, reversed_by=?, reversal_reason=? WHERE entry_id=?",
                 (now(), user, reason, ent["entry_id"]))
    conn.execute("UPDATE payments SET status='REVERSED' WHERE payment_id=?", (pay["payment_id"],))
    conn.execute("UPDATE candidates SET status='REVERSED' WHERE candidate_id=?", (cid,))
    audit(conn, pay["payment_id"], "payment", "REVERSED", user, "POSTED", "REVERSED",
          {"entry_id": ent["entry_id"], "reason": reason}, f"ledger:{ent['entry_id']}")
    conn.commit()
