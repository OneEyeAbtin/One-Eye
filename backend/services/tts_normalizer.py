"""Pure-Python English speech text normalizer run BEFORE every TTS engine.

Converts decimals ("6.7" -> "six point seven"), hardware/LLM units ("80.4 tok/s",
"7.47G VRAM", "512K", "64°C", "74.2W", "142ms", "0 MiB"), currency ("$19.99"),
version strings ("v1.12.0"), percentages, and markdown clutter into natural,
fluid spoken English so no TTS ever reads "6 dot 7" or raw symbols.
"""
from __future__ import annotations

import re

_ONES = (
    "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
    "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen",
    "seventeen", "eighteen", "nineteen",
)
_TENS = ("", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety")
_DIGIT_WORDS = ("zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine")


def _int_to_words(n: int) -> str:
    """Convert non-negative integer (up to billions) to clean spoken English words."""
    if n < 0:
        return "minus " + _int_to_words(-n)
    if n < 20:
        return _ONES[n]
    if n < 100:
        q, r = divmod(n, 10)
        return _TENS[q] if r == 0 else f"{_TENS[q]} {_ONES[r]}"
    if n < 1000:
        q, r = divmod(n, 100)
        head = f"{_ONES[q]} hundred"
        return head if r == 0 else f"{head} {_int_to_words(r)}"
    for scale, label in ((1_000_000_000, "billion"), (1_000_000, "million"), (1000, "thousand")):
        if n >= scale:
            q, r = divmod(n, scale)
            head = f"{_int_to_words(q)} {label}"
            return head if r == 0 else f"{head} {_int_to_words(r)}"
    return str(n)


def _digits_to_words(frac: str) -> str:
    return " ".join(_DIGIT_WORDS[int(ch)] for ch in frac if ch.isdigit())


def _number_to_words(num_str: str) -> str:
    """Convert integer or decimal string (optionally negative) to spoken English."""
    s = num_str.strip().replace(",", "")
    if not s:
        return num_str
    neg = False
    if s.startswith("-"):
        neg = True
        s = s[1:]
    elif s.startswith("+"):
        s = s[1:]
    if "." in s:
        int_part, frac_part = s.split(".", 1)
        try:
            int_val = int(int_part) if int_part else 0
        except ValueError:
            return num_str
        frac_digits = "".join(ch for ch in frac_part if ch.isdigit())
        spoken = f"{_int_to_words(int_val)} point {_digits_to_words(frac_digits)}" if frac_digits else _int_to_words(int_val)
    else:
        try:
            spoken = _int_to_words(int(s))
        except ValueError:
            return num_str
    return f"minus {spoken}" if neg else spoken


def _unit_plural(val_str: str, singular: str, plural: str) -> str:
    try:
        v = float(val_str.replace(",", ""))
        return singular if abs(v - 1.0) < 1e-9 else plural
    except ValueError:
        return plural


# Precompiled regexes (ordered from most specific to general)
_RE_CODE_BLOCK = re.compile(r"```[\s\S]*?```")
_RE_INLINE_CODE = re.compile(r"`([^`]+)`")
_RE_MD_LINK = re.compile(r"\[([^\]]+)\]\((?:https?://|file://|mailto:)[^)]+\)")
_RE_RAW_URL = re.compile(r"https?://\S+")
_RE_MD_HEADING = re.compile(r"(?m)^\s{0,6}#{1,6}\s*")
_RE_MD_RULE = re.compile(r"(?m)^\s*[-*_]{3,}\s*$")
_RE_MD_BULLET = re.compile(r"(?m)^\s*[-*•+]\s+")
_RE_BOLD_ITALIC = re.compile(r"(\*\*\*|\*\*|\*|__|_)([^*_\n]+)\1")
_RE_CURRENCY = re.compile(r"\$(\d[\d,]*(?:\.\d{1,2})?)")
_RE_VERSION = re.compile(r"\bv(\d+)\.(\d+)(?:\.(\d+))?(?:\.(\d+))?\b", re.IGNORECASE)
_RE_TOK_S = re.compile(r"(-?\d[\d,]*(?:\.\d+)?)\s*(?:tok(?:ens?)?\s*/\s*s(?:ec)?|t/s|tps)\b", re.IGNORECASE)
_RE_GIB = re.compile(r"(-?\d[\d,]*(?:\.\d+)?)\s*(?:GiB|GB|G)(?=\b|[^a-zA-Z])")
_RE_MIB = re.compile(r"(-?\d[\d,]*(?:\.\d+)?)\s*(?:MiB|MB)(?=\b|[^a-zA-Z])")
_RE_KIB = re.compile(r"(-?\d[\d,]*(?:\.\d+)?)\s*(?:KiB|KB)(?=\b|[^a-zA-Z])")
_RE_CTX_K = re.compile(r"(\d[\d,]*(?:\.\d+)?)\s*K\b")
_RE_TEMP_C = re.compile(r"(-?\d[\d,]*(?:\.\d+)?)\s*°\s*C\b")
_RE_TEMP_F = re.compile(r"(-?\d[\d,]*(?:\.\d+)?)\s*°\s*F\b")
_RE_DEG = re.compile(r"(-?\d[\d,]*(?:\.\d+)?)\s*°")
_RE_WATTS = re.compile(r"(\d[\d,]*(?:\.\d+)?)\s*W\b")
_RE_KHZ = re.compile(r"(\d[\d,]*(?:\.\d+)?)\s*kHz\b", re.IGNORECASE)
_RE_MHZ = re.compile(r"(\d[\d,]*(?:\.\d+)?)\s*MHz\b", re.IGNORECASE)
_RE_GHZ = re.compile(r"(\d[\d,]*(?:\.\d+)?)\s*GHz\b", re.IGNORECASE)
_RE_MS = re.compile(r"(\d[\d,]*(?:\.\d+)?)\s*ms\b")
_RE_PCT = re.compile(r"(-?\d[\d,]*(?:\.\d+)?)\s*%")
_RE_MULTIPLIER = re.compile(r"(\d[\d,]*(?:\.\d+)?)\s*[×x]\b")
_RE_RANGE = re.compile(r"(\d+(?:\.\d+)?)\s*[–—-]\s*(\d+(?:\.\d+)?)")
_RE_DECIMAL = re.compile(r"(?<![\w.])(-?\d[\d,]*\.\d+)(?![\w.])")
_RE_DASH_PAUSE = re.compile(r"\s+(?:—|–|-)\s+|—|–")
_RE_WS = re.compile(r"\s+")
_RE_PERSIAN_CHAR = re.compile(r"[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]")


def is_persian_text(text: str) -> bool:
    """Return True when text contains meaningful Persian/Arabic script (auto-routes to Persian TTS)."""
    if not text:
        return False
    fa_hits = len(_RE_PERSIAN_CHAR.findall(text))
    if fa_hits == 0:
        return False
    alpha = sum(1 for ch in text if ch.isalpha())
    return fa_hits >= 3 and (alpha == 0 or (fa_hits / alpha) >= 0.25)

# IPA-verified Kokoro/espeak pronunciation fixes (only terms espeak actually mangles!)
_ACRONYM_FIXES: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\bVRAM\b", re.IGNORECASE), "vee ram"),
    (re.compile(r"\bMoE\b"), "M O E"),
    (re.compile(r"\bMOE\b"), "M O E"),
    (re.compile(r"\bCLI\b"), "C L I"),
    (re.compile(r"\bGGUF\b", re.IGNORECASE), "G G U F"),
    (re.compile(r"\bCUDA\b", re.IGNORECASE), "kooda"),
    (re.compile(r"\bQwen\s*4\b", re.IGNORECASE), "Quen four"),
    (re.compile(r"\bQwen\s*3(?:\.5)?\b", re.IGNORECASE), lambda m: m.group(0).replace("Qwen", "Quen").replace("qwen", "Quen")),  # type: ignore[arg-type]
    (re.compile(r"\bQwen\b", re.IGNORECASE), "Quen"),
)


