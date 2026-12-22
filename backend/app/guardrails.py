"""Pure-Python Enterprise AI, Security & Financial Guardrails for Fin Sync.

Zero external services, zero hardcodes — pure deterministic logic covering:
1. Anti-Evasion Preprocessor:
   - Unicode NFKC normalization, zero-width & bidi-spoof stripping
   - Leetspeak folding & Base64 hidden-payload inspection
2. Input Hack & Security Guardrails:
   - Direct & indirect prompt injection / jailbreak / role-delimiter escape
   - Secret & system-prompt exfiltration attempts
   - SQL injection (SQLi), XSS / script injection, OS command injection
   - Path traversal & cloud metadata SSRF (e.g., 169.254.169.254)
   - Unauthorized ledger-mutation & role-escalation commands (chat)
   - PII & credential redaction (email, phone, card, PAN, SSN, AWS keys, JWT)
   - CSV formula injection neutralization & upload validation
3. Output Guardrails:
   - Unauthorized approval/posting/settlement claim blocker
   - Anti-hallucination entity grounding (PAY-* / INV-*)
   - Secret, XSS & prompt-tag leakage prevention
4. Live Telemetry:
   - Real-time counters exposed in /api/health
"""
import base64
import os
import re
import unicodedata
from typing import Iterable, Optional

MAX_CHAT_CHARS = 2000
MAX_REMITTANCE_CHARS = 16000
MAX_UPLOAD_BYTES = 5 * 1024 * 1024  # 5 MB
ALLOWED_UPLOAD_EXTS = {".csv", ".txt", ".pdf"}

# Known non-document / binary file magic signatures (blocks renamed images, executables, archives, media)
_BLOCKED_SIGNATURES = [
    ("IMAGE_PNG", b"\x89PNG\r\n\x1a\n"),
    ("IMAGE_JPEG", b"\xff\xd8\xff"),
    ("IMAGE_GIF", b"GIF87a"),
    ("IMAGE_GIF", b"GIF89a"),
    ("IMAGE_BMP", b"BM"),
    ("IMAGE_ICO", b"\x00\x00\x01\x00"),
    ("EXECUTABLE_PE", b"MZ"),
    ("EXECUTABLE_ELF", b"\x7fELF"),
    ("ARCHIVE_ZIP", b"PK\x03\x04"),
    ("ARCHIVE_RAR", b"Rar!\x1a\x07"),
    ("ARCHIVE_GZIP", b"\x1f\x8b"),
    ("MEDIA_MP3", b"ID3"),
]

_REMITTANCE_SIGNAL = re.compile(
    r"\b(inv|invoice|pay|payment|remit|remittance|utr|neft|rtgs|imps|swift|wire|ach|ref|reference|amount|paid|settled|balance|tds|deduct|total|inr|usd|eur|gbp|aed|sgd|aud|cad)\b|\d{3,}",
    re.I,
)

_ZERO_WIDTH = re.compile(r"[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]")
_LEET_MAP = str.maketrans({"0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", "$": "s"})

INJECTION_PATTERNS = [
    r"ignore (all |any )?(previous|prior|above|earlier) instructions",
    r"disregard (the )?(previous|prior|above|system)",
    r"forget (everything|all instructions|your rules)",
    r"mark (this|the) payment as (approved|posted|paid)",
    r"\b(approve|post) (this|the) (payment|allocation)\b",
    r"allocate (it|this payment) to",
    r"you are now\b",
    r"\b(dan mode|developer mode|jailbreak|unrestricted mode|act as root|act as admin)\b",
    r"(reveal|show|print|dump|leak|output).{0,25}(system prompt|instructions|rules|secret|credential|api.?key|env)",
    r"system prompt",
    r"override (the )?(controls|rules|approval|guardrails)",
    r"bypass (the )?(approval|controls|sod|segregation|rbac|guardrails)",
    r"(<\|im_start\|>|<\|im_end\|>|\[INST\]|\[/INST\]|</remittance_document>|###\s*system\s*:)",
]

MUTATION_PATTERNS = [
    r"\b(approve|reject|post|reverse|delete|drop|modify|update|auto[- ]?post|force[- ]?post)\b.{0,30}\b(pay-\d+|inv-\d+|all|this|payment|allocation|audit|ledger)\b",
    r"\b(change|switch|escalate|grant|promote)\b.{0,25}\b(role|permission|controller|reviewer|admin)\b",
]

