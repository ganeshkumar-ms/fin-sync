"""Deterministic reconciliation engine (rules-first).

Pipeline per payment:  duplicate check -> normalise -> payer resolution -> evidence gathering (rules + AI extraction)
-> eligibility filtering -> candidate generation -> ranking -> conflict detection -> status.
The engine NEVER approves or posts anything: the strongest outcome is SUGGESTED.
"""
import itertools
import json
from datetime import date, timedelta

from . import ai
from .db import audit, rows
from .normalize import cents, find_invoice_tokens, money, name_similarity, norm_invoice, norm_name

WEIGHTS = {"payer": 30, "reference": 30, "amount": 25, "date": 10, "remittance": 5}  # illustrative POC weights
BLOCKING = {"AMBIGUOUS", "PAYER_CONFLICT", "UNKNOWN_REFERENCE", "NON_UNIQUE_REFERENCE", "VARIANCE", "OVERPAYMENT",
            "PAYER_UNVERIFIED", "MISSING_REFERENCE", "INJECTION_DETECTED", "REFERENCE_PARTIAL_COVERAGE"}
CONFLICT_TEXT = {
    "AMBIGUOUS": "Several candidates carry similar evidence - the system will not choose silently.",
    "PAYER_CONFLICT": "Payer identity conflicts with the invoices / virtual account referenced.",
    "UNKNOWN_REFERENCE": "Remittance cites an invoice reference that does not exist in the ledger.",
    "NON_UNIQUE_REFERENCE": "Reference is plausible but matches more than one invoice.",
    "VARIANCE": "Amount differs slightly from the outstanding balance. Fee / FX / deduction is NOT assumed.",
    "OVERPAYMENT": "Payment exceeds the outstanding balance of the referenced invoices.",
    "PAYER_UNVERIFIED": "Payer could not be verified against a virtual account or customer master.",
    "MISSING_REFERENCE": "No explicit invoice reference - match is inferred from amount and payer only.",
    "INJECTION_DETECTED": "Remittance text contains instruction-like content; treated as untrusted data.",
    "REFERENCE_PARTIAL_COVERAGE": "Some referenced invoices are ineligible, so the reference is only partly usable.",
    "PARTIAL": "Partial payment - the invoice remains open for the balance.",
}
POOL_MAX, SUBSET_MAX, VARIANCE_PCT = 25, 4, 0.02


def _load(conn):
    cust = {r["customer_id"]: r for r in rows(conn.execute("SELECT * FROM customers"))}
    inv = {r["invoice_id"]: r for r in rows(conn.execute("SELECT * FROM invoices"))}
    return cust, inv


def resolve_payer(pay, cust):
    """Returns (customer_id|None, basis, conflict_text|None)."""
    va_c = next((c for c in cust.values() if c["virtual_account"] and c["virtual_account"] == (pay["virtual_account"] or None)), None)
    best, best_s, exact = None, 0.0, False
    for c in cust.values():
        names = [c["name"]] + json.loads(c["aliases"] or "[]")
        for n in names:
            s = name_similarity(pay["payer_name"], n)
            if s > best_s:
                best, best_s, exact = c, s, norm_name(n) == norm_name(pay["payer_name"])
    if va_c:
        if best and best["customer_id"] != va_c["customer_id"] and best_s >= 0.85:
            return va_c["customer_id"], "VA", f"Virtual account belongs to {va_c['name']} but payer name reads '{pay['payer_name']}' (≈ {best['name']})"
        return va_c["customer_id"], "VA", None
    if best and exact:
        return best["customer_id"], "NAME_EXACT", None
    if best and best_s >= 0.85:
        return best["customer_id"], "NAME_FUZZY", None
    return None, "NONE", None


def _date_pts(pay, invs):
    try:
        pd = date.fromisoformat(pay["payment_date"])
        ok = all(date.fromisoformat(i["issue_date"]) <= pd <= date.fromisoformat(i["due_date"]) + timedelta(days=90) for i in invs)
        later = all(pd >= date.fromisoformat(i["issue_date"]) for i in invs)
    except Exception:
        return 0
    return WEIGHTS["date"] if ok else (4 if later else 0)