def _apply_pronunciation_fixes(s: str) -> str:
    for pat, repl in _ACRONYM_FIXES:
        s = pat.sub(repl, s)
    return s


def _normalize_core(text: str, preserve_dash_marker: bool = False) -> str:
    """Normalize text for natural, accurate English TTS pronunciation."""
    if not text:
        return ""
    s = str(text)

    # Persian / Farsi fast path: strip markdown & URLs cleanly while preserving full Persian script & ؟ ، punctuation!
    if is_persian_text(s):
        s = _RE_CODE_BLOCK.sub(" بلوک کد حذف شد. ", s)
        s = _RE_MD_LINK.sub(r"\1", s)
        s = _RE_RAW_URL.sub("", s)
        s = _RE_MD_RULE.sub(". ", s)
        s = _RE_MD_HEADING.sub("", s)
        s = _RE_MD_BULLET.sub("", s)
        s = _RE_INLINE_CODE.sub(r"\1", s)
        s = _RE_BOLD_ITALIC.sub(r"\2", s)
        s = s.replace("**", "").replace("__", "").replace("`", "")
        s = s.replace("—", "، ").replace("–", "، ")
        return _RE_WS.sub(" ", s).strip()

    # 1. Strip markdown noise & URLs
    s = _RE_CODE_BLOCK.sub(" code block omitted. ", s)
    s = _RE_MD_LINK.sub(r"\1", s)
    s = _RE_RAW_URL.sub("", s)
    s = _RE_MD_RULE.sub(". ", s)
    s = _RE_MD_HEADING.sub("", s)
    s = _RE_MD_BULLET.sub("", s)
    s = _RE_INLINE_CODE.sub(r"\1", s)
    s = _RE_BOLD_ITALIC.sub(r"\2", s)
    s = s.replace("**", "").replace("__", "").replace("`", "")

    # 2. Punctuation spacing before unit conversions (keep real dash pause marker when requested!)
    s = s.replace("→", ", ").replace("->", ", ").replace("=>", ", ")
    s = s.replace("·", ", ")
    if preserve_dash_marker:
        s = _RE_DASH_PAUSE.sub(", ", s)
    else:
        s = _RE_DASH_PAUSE.sub(", ", s)

    # 3. Currency ($19.99 -> nineteen dollars and ninety nine cents)
    def _rep_currency(m: re.Match[str]) -> str:
        raw = m.group(1).replace(",", "")
        if "." in raw:
            d_s, c_s = raw.split(".", 1)
            d_val = int(d_s) if d_s else 0
            c_s = (c_s + "00")[:2]
            c_val = int(c_s)
            d_word = f"{_int_to_words(d_val)} {_unit_plural(d_s, 'dollar', 'dollars')}"
            if c_val == 0:
                return d_word
            return f"{d_word} and {_int_to_words(c_val)} {_unit_plural(str(c_val), 'cent', 'cents')}"
        return f"{_int_to_words(int(raw))} {_unit_plural(raw, 'dollar', 'dollars')}"

    s = _RE_CURRENCY.sub(_rep_currency, s)

    # 4. Version strings (v1.12.0 -> version one point twelve point zero)
    def _rep_version(m: re.Match[str]) -> str:
        parts = [p for p in m.groups() if p is not None]
        spoken_parts = [_int_to_words(int(p)) for p in parts]
        return "version " + " point ".join(spoken_parts)

    s = _RE_VERSION.sub(_rep_version, s)

    # 5. Hardware & LLM units
    s = _RE_TOK_S.sub(lambda m: f"{_number_to_words(m.group(1))} tokens per second", s)
    s = _RE_GIB.sub(lambda m: f"{_number_to_words(m.group(1))} {_unit_plural(m.group(1), 'gigabyte', 'gigabytes')}", s)
    s = _RE_MIB.sub(lambda m: f"{_number_to_words(m.group(1))} {_unit_plural(m.group(1), 'megabyte', 'megabytes')}", s)
    s = _RE_KIB.sub(lambda m: f"{_number_to_words(m.group(1))} {_unit_plural(m.group(1), 'kilobyte', 'kilobytes')}", s)
    s = _RE_CTX_K.sub(lambda m: f"{_number_to_words(m.group(1))} K", s)
    s = _RE_TEMP_C.sub(lambda m: f"{_number_to_words(m.group(1))} degrees Celsius", s)
    s = _RE_TEMP_F.sub(lambda m: f"{_number_to_words(m.group(1))} degrees Fahrenheit", s)
    s = _RE_DEG.sub(lambda m: f"{_number_to_words(m.group(1))} degrees", s)
    s = _RE_WATTS.sub(lambda m: f"{_number_to_words(m.group(1))} {_unit_plural(m.group(1), 'watt', 'watts')}", s)
    s = _RE_KHZ.sub(lambda m: f"{_number_to_words(m.group(1))} kilohertz", s)
    s = _RE_MHZ.sub(lambda m: f"{_number_to_words(m.group(1))} megahertz", s)
    s = _RE_GHZ.sub(lambda m: f"{_number_to_words(m.group(1))} gigahertz", s)
    s = _RE_MS.sub(lambda m: f"{_number_to_words(m.group(1))} {_unit_plural(m.group(1), 'millisecond', 'milliseconds')}", s)
    s = _RE_PCT.sub(lambda m: f"{_number_to_words(m.group(1))} percent", s)
    s = _RE_MULTIPLIER.sub(lambda m: f"{_number_to_words(m.group(1))} times", s)

    # 6. Remaining standalone decimals ("6.7" -> "six point seven", "-3.14" -> "minus three point one four")
    s = _RE_DECIMAL.sub(lambda m: _number_to_words(m.group(1)), s)

    # 7. Acronym pronunciation fixes (verified via Kokoro IPA phonemizer!)
    s = _apply_pronunciation_fixes(s)

    # 8. Clean residual symbols & spacing
    s = s.replace(" / ", " or ").replace("/", " ")
    s = s.replace("&", " and ").replace("|", ", ")
    s = _RE_WS.sub(" ", s).strip()
    return s


def normalize_for_speech(text: str) -> str:
    """Normalize text for natural English TTS pronunciation (single string, ellipsis on dashes)."""
    return _normalize_core(text, preserve_dash_marker=False)


def normalize_for_speech_segments(text: str, dash_pause_ms: int = 0) -> list[tuple[str, int]]:
    """Return a single continuous normalized clause so Kokoro keeps natural neural pitch contour across dashes & commas."""
    clean = _normalize_core(text, preserve_dash_marker=False)
    return [(clean, 0)] if clean else []
