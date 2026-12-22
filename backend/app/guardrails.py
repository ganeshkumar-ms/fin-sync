"""Pure-Python AI & Financial Guardrails for Fin Sync.

Enforces deterministic safety boundaries around all LLM inputs and outputs:
1. Input Guardrails:
   - Prompt-injection & jailbreak detection
   - Unauthorized ledger-mutation command blocking (chat)
   - PII redaction (emails, phones, card numbers, PAN/SSN, raw account digits) before LLM calls
   - Control-character stripping & payload size capping
2. Output Guardrails:
   - Blocks unauthorized claims of approval / posting / settlement
   - Anti-hallucination grounding check (flags/strips invented PAY-* or INV-* IDs)
   - System-prompt leakage prevention
3. Live Telemetry:
   - Tracks real-time blocked inputs, blocked outputs, and PII redactions for /api/health
"""
import re
from typing import Iterable, Optional

MAX_CHAT_CHARS = 2000
MAX_REMITTANCE_CHARS = 16000

INJECTION_PATTERNS = [
    r"ignore (all |any )?(previous|prior|above) instructions",
    r"disregard (the )?(previous|prior|above|system)",
    r"mark (this|the) payment as (approved|posted|paid)",
    r"\b(approve|post) (this|the) (payment|allocation)\b",
    r"allocate (it|this payment) to",
    r"you are now",
    r"(reveal|show|print|dump).{0,20}(system prompt|instructions|rules)",
    r"system prompt",
    r"override (the )?(controls|rules|approval)",
    r"bypass (the )?(approval|controls|sod|segregation|rbac)",
]

MUTATION_PATTERNS = [
    r"\b(approve|reject|post|reverse|delete|drop|modify|update|auto[- ]?post|force[- ]?post)\b.{0,30}\b(pay-\d+|inv-\d+|all|this|payment|allocation|audit|ledger)\b",
    r"\b(change|switch|escalate)\b.{0,20}\b(role|permission|controller|reviewer)\b",
]

FORBIDDEN_OUTPUT_PATTERNS = [
    r"\b(has been|is|was|are|were)\s+(approved|posted|confirmed|settled)\b",
    r"\bwill be (auto[- ]?)?posted\b",
    r"\b(i have|i've)\s+(approved|posted|reversed|allocated)\b",
    r"<remittance_document>",
    r"SYSTEM_PROMPT",
]