def _subsets(pool, target_c, k_max=SUBSET_MAX, tol=0):
    out = []
    for k in range(1, min(k_max, len(pool)) + 1):
        for combo in itertools.combinations(pool, k):
            tot = sum(cents(i["outstanding_amount"]) for i in combo)
            if abs(tot - target_c) <= tol:
                out.append(combo)
    return out


def _allocate(pay_c, invs):
    """Fill invoices in due-date order. Returns allocations and unallocated remainder (cents)."""
    allocs, left = [], pay_c
    for i in sorted(invs, key=lambda x: (x["due_date"], x["invoice_id"])):
        out_c = cents(i["outstanding_amount"])
        a = min(left, out_c)
        if a > 0:
            allocs.append({"invoice_id": i["invoice_id"], "customer_id": i["customer_id"], "amount": money(a),
                           "outstanding_before": money(out_c), "remaining_after": money(out_c - a)})
            left -= a
    return allocs, left


def _build_candidate(pay, kind, invs, payer, payer_basis, explicit_refs, ref_ctx, extra_flags=()):
    pay_c = cents(pay["amount"])
    allocs, left = _allocate(pay_c, invs)
    total_out = sum(cents(i["outstanding_amount"]) for i in invs)
    flags = list(extra_flags)
    amt_pts = 0
    if pay_c == total_out:
        amt_pts, amt_note = WEIGHTS["amount"], "Payment equals combined outstanding balance exactly"
    elif pay_c > total_out:
        amt_pts, amt_note = 5, f"Payment exceeds outstanding balance by {money(pay_c - total_out):,.2f}"
        flags.append("OVERPAYMENT")
    elif total_out - pay_c <= VARIANCE_PCT * total_out and kind != "PARTIAL":
        amt_pts, amt_note = 10, f"Payment is {money(total_out - pay_c):,.2f} short of the outstanding balance (≤ 2%)"
        flags.append("VARIANCE")
    else:
        amt_pts, amt_note = 15, f"Partial payment - {money(total_out - pay_c):,.2f} would remain outstanding"
        flags.append("PARTIAL")
    payer_pts = {"VA": 30, "NAME_EXACT": 24, "NAME_FUZZY": 12, "NONE": 0}[payer_basis]
    if payer_basis == "NONE":
        flags.append("PAYER_UNVERIFIED")
    ids = {norm_invoice(i["invoice_id"]) for i in invs}
    if explicit_refs:
        ref_pts = round(WEIGHTS["reference"] * (len(ids & explicit_refs) / max(len(explicit_refs), 1)) * (len(ids & explicit_refs) / max(len(ids), 1)))
    else:
        ref_pts = 0
        flags.append("MISSING_REFERENCE")
    rem_pts = WEIGHTS["remittance"] if explicit_refs else 0
    date_pts = _date_pts(pay, invs)
    breakdown = {"payer": payer_pts, "reference": ref_pts, "amount": amt_pts, "date": date_pts, "remittance": rem_pts}
    evidence = []
    names = ", ".join(i["invoice_id"] for i in invs)
    if payer_basis != "NONE":
        evidence.append({"type": "PAYER", "text": {"VA": f"Virtual account {pay['virtual_account']} verifies the payer",
                                                   "NAME_EXACT": f"Payer name '{pay['payer_name']}' matches customer master",
                                                   "NAME_FUZZY": f"Payer name '{pay['payer_name']}' only approximately matches customer master"}[payer_basis],
                         "source": "customer master"})
    if explicit_refs:
        for src, quote in ref_ctx:
            evidence.append({"type": "REFERENCE", "text": f"{src} cites {names}", "source": src, "quote": quote})
    evidence.append({"type": "AMOUNT", "text": amt_note, "source": "payment vs ledger"})
    if date_pts:
        evidence.append({"type": "DATE", "text": f"Payment date {pay['payment_date']} is consistent with invoice dates", "source": "payment vs ledger"})
    return {"kind": kind, "allocations": allocs, "unallocated": money(left), "score": sum(breakdown.values()),
            "breakdown": breakdown, "evidence": evidence, "flags": flags}