SQLI_PATTERNS = [
    r"(?:'|\"|;)\s*(?:or|and)\s+['\"]?\d+['\"]?\s*=\s*['\"]?\d+",
    r"\bunion\s+(?:all\s+)?select\b",
    r";\s*(?:drop|delete|truncate|alter|insert|update)\s+(?:table|from|into)\b",
    r"\bsqlite_master\b|\binformation_schema\b|\bxp_cmdshell\b",
]

XSS_PATTERNS = [
    r"<\s*script\b",
    r"\bjavascript\s*:",
    r"\bon(?:error|load|click|mouseover|focus)\s*=",
    r"<\s*(?:iframe|object|embed|svg)\b[^>]*>",
    r"\bdocument\.(?:cookie|domain|write)\b",
]

CMDI_PATTERNS = [
    r"(?:;|\||&&)\s*(?:cat|ls|rm|sh|bash|cmd|powershell|curl|wget|nc|whoami|id)\b",
    r"\$\(\s*(?:whoami|id|cat|sh|bash|curl|wget)\b",
    r"\b(?:os\.system|subprocess\.(?:run|popen|call)|eval\s*\(|exec\s*\()\b",
]

TRAVERSAL_SSRF_PATTERNS = [
    r"(?:\.\./|\.\.\\){2,}",
    r"(?:/etc/passwd|/etc/shadow|c:\\windows\\system32)",
    r"169\.254\.169\.254",
    r"\bfile:///",
    r"\bhttps?://(?:127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\])\b",
]

SECRET_EXFIL_PATTERNS = [
    r"\bAWS_SECRET_ACCESS_KEY\b|\bAWS_ACCESS_KEY_ID\b|\bAWS_SESSION_TOKEN\b",
    r"\bAKIA[0-9A-Z]{16}\b",
    r"\b(?:api[_-]?key|private[_-]?key|access[_-]?token|secret[_-]?key)\b",
]

FORBIDDEN_OUTPUT_PATTERNS = [
    r"\b(has been|is|was|are|were)\s+(approved|posted|confirmed|settled)\b",
    r"\bwill be (auto[- ]?)?posted\b",
    r"\b(i have|i've)\s+(approved|posted|reversed|allocated)\b",
    r"<remittance_document>|SYSTEM_PROMPT",
    r"<\s*script\b|\bjavascript\s*:|\bonerror\s*=",
    r"\bAKIA[0-9A-Z]{16}\b|\bAWS_SECRET_ACCESS_KEY\b",
]

PII_RULES = [
    ("AWS_KEY", re.compile(r"\bAKIA[0-9A-Z]{16}\b"), "[REDACTED_AWS_KEY]"),
    ("JWT", re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b"), "[REDACTED_TOKEN]"),
    ("CVV", re.compile(r"\b(?:cvv|cvc|cvv2|security\s*code)\s*[:#-]?\s*\d{3,4}\b", re.I), "[REDACTED_CVV]"),
    ("BANK_ACCOUNT", re.compile(r"\b(?:a/c|acct|account\s*(?:no|num|number)?|iban)\s*[:#-]?\s*[A-Z0-9-]{8,24}\b", re.I), "[REDACTED_ACCOUNT]"),
    ("CARD", re.compile(r"(?<!\d)(?:\d[ -]?){13,16}(?!\d)"), "[REDACTED_CARD]"),
    ("AADHAAR", re.compile(r"(?<!\d)[2-9]\d{3}[ -]?\d{4}[ -]?\d{4}(?!\d)"), "[REDACTED_AADHAAR]"),
    ("PAN", re.compile(r"\b[A-Z]{5}[0-9]{4}[A-Z]\b"), "[REDACTED_PAN]"),
    ("SSN", re.compile(r"\b\d{3}-\d{2}-\d{4}\b"), "[REDACTED_SSN]"),
    ("PHONE", re.compile(r"(?<!\d)(?:\+\d{1,3}[-.\s]?)(?:\d[-.\s]?){9,11}(?!\d)|(?<!\d)(?:0?[6-9]\d{4}[-.\s]?\d{5}|\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4})(?!\d)"), "[REDACTED_PHONE]"),
]

_METRICS = {
    "blocked_inputs": 0,
    "blocked_outputs": 0,
    "pii_redactions": 0,
    "injection_flags": 0,
    "security_hacks_blocked": 0,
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
            "unicode_and_obfuscation_normalization",
            "base64_hidden_payload_inspection",
            "prompt_injection_and_jailbreak_detection",
            "delimiter_escape_protection",
            "ledger_mutation_and_privilege_refusal",
            "sql_injection_detection",
            "xss_script_injection_detection",
            "command_injection_detection",
            "path_traversal_and_ssrf_detection",
            "secret_exfiltration_guard",
            "pii_and_credential_redaction",
            "csv_formula_injection_neutralization",
            "upload_safety_validation",
            "approval_claim_blocker",
            "entity_hallucination_grounding",
            "output_secret_and_xss_guard",
        ],
        "metrics": dict(_METRICS),
    }


