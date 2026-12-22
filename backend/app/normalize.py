"""Stage 1 - Normalisation helpers."""
import difflib
import re

_SUFFIX = {"ltd", "limited", "pvt", "private", "m", "s", "ms", "co", "company", "inc", "llp", "the"}


def norm_invoice(s) -> str:
    """INV-001, inv001 and 'INV 001' -> INV001 (digits are preserved, so INV-0010 != INV-001)."""
    return re.sub(r"[^A-Z0-9]", "", str(s or "").upper())


def norm_name(s) -> str:
    s = re.sub(r"[^a-z0-9 ]", " ", str(s or "").lower())
    return " ".join(w for w in s.split() if w not in _SUFFIX)


def name_similarity(a, b) -> float:
    a, b = norm_name(a), norm_name(b)
    if not a or not b:
        return 0.0
    ratio = difflib.SequenceMatcher(None, a, b).ratio()
    wa, wb = a.split(), b.split()
    short, long_ = (wa, wb) if len(wa) <= len(wb) else (wb, wa)
    if len(short) == len(long_) and all(l.startswith(s) for s, l in zip(short, long_)):
        ratio = max(ratio, 0.88)  # abbreviations such as "Apex Comp."
    return ratio


def cents(x) -> int:
    return int(round(float(x) * 100))


def money(c: int) -> float:
    return round(c / 100.0, 2)


_INV_TOKEN = re.compile(r"\bINV[\s\-_/]*\d{2,}\b", re.I)


def find_invoice_tokens(text: str):
    """Deterministic reference finder used as the rules baseline and as AI fallback."""
    return [re.sub(r"\s+", "", m.group(0)) for m in _INV_TOKEN.finditer(text or "")]