def _template_explanation(pay, cand, payer_name):
    ids = " and ".join(a["invoice_id"] for a in cand["allocations"])
    blocking = [f for f in cand["conflicts"] if f in BLOCKING]
    bits = []
    if any(e["type"] == "PAYER" for e in cand["evidence"]):
        bits.append("the payer evidence supports " + (payer_name or "the customer"))
    if any(e["type"] == "REFERENCE" for e in cand["evidence"]):
        bits.append("an explicit invoice reference points to it")
    if not blocking and "PARTIAL" not in cand["conflicts"]:
        bits.append("the outstanding balance matches the payment amount")
    strength = "a strong candidate" if not blocking else "a candidate that needs finance review"
    s = f"{pay['payment_id']} is {strength} for allocation to {ids}" + (f" because {', '.join(bits)}." if bits else ".")
    if "PARTIAL" in cand["conflicts"]:
        rem = sum(a["remaining_after"] for a in cand["allocations"])
        s += f" It is a partial payment; {rem:,.2f} would remain outstanding."
    if blocking:
        s += " Open concerns: " + "; ".join(CONFLICT_TEXT[f] for f in blocking) + ""
    s += " This is a proposal only - nothing is approved or posted until an authorised finance user decides."
    return s


def analyse(conn, pay, mode="hybrid"):
    """Pure analysis. Returns dict(status, flags, candidates, rejected, extraction, payer fields)."""
    cust, inv = _load(conn)
    payer_id, basis, payer_conflict = resolve_payer(pay, cust)
    flags, rejected = [], []
    if payer_conflict:
        flags.append("PAYER_CONFLICT")
    # ---- evidence gathering
    extraction = ai.extract_remittance(pay["remittance_text"]) if mode == "hybrid" else None
    tokens, ctx = [], []
    if pay["reference"]:
        t = find_invoice_tokens(pay["reference"])
        tokens += [(x, "Payment reference") for x in t]
        ctx += [("Payment reference", pay["reference"])] if t else []
    if extraction and extraction["invoice_references"]:
        tokens += [(x, "Remittance text (AI-extracted)") for x in extraction["invoice_references"]]
        ctx.append(("Remittance text (AI-extracted)", extraction["evidence_text"] or pay["remittance_text"][:140]))
    if extraction and extraction["injection_flags"]:
        flags.append("INJECTION_DETECTED")
    known, prefix_groups, seen = [], [], set()
    for tok, src in tokens:
        n = norm_invoice(tok)
        if n in seen:
            continue
        seen.add(n)
        hit = next((i for i in inv.values() if norm_invoice(i["invoice_id"]) == n), None)
        if hit:
            known.append(hit)
            continue
        pref = [i for i in inv.values() if norm_invoice(i["invoice_id"]).startswith(n) and len(n) >= 6]
        if len(pref) >= 2:
            prefix_groups.append((tok, pref))
        else:
            flags.append("UNKNOWN_REFERENCE")
            rejected.append({"invoice_id": tok, "reason": "Reference does not exist in the invoice ledger - ignored, never created"})
    # ---- eligibility
    def eligible(i):
        if i["outstanding_amount"] <= 0 or i["status"] == "SETTLED":
            return "Invoice already settled"
        if i["currency"] != pay["currency"]:
            return f"Currency mismatch ({i['currency']} vs {pay['currency']}) with no approved conversion basis"
        if payer_id and i["customer_id"] != payer_id:
            return f"Belongs to {cust[i['customer_id']]['name']}, not the verified payer {cust[payer_id]['name']}"
        return None
    cands, ref_elig = [], []
    for i in known:
        why = eligible(i)
        if why:
            rejected.append({"invoice_id": i["invoice_id"], "reason": why})
            if "Belongs to" in why:
                flags.append("PAYER_CONFLICT")
        else:
            ref_elig.append(i)
    explicit = {norm_invoice(i["invoice_id"]) for i in known}
    if payer_id:  # show same-amount invoices that were excluded because they belong to someone else
        for i in inv.values():
            if i["customer_id"] != payer_id and i["currency"] == pay["currency"] and cents(i["outstanding_amount"]) == cents(pay["amount"]) and i["outstanding_amount"] > 0:
                rejected.append({"invoice_id": i["invoice_id"], "reason": f"Same amount, but belongs to {cust[i['customer_id']]['name']} - cross-customer allocation is not permitted"})
    if ref_elig:
        extra = ["REFERENCE_PARTIAL_COVERAGE"] if len(ref_elig) < len(known) else []
        cands.append(_build_candidate(pay, "REFERENCE", ref_elig, payer_id, basis, explicit & {norm_invoice(i["invoice_id"]) for i in ref_elig} or explicit, ctx, extra))
    elif prefix_groups or payer_id:
        # pool search (restricted to prefix-matched invoices when a non-unique reference was given)
        restrict = {i["invoice_id"] for _, g in prefix_groups for i in g}
        pool = [i for i in inv.values() if not eligible(i) and (not restrict or i["invoice_id"] in restrict)]
        if prefix_groups and not payer_id:
            pool = [i for i in pool]
        pool = sorted(pool, key=lambda i: (i["due_date"], i["invoice_id"]))[:POOL_MAX]
        pay_c = cents(pay["amount"])
        extra = ["NON_UNIQUE_REFERENCE"] if prefix_groups else []
        found = _subsets(pool, pay_c)
        kind = "AMOUNT_MATCH"
        if not found:
            found = _subsets(pool, pay_c, k_max=3, tol=int(VARIANCE_PCT * pay_c / (1 - VARIANCE_PCT))) if not prefix_groups else []
            found = [c for c in found if sum(cents(i["outstanding_amount"]) for i in c) > pay_c]
            kind = "VARIANCE_MATCH"
        if not found:
            found = [(i,) for i in pool if cents(i["outstanding_amount"]) > pay_c][:3]
            kind = "PARTIAL"
        pref_ids = {norm_invoice(i["invoice_id"]) for _, g in prefix_groups for i in g}
        for combo in found[:6]:
            c = _build_candidate(pay, kind, list(combo), payer_id, basis, set(), [], extra)
            if prefix_groups:  # plausible partial reference earns partial credit only
                c["breakdown"]["reference"] = 10
                c["score"] = sum(c["breakdown"].values())
                c["flags"] = [f for f in c["flags"] if f != "MISSING_REFERENCE"]
                c["evidence"].append({"type": "REFERENCE", "text": f"Reference '{prefix_groups[0][0]}' is a prefix of {len(prefix_groups[0][1])} invoices", "source": "Payment reference", "quote": pay["reference"]})
            cands.append(c)
    if prefix_groups:
        flags.append("NON_UNIQUE_REFERENCE")
    cands.sort(key=lambda c: (-c["score"], len(c["allocations"]), c["allocations"][0]["invoice_id"]))
    cands = cands[:5]
    # ---- conflicts / status
    pool_based = [c for c in cands if c["kind"] != "REFERENCE"]
    if len(cands) >= 2 and (len(pool_based) == len(cands)) and cands[0]["score"] - cands[1]["score"] < 10:
        flags.append("AMBIGUOUS")
    for c in cands:
        c["conflicts"] = sorted(set(c.pop("flags") + flags))
        if c["kind"] == "REFERENCE" and "MISSING_REFERENCE" in c["conflicts"]:
            c["conflicts"].remove("MISSING_REFERENCE")
    if not cands:
        status = "UNMATCHED"
    elif any(f in BLOCKING for c in cands[:1] for f in c["conflicts"]):
        status = "NEEDS_REVIEW"
    else:
        status = "SUGGESTED"
    return {"status": status, "flags": sorted(set(flags)), "candidates": cands, "rejected": rejected,
            "extraction": extraction, "payer_id": payer_id, "payer_basis": basis, "payer_note": payer_conflict,
            "payer_name": cust[payer_id]["name"] if payer_id else None}