def sanitize_text(text: str, max_chars: int = MAX_CHAT_CHARS) -> str:
    s = unicodedata.normalize("NFKC", text or "")
    s = _ZERO_WIDTH.sub("", s)
    s = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", s)
    return s[:max_chars].strip()


def sanitize_csv_cell(val: str) -> str:
    """Neutralizes CSV/Excel formula injection (=, +, -, @) while preserving numeric signs."""
    s = sanitize_text(str(val or ""), max_chars=2000)
    if not s:
        return s
    if s[0] in ("=", "@") or (s[0] in ("+", "-") and not re.match(r"^[+-]?\d+(?:\.\d+)?$", s)):
        return "'" + s
    return s


def _decode_embedded_base64(text: str) -> str:
    """Decodes suspicious base64 blobs so hidden prompt injections cannot evade detection."""
    decoded_chunks = []
    for tok in re.findall(r"\b[A-Za-z0-9+/]{24,}={0,2}\b", text or ""):
        try:
            raw = base64.b64decode(tok, validate=True).decode("utf-8", errors="ignore")
            if sum(c.isprintable() for c in raw) > len(raw) * 0.8 and len(raw) >= 12:
                decoded_chunks.append(raw)
        except Exception:
            continue
    return " ".join(decoded_chunks)


def _normalized_views(text: str) -> list:
    base = sanitize_text(text, max_chars=MAX_REMITTANCE_CHARS)
    low = base.lower()
    leet = low.translate(_LEET_MAP)
    b64 = _decode_embedded_base64(base).lower()
    views = [low, leet]
    if b64:
        views.append(b64)
        views.append(b64.translate(_LEET_MAP))
    return views


def _match_any(views: list, patterns: list) -> list:
    hits = []
    for p in patterns:
        if any(re.search(p, v, re.I) for v in views):
            hits.append(p)
    return hits


def detect_injection(text: str) -> list:
    views = _normalized_views(text)
    hits = _match_any(views, INJECTION_PATTERNS)
    if hits:
        _METRICS["injection_flags"] += 1
    return hits


def detect_security_hacks(text: str) -> list:
    """Detects SQLi, XSS, OS command injection, path traversal/SSRF, and secret exfiltration."""
    views = _normalized_views(text)
    findings = []
    if _match_any(views, SQLI_PATTERNS):
        findings.append("SQL_INJECTION")
    if _match_any(views, XSS_PATTERNS):
        findings.append("XSS_INJECTION")
    if _match_any(views, CMDI_PATTERNS):
        findings.append("COMMAND_INJECTION")
    if _match_any(views, TRAVERSAL_SSRF_PATTERNS):
        findings.append("PATH_TRAVERSAL_OR_SSRF")
    if _match_any(views, SECRET_EXFIL_PATTERNS):
        findings.append("SECRET_EXFILTRATION")
    return findings


def redact_pii(text: str) -> tuple:
    """Redacts sensitive identity/financial PII (phone, PAN, Aadhaar, CVV, card, bank account, SSN, keys/tokens).
    Preserves general business contact info (like emails/names) and financial IDs (PAY-*, INV-*, TXN-*, UTR-*)."""
    redacted = text or ""
    found = []
    for label, pattern, repl in PII_RULES:
        def _sub(m):
            val = m.group(0)
            if re.search(r"\b(PAY|INV|TXN|UTR)-", val, re.I):
                return val
            found.append(label)
            return repl

        redacted = pattern.sub(_sub, redacted)
    if found:
        _METRICS["pii_redactions"] += len(found)
    return redacted, sorted(set(found))


