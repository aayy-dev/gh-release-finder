"""Filter query language for release assets.

Python port of extension/filters.js; both are checked against
tests/filter-cases.json so they stay in sync. See filters.js for the syntax.
To match JavaScript exactly, whitespace and digits are spelled out instead of
using Python's Unicode-aware \\s, \\d and str.isspace(). Regexes typed by the
user run on Python's `re` engine here and JavaScript's in the extension.
"""

import math
import re
import string
import warnings
from dataclasses import dataclass, field
from datetime import datetime, timezone

SORTS = ["newest", "oldest", "largest", "smallest", "downloads", "name"]

MODE_ALIASES = {
    "include": "include", "yes": "include", "true": "include", "all": "include",
    "exclude": "exclude", "no": "exclude", "false": "exclude", "none": "exclude",
    "only": "only",
}
UNITS = {"b": 1, "kb": 1024, "mb": 1024**2, "gb": 1024**3}
KEYS = ["ext", "tag", "size", "after", "before", "prerelease", "pre", "draft", "latest", "sort"]
NEGATABLE_KEYS = {"ext", "tag"}
REGEX_FLAGS = {"i": re.I, "m": re.M, "s": re.S, "u": 0}  # str patterns are always Unicode
MAX_LATEST = 10000

# JavaScript's \s.
WS = "[\t\n\x0b\x0c\r    -     　﻿]"
_WS_RE = re.compile(WS)
_STRIP_RE = re.compile(f"^{WS}+|{WS}+$")


def _is_ws(char):
    return bool(_WS_RE.fullmatch(char))


def _strip(text):
    return _STRIP_RE.sub("", text)


@dataclass
class Filter:
    include: list = field(default_factory=list)  # groups of alternatives
    exclude: list = field(default_factory=list)
    exts: list = field(default_factory=list)
    exclude_exts: list = field(default_factory=list)
    regex: str = ""  # "/source/flags"
    tags: list = field(default_factory=list)
    exclude_tags: list = field(default_factory=list)
    min_size: str = ""
    max_size: str = ""
    after: str = ""
    before: str = ""
    prerelease: str = "include"
    draft: str = "include"
    latest: int | None = None
    sort: str = "newest"


def tokenize(query):
    """Splits on whitespace outside double quotes; "/.../flags" may contain spaces."""
    tokens, i, n = [], 0, len(query)
    while i < n:
        while i < n and _is_ws(query[i]):
            i += 1
        if i >= n:
            break
        if query[i] == "/":
            j = i + 1
            while j < n and query[j] != "/":
                j += 2 if query[j] == "\\" else 1
            if j < n:
                j += 1
                while j < n and query[j] in string.ascii_letters:
                    j += 1
                tokens.append(query[i:j])
                i = j
                continue
        token, in_quotes = "", False
        while i < n and (in_quotes or not _is_ws(query[i])):
            if query[i] == '"':
                in_quotes = not in_quotes
            token += query[i]
            i += 1
        tokens.append(token)
    return tokens


def _unquote(s):
    return s.replace('"', "")


def _split_list(s):
    return [v for v in (_strip(part) for part in _unquote(s).split(",")) if v]


def _normalize_ext(e):
    return re.sub(r"^\.+", "", e.lower())


def _is_size_unit(token):
    return bool(re.fullmatch(r"(b|kb|mb|gb)", token, re.I))


def _edit_distance_at_most_one(a, b):
    if abs(len(a) - len(b)) > 1:
        return False
    i = 0
    while i < len(a) and i < len(b) and a[i] == b[i]:
        i += 1
    return a[i + 1:] == b[i + 1:] or a[i + 1:] == b[i:] or a[i:] == b[i + 1:]


def parse_size(text):
    m = re.fullmatch(f"([0-9]+(?:\\.[0-9]+)?){WS}*(b|kb|mb|gb)?", _strip(str(text)).lower())
    return math.floor(float(m[1]) * UNITS[m[2] or "mb"] + 0.5) if m else None


def parse_date(text):
    """Returns epoch milliseconds (UTC) for YYYY, YYYY-MM or YYYY-MM-DD, or None."""
    m = re.fullmatch(r"([0-9]{4})(?:-([0-9]{1,2}))?(?:-([0-9]{1,2}))?", _strip(str(text)))
    if not m or int(m[1]) < 1000:
        return None
    try:
        d = datetime(int(m[1]), int(m[2] or 1), int(m[3] or 1), tzinfo=timezone.utc)
    except ValueError:  # impossible dates such as 2025-02-30
        return None
    return int(d.timestamp()) * 1000


def _regex_error(literal):
    flags = re.search(r"/([A-Za-z]*)$", literal)[1]
    if any(c not in REGEX_FLAGS or flags.index(c) != i for i, c in enumerate(flags)):
        return f'Unsupported regex flags "{flags}"; use any of i, m, s, u.'
    try:
        _to_regex(literal)
    except (re.error, OverflowError, RecursionError, ValueError) as e:
        return f"Invalid regex: {e}"
    return None