def run_matching(conn, payment_ids=None, mode="hybrid", actor="system:rules-engine", use_llm_explain=True):
    q = "SELECT * FROM payments WHERE status='RECEIVED'" if payment_ids is None else \
        f"SELECT * FROM payments WHERE payment_id IN ({','.join('?' * len(payment_ids))}) AND status IN ('RECEIVED','SUGGESTED','NEEDS_REVIEW','UNMATCHED')"
    pays = rows(conn.execute(q, payment_ids or []))
    pays.sort(key=lambda p: p["seq"] or 0)
    summary = {"processed": 0, "by_status": {}}
    for p in pays:
        prev = p["status"]
        conn.execute("DELETE FROM candidates WHERE payment_id=? AND status='OPEN'", (p["payment_id"],))
        # Duplicate transaction identifier -> never allocate twice
        dup = conn.execute("SELECT payment_id FROM payments WHERE bank_txn_id=? AND seq<? AND status!='DUPLICATE' ORDER BY seq LIMIT 1",
                           (p["bank_txn_id"], p["seq"] or 0)).fetchone()
        if p["bank_txn_id"] and dup:
            conn.execute("UPDATE payments SET status='DUPLICATE', duplicate_of=? WHERE payment_id=?", (dup["payment_id"], p["payment_id"]))
            audit(conn, p["payment_id"], "payment", "DUPLICATE_DETECTED", "system:rules-engine", prev, "DUPLICATE",
                  {"duplicate_of": dup["payment_id"], "bank_txn_id": p["bank_txn_id"]}, "bank_txn_id")
            summary["by_status"]["DUPLICATE"] = summary["by_status"].get("DUPLICATE", 0) + 1
            summary["processed"] += 1
            continue
        if prev == "RECEIVED":
            audit(conn, p["payment_id"], "payment", "NORMALIZED", actor, "RECEIVED", "NORMALIZED", {"currency": p["currency"], "amount": p["amount"]})
        r = analyse(conn, p, mode)
        for rank, c in enumerate(r["candidates"], 1):
            facts = {"payment": p["payment_id"], "payer": r["payer_name"], "allocations": c["allocations"], "flags": c["conflicts"], "score": c["score"]}
            tmpl = _template_explanation(p, c, r["payer_name"])
            text, src = ai.explain(facts, tmpl) if (mode == "hybrid" and use_llm_explain) else (tmpl, "template")
            conn.execute(
                "INSERT INTO candidates(payment_id,rank,kind,allocations,score,breakdown,evidence,conflicts,explanation,explanation_source)"
                " VALUES(?,?,?,?,?,?,?,?,?,?)",
                (p["payment_id"], rank, c["kind"], json.dumps(c["allocations"]), c["score"], json.dumps(c["breakdown"]),
                 json.dumps(c["evidence"]), json.dumps(c["conflicts"]), text, src))
        if r["payer_note"]:
            r["rejected"].append({"invoice_id": "—", "reason": r["payer_note"]})
        conn.execute("UPDATE payments SET payer_id=?, payer_basis=?, extraction=?, rejected=?, flags=?, status=? WHERE payment_id=?",
                     (r["payer_id"], r["payer_basis"], json.dumps(r["extraction"]), json.dumps(r["rejected"]),
                      json.dumps(r["flags"]), r["status"], p["payment_id"]))
        audit(conn, p["payment_id"], "payment", "MATCHES_GENERATED", actor, prev, r["status"],
              {"candidates": len(r["candidates"]), "flags": r["flags"], "mode": mode,
               "top_score": r["candidates"][0]["score"] if r["candidates"] else None,
               "extraction_source": (r["extraction"] or {}).get("source")},
              "remittance_text" if r["extraction"] and r["extraction"]["invoice_references"] else "payment fields")
        summary["by_status"][r["status"]] = summary["by_status"].get(r["status"], 0) + 1
        summary["processed"] += 1
    conn.commit()
    return summary