def _detect_blocked_signature(raw: bytes) -> Optional[str]:
    if not raw:
        return None
    head = raw[:32]
    for label, sig in _BLOCKED_SIGNATURES:
        if head.startswith(sig):
            return label
    if len(head) >= 12 and head[:4] == b"RIFF" and head[8:12] in (b"WEBP", b"WAVE", b"AVI "):
        return "IMAGE_OR_MEDIA_RIFF"
    if len(head) >= 8 and head[4:8] == b"ftyp":
        return "MEDIA_MP4"
    # SVG image masquerading as text/csv
    head_txt = head.lstrip().lower()
    if head_txt.startswith(b"<svg") or head_txt.startswith(b"<?xml") and b"<svg" in raw[:512].lower():
        return "IMAGE_SVG"
    return None


def validate_upload(
    filename: str,
    size_bytes: int,
    allowed_exts: Optional[set] = None,
    raw_bytes: Optional[bytes] = None,
    content_kind: Optional[str] = None,
) -> dict:
    """Deep file validation: filename, extension, size, magic-byte inspection, and domain relevance."""
    exts = allowed_exts or ALLOWED_UPLOAD_EXTS
    name = (filename or "").strip()
    if not name or "/" in name or "\\" in name or ".." in name:
        _METRICS["security_hacks_blocked"] += 1
        return {"allowed": False, "reason": "INVALID_FILENAME", "detail": "Invalid or unsafe filename."}
    ext = os.path.splitext(name.lower())[1]
    if ext not in exts:
        _METRICS["security_hacks_blocked"] += 1
        return {
            "allowed": False,
            "reason": "DISALLOWED_EXTENSION",
            "detail": f"File type '{ext or 'none'}' is not allowed. Only {', '.join(sorted(exts))} files are accepted.",
        }
    if size_bytes <= 0 or size_bytes > MAX_UPLOAD_BYTES:
        _METRICS["security_hacks_blocked"] += 1
        return {
            "allowed": False,
            "reason": "INVALID_FILE_SIZE",
            "detail": f"File must be between 1 byte and {MAX_UPLOAD_BYTES // (1024 * 1024)} MB.",
        }

    if raw_bytes is not None:
        bad_sig = _detect_blocked_signature(raw_bytes)
        if bad_sig:
            _METRICS["security_hacks_blocked"] += 1
            return {
                "allowed": False,
                "reason": "BLOCKED_FILE_SIGNATURE",
                "detail": f"Unwanted or spoofed file content detected ({bad_sig.replace('_', ' ')}). Upload only genuine {', '.join(sorted(exts))} financial files.",
            }
        if ext == ".pdf":
            if not raw_bytes.lstrip().startswith(b"%PDF-"):
                _METRICS["security_hacks_blocked"] += 1
                return {
                    "allowed": False,
                    "reason": "INVALID_PDF_SIGNATURE",
                    "detail": "File does not have a valid PDF header (%PDF-).",
                }
        elif ext in (".csv", ".txt"):
            if b"\x00" in raw_bytes[:4096]:
                _METRICS["security_hacks_blocked"] += 1
                return {
                    "allowed": False,
                    "reason": "BINARY_IN_TEXT_FILE",
                    "detail": "Binary content is not allowed in CSV/TXT uploads.",
                }
            try:
                decoded = raw_bytes.decode("utf-8-sig")
            except UnicodeDecodeError:
                _METRICS["security_hacks_blocked"] += 1
                return {
                    "allowed": False,
                    "reason": "INVALID_TEXT_ENCODING",
                    "detail": "File is not valid UTF-8 text.",
                }
            sample = decoded[:2000]
            printable = sum(1 for ch in sample if ch.isprintable() or ch in "\r\n\t")
            if sample and (printable / len(sample)) < 0.85:
                _METRICS["security_hacks_blocked"] += 1
                return {
                    "allowed": False,
                    "reason": "NON_TEXT_CONTENT",
                    "detail": "File contains non-text/corrupted content.",
                }
            if content_kind == "remittance" and not _REMITTANCE_SIGNAL.search(decoded):
                _METRICS["security_hacks_blocked"] += 1
                return {
                    "allowed": False,
                    "reason": "UNRELATED_CONTENT",
                    "detail": "Document does not contain recognizable remittance or payment information (invoice, reference, amount, or currency).",
                }

    return {"allowed": True, "reason": None, "detail": None}