def _to_regex(literal):
    m = re.fullmatch(r"/(.+)/([A-Za-z]*)", literal, re.S)
    flags = 0
    for c in m[2]:
        flags |= REGEX_FLAGS[c]
    with warnings.catch_warnings():  # e.g. FutureWarning for "[[" in a user's pattern
        warnings.simplefilter("ignore")
        return re.compile(m[1], flags)


def parse_query(query):
    f, errors = Filter(), []
    tokens = tokenize(query)

    t = 0
    while t < len(tokens):
        raw = tokens[t]
        t += 1
        if re.fullmatch(r"/(.+)/([A-Za-z]*)", raw, re.S):
            if f.regex:
                errors.append("Only one regex is supported; using the last one.")
            f.regex = raw
            if err := _regex_error(raw):
                errors.append(err)
            continue

        negated = len(raw) > 1 and raw[0] == "-"
        body = raw[1:] if negated else raw
        key_match = re.fullmatch(r"([A-Za-z]+):(.*)", body, re.S)
        key = key_match[1].lower() if key_match else None
        value = _strip(_unquote(key_match[2])) if key_match else ""

        if key in KEYS and negated and key not in NEGATABLE_KEYS:
            errors.append(f'"-{key}:" isn\'t supported; remove the "-".')
            continue

        if key == "ext":
            (f.exclude_exts if negated else f.exts).extend(_normalize_ext(e) for e in _split_list(value))
        elif key == "tag":
            (f.exclude_tags if negated else f.tags).extend(_split_list(value))
        elif key == "size":
            # Allow a space before the unit: "size:>50 MB".
            if re.search(r"[0-9]$", value) and t < len(tokens) and _is_size_unit(tokens[t]):
                value += tokens[t]
                t += 1
            v = re.sub(WS, "", value)
            bounds = None
            if m := re.fullmatch(r"(.*)\.\.(.*)", v, re.S):
                bounds = [m[1] or None, m[2] or None]
            elif re.match(r">=?", v):
                bounds = [re.sub(r"^>=?", "", v), None]
            elif re.match(r"<=?", v):
                bounds = [None, re.sub(r"^<=?", "", v)]
            if not bounds or bounds == [None, None] or "" in bounds:
                errors.append(f'size: needs >, < or a range like 10MB..200MB (got "{v}").')
                continue
            if bounds[0] is not None:
                f.min_size = bounds[0]
            if bounds[1] is not None:
                f.max_size = bounds[1]
            for s in bounds:
                if s is not None and parse_size(s) is None:
                    errors.append(f'Unrecognised size "{s}". Use e.g. 500KB, 50MB, 1.5GB.')
        elif key in ("after", "before"):
            if parse_date(value) is None:
                errors.append(f'{key}: expects a date like 2025-01-31 (got "{value}").')
            setattr(f, key, value)
        elif key in ("prerelease", "pre", "draft"):
            mode = MODE_ALIASES.get(value.lower())
            if not mode:
                errors.append(f"{key}: expects include, exclude or only.")
            else:
                setattr(f, "draft" if key == "draft" else "prerelease", mode)
        elif key == "latest":
            n = int(value) if re.fullmatch(r"[0-9]+", value) else 0
            if not 1 <= n <= MAX_LATEST:
                errors.append(f"latest: expects a whole number from 1 to {MAX_LATEST}, e.g. latest:3.")
            else:
                f.latest = n
        elif key == "sort":
            s = value.lower()
            if s not in SORTS:
                errors.append(f"sort: expects one of {', '.join(SORTS)}.")
            else:
                f.sort = s
        else:
            # Anything else, including unknown keys like "c:foo", is plain text.
            if key and len(key) >= 3:
                suggestion = next((k for k in KEYS if _edit_distance_at_most_one(key, k)), None)
                if suggestion:
                    errors.append(f'Unknown filter "{key}:"; did you mean "{suggestion}:"? Treating it as text.')
            alternatives = [v.lower() for v in _split_list(body)]
            if not alternatives:
                continue
            if negated:
                f.exclude.extend(alternatives)
            else:
                f.include.append(alternatives)

    return f, errors


def _quote_if_needed(value):
    if re.search(f'{WS}|[:"]|^[-/]', value):
        return '"' + value.replace('"', "") + '"'
    return value


def _join_list(values):
    return ",".join(_quote_if_needed(v) for v in values)


def serialize_filter(f):
    parts = []
    if f.include:
        parts.append(" ".join(_join_list(g) for g in f.include))
    if f.exclude:
        parts.append("-" + _join_list(f.exclude))
    if f.regex:
        parts.append(f.regex)
    if f.exts:
        parts.append("ext:" + _join_list(f.exts))
    if f.exclude_exts:
        parts.append("-ext:" + _join_list(f.exclude_exts))
    if f.tags:
        parts.append("tag:" + _join_list(f.tags))
    if f.exclude_tags:
        parts.append("-tag:" + _join_list(f.exclude_tags))
    if f.min_size and f.max_size:
        parts.append("size:" + _quote_if_needed(f"{f.min_size}..{f.max_size}"))
    elif f.min_size:
        parts.append("size:" + _quote_if_needed(f">{f.min_size}"))
    elif f.max_size:
        parts.append("size:" + _quote_if_needed(f"<{f.max_size}"))
    if f.after:
        parts.append("after:" + _quote_if_needed(f.after))
    if f.before:
        parts.append("before:" + _quote_if_needed(f.before))
    if f.prerelease != "include":
        parts.append(f"prerelease:{f.prerelease}")
    if f.draft != "include":
        parts.append(f"draft:{f.draft}")
    if f.latest:
        parts.append(f"latest:{f.latest}")
    if f.sort != "newest":
        parts.append(f"sort:{f.sort}")
    return " ".join(parts)