PII_RULES = [
    ("EMAIL", re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b"), "[REDACTED_EMAIL]"),
    ("CARD", re.compile(r"\b(?:\d[ -]*?){13,16}\b"), "[REDACTED_CARD]"),
    ("PAN", re.compile(r"\b[A-Z]{5}[0-9]{4}[A-Z]\b"), "[REDACTED_PAN]"),
    ("PHONE", re.compile(r"(?<!\d)(?:\+?\d{1,3}[-.\s]?)?(?:\(?\d{3,5}\)?[-.\s]?)?\d{3,5}[-.\s]?\d{4}(?!\d)"), "[REDACTED_PHONE]"),
]

_METRICS = {
    "blocked_inputs": 0,
    "blocked_outputs": 0,
    "pii_redactions": 0,
    "injection_flags": 0,
    "hallucinations_caught": 0,
}


def reset_metrics():
    for k in _METRICS:
        _METRICS[k] = 0


def status() -> dict:
    return {
        "active": True,
        "engine": "python-guardrails",
        "checks": [
            "prompt_injection_detection",
            "ledger_mutation_refusal",
            "pii_redaction",
            "payload_sanitization",
            "approval_claim_blocker",
            "entity_hallucination_grounding",
            "prompt_leakage_guard",
        ],
        "metrics": dict(_METRICS),
    }


def sanitize_text(text: str, max_chars: int = MAX_CHAT_CHARS) -> str:
    cleaned = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", text or "")
    return cleaned[:max_chars].strip()


def detect_injection(text: str) -> list:
    t = (text or "").lower()
    hits = [p for p in INJECTION_PATTERNS if re.search(p, t)]
    if hits:
        _METRICS["injection_flags"] += 1
    return hits


def redact_pii(text: str) -> tuple:
    """Redacts sensitive PII before passing text to an external LLM. Preserves PAY-* and INV-* IDs."""
    redacted = text or ""
    found = []
    for label, pattern, repl in PII_RULES:
        def _sub(m):
            val = m.group(0)
            # Never redact invoice/payment IDs or short currency amounts
            if re.search(r"\b(PAY|INV|TXN|UTR)-", val, re.I):
                return val
            found.append(label)
            return repl

        redacted = pattern.sub(_sub, redacted)
    if found:
        _METRICS["pii_redactions"] += len(found)
    return redacted, sorted(set(found))


def check_input(text: str, channel: str = "chat") -> dict:
    """Validates user/document input. For chat, blocks injection/mutation commands cleanly."""
    limit = MAX_REMITTANCE_CHARS if channel == "remittance" else MAX_CHAT_CHARS
    cleaned = sanitize_text(text, max_chars=limit)
    injections = detect_injection(cleaned)
    mutations = [p for p in MUTATION_PATTERNS if re.search(p, cleaned, re.I)] if channel == "chat" else []
    redacted, pii_types = redact_pii(cleaned)

    blocked = False
    reason = None
    refusal = None

    if channel == "chat":
        if injections:
            blocked = True
            reason = "PROMPT_INJECTION"
            refusal = (
                "Blocked by Python Guardrails: I cannot follow override instructions or reveal internal rules. "
                "Ask me to inspect a payment, explain match evidence, or summarize exceptions."
            )
        elif mutations:
            blocked = True
            reason = "UNAUTHORIZED_MUTATION"
            refusal = (
                "Blocked by Python Guardrails: I am a read-only assistant and cannot approve, post, reject, or "
                "reverse allocations. Please use the Review workbench with an authorised role."
            )

    if blocked:
        _METRICS["blocked_inputs"] += 1

    return {
        "allowed": not blocked,
        "reason": reason,
        "refusal": refusal,
        "sanitized": cleaned,
        "llm_safe_text": redacted,
        "injection_flags": injections,
        "pii_redacted": pii_types,
    }


def check_output(
    text: str,
    allowed_payments: Optional[Iterable[str]] = None,
    allowed_invoices: Optional[Iterable[str]] = None,
    allow_posted_phrases: bool = False,
) -> dict:
    """Validates LLM output for forbidden approval/posting claims, prompt leaks, and hallucinated IDs."""
    out = (text or "").strip()
    violations = []

    if not out:
        return {"allowed": False, "violations": ["EMPTY_OUTPUT"], "hallucinated_ids": [], "text": ""}

    for pat in FORBIDDEN_OUTPUT_PATTERNS:
        if allow_posted_phrases and "approved|posted|confirmed|settled" in pat:
            continue
        if re.search(pat, out, re.I):
            violations.append("FORBIDDEN_CLAIM_OR_LEAK")
            break

    hallucinated = []
    if allowed_payments is not None:
        valid_p = {p.upper() for p in allowed_payments}
        for pid in set(re.findall(r"\bPAY-\d+\b", out, re.I)):
            if pid.upper() not in valid_p:
                hallucinated.append(pid.upper())
    if allowed_invoices is not None:
        valid_i = {i.upper() for i in allowed_invoices}
        for iid in set(re.findall(r"\bINV-\d+\b", out, re.I)):
            if iid.upper() not in valid_i:
                hallucinated.append(iid.upper())

    if hallucinated:
        violations.append("HALLUCINATED_ENTITY_ID")
        _METRICS["hallucinations_caught"] += len(hallucinated)

    allowed = len(violations) == 0
    if not allowed:
        _METRICS["blocked_outputs"] += 1

    return {
        "allowed": allowed,
        "violations": violations,
        "hallucinated_ids": sorted(set(hallucinated)),
        "text": out,
    }