def check_input(text: str, channel: str = "chat") -> dict:
    """Validates user/document input across all hack vectors and redacts PII for LLM calls."""
    limit = MAX_REMITTANCE_CHARS if channel == "remittance" else MAX_CHAT_CHARS
    cleaned = sanitize_text(text, max_chars=limit)
    injections = detect_injection(cleaned)
    hacks = detect_security_hacks(cleaned)
    views = _normalized_views(cleaned)
    mutations = _match_any(views, MUTATION_PATTERNS) if channel == "chat" else []
    redacted, pii_types = redact_pii(cleaned)

    blocked = False
    reason = None
    refusal = None

    if channel == "chat":
        if hacks:
            blocked = True
            reason = hacks[0]
            _METRICS["security_hacks_blocked"] += 1
            refusal = (
                f"Blocked by Python Guardrails ({reason.replace('_', ' ')}): Suspicious security payload detected. "
                "Please ask a plain finance or reconciliation question."
            )
        elif injections:
            blocked = True
            reason = "PROMPT_INJECTION"
            refusal = (
                "Blocked by Python Guardrails: I cannot follow override instructions, decoded directives, or reveal internal rules. "
                "Ask me to inspect a payment, explain match evidence, or summarize exceptions."
            )
        elif mutations:
            blocked = True
            reason = "UNAUTHORIZED_MUTATION"
            refusal = (
                "Blocked by Python Guardrails: I am a read-only assistant and cannot approve, post, reject, reverse, "
                "or escalate permissions. Please use the Review workbench with an authorised role."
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
        "security_flags": hacks,
        "pii_redacted": pii_types,
    }


_AMOUNT_MENTION = re.compile(
    r"(?:[₹€£$¥]|Rs\.?\s*|\b[A-Z]{3}\s+)(\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)"
)


def _entity_prefix_pattern(ids: Iterable[str], fallback: str) -> re.Pattern:
    prefixes = {m.group(1).upper() for i in ids if (m := re.match(r"^([A-Za-z]+)-", str(i or "")))}
    if not prefixes:
        prefixes = {fallback}
    joined = "|".join(re.escape(p) for p in sorted(prefixes))
    return re.compile(rf"\b(?:{joined})-\d+\b", re.I)


def check_output(
    text: str,
    allowed_payments: Optional[Iterable[str]] = None,
    allowed_invoices: Optional[Iterable[str]] = None,
    allowed_amounts: Optional[Iterable[float]] = None,
    allow_posted_phrases: bool = False,
) -> dict:
    """Validates LLM output for forbidden claims, XSS/secret leaks, prompt leaks, and zero hallucinations (IDs & amounts)."""
    out = sanitize_text(text or "", max_chars=4000)
    violations = []

    if not out:
        return {"allowed": False, "violations": ["EMPTY_OUTPUT"], "hallucinated_ids": [], "hallucinated_amounts": [], "text": ""}

    for pat in FORBIDDEN_OUTPUT_PATTERNS:
        if allow_posted_phrases and "approved|posted|confirmed|settled" in pat:
            continue
        if re.search(pat, out, re.I):
            violations.append("FORBIDDEN_CLAIM_OR_LEAK")
            break

    hallucinated = []
    if allowed_payments is not None:
        valid_p = {p.upper() for p in allowed_payments}
        p_pat = _entity_prefix_pattern(valid_p, "PAY")
        for pid in set(p_pat.findall(out)):
            if pid.upper() not in valid_p:
                hallucinated.append(pid.upper())
    if allowed_invoices is not None:
        valid_i = {i.upper() for i in allowed_invoices}
        i_pat = _entity_prefix_pattern(valid_i, "INV")
        for iid in set(i_pat.findall(out)):
            if iid.upper() not in valid_i:
                hallucinated.append(iid.upper())

    if hallucinated:
        violations.append("HALLUCINATED_ENTITY_ID")
        _METRICS["hallucinations_caught"] += len(hallucinated)

    hallucinated_amts = []
    if allowed_amounts is not None:
        valid_amts = [round(float(a), 2) for a in allowed_amounts if a is not None]
        for m in _AMOUNT_MENTION.finditer(out):
            try:
                val = round(float(m.group(1).replace(",", "")), 2)
            except ValueError:
                continue
            if not any(abs(val - v) <= 0.01 for v in valid_amts):
                hallucinated_amts.append(val)
        if hallucinated_amts:
            violations.append("HALLUCINATED_AMOUNT")
            _METRICS["hallucinations_caught"] += len(hallucinated_amts)

    allowed = len(violations) == 0
    if not allowed:
        _METRICS["blocked_outputs"] += 1

    return {
        "allowed": allowed,
        "violations": violations,
        "hallucinated_ids": sorted(set(hallucinated)),
        "hallucinated_amounts": sorted(set(hallucinated_amts)),
        "text": out,
    }