def _iso_ms(iso):
    if not iso:
        return None
    return datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp() * 1000


def _release_time(release):
    """GitHub data always has a date (drafts fall back to created_at); anything
    undated sorts as the newest."""
    t = _iso_ms(release["published"])
    return math.inf if t is None else t


def _tag_matcher(pattern):
    """Tags are compared lowercased, so case-insensitivity doesn't depend on the
    regex engine's case-folding rules."""
    needle = pattern.lower()
    if re.search(r"[*?]", needle):
        rx = re.compile(re.escape(needle).replace(r"\*", ".*").replace(r"\?", "."), re.S)
        return lambda tag: bool(rx.fullmatch(tag.lower()))
    return lambda tag: needle in tag.lower()


def _mode_allows(mode, flag):
    return mode == "include" or (flag if mode == "only" else not flag)


def compile_filter(f):
    """Returns (release_ok, asset_ok) predicates. Invalid parts are ignored."""
    regex = _to_regex(f.regex) if f.regex and not _regex_error(f.regex) else None
    tags = [_tag_matcher(t) for t in f.tags]
    exclude_tags = [_tag_matcher(t) for t in f.exclude_tags]
    min_size = parse_size(f.min_size) if f.min_size else None
    max_size = parse_size(f.max_size) if f.max_size else None
    after = parse_date(f.after) if f.after else None
    before = parse_date(f.before) if f.before else None

    def release_ok(r):
        if not _mode_allows(f.prerelease, r["prerelease"]) or not _mode_allows(f.draft, r["draft"]):
            return False
        if tags and not any(m(r["tag"]) for m in tags):
            return False
        if any(m(r["tag"]) for m in exclude_tags):
            return False
        # Undated releases never satisfy a date bound.
        published = _iso_ms(r["published"])
        if after is not None and (published is None or published < after):
            return False
        if before is not None and (published is None or published >= before):
            return False
        return True

    def asset_ok(a):
        name = a["name"].lower()
        if not all(any(term in name for term in group) for group in f.include):
            return False
        if any(term in name for term in f.exclude):
            return False
        if f.exts and not any(name.endswith("." + e) for e in f.exts):
            return False
        if any(name.endswith("." + e) for e in f.exclude_exts):
            return False
        if regex and not regex.search(a["name"]):
            return False
        if min_size is not None and a["size"] < min_size:
            return False
        if max_size is not None and a["size"] > max_size:
            return False
        return True

    return release_ok, asset_ok


def _natural_key(name):
    """Case-insensitive, with digit runs compared as numbers. Ordering of
    punctuation and accented letters may differ slightly from the extension,
    which uses the browser's locale-aware collator."""
    parts = re.split(r"([0-9]+)", name.casefold())
    return [int(p) if i % 2 else p for i, p in enumerate(parts)]


SORT_KEYS = {
    "newest": lambda m: -_release_time(m[0]),
    "oldest": lambda m: _release_time(m[0]),
    "largest": lambda m: -m[1]["size"],
    "smallest": lambda m: m[1]["size"],
    "downloads": lambda m: -m[1]["downloads"],
    "name": lambda m: _natural_key(m[1]["name"]),
}


def apply_filter(releases, f):
    """Returns matching (release, asset) pairs, honouring latest: and sort:."""
    release_ok, asset_ok = compile_filter(f)
    newest_first = sorted(releases, key=_release_time, reverse=True)

    matches, release_count = [], 0
    for release in newest_first:
        if f.latest and release_count >= f.latest:
            break
        if not release_ok(release):
            continue
        hits = [a for a in release["assets"] if asset_ok(a)]
        if not hits:
            continue
        release_count += 1
        matches.extend((release, a) for a in hits)

    # sorted() is stable, so ties keep newest-first order.
    return sorted(matches, key=SORT_KEYS.get(f.sort, SORT_KEYS["newest"]))


def parse_repo(text):
    """Accepts owner/repo, github.com URLs (any sub-path) and git remotes."""
    s = _strip(text)
    s = re.sub(r"^(ssh://)?git@github\.com[:/]", "", s, flags=re.I)
    s = re.sub(r"^(https?://)?(www\.)?github\.com/", "", s, flags=re.I)
    m = re.fullmatch(r"([A-Za-z0-9][A-Za-z0-9-]{0,38})/([A-Za-z0-9._-]+?)(?:\.git)?(?:[/?#].*)?", s, re.S)
    if not m or m[2] in (".", ".."):
        return None
    return f"{m[1]}/{m[2]}"
