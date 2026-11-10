"""Run: python3 tests/test_filters.py"""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "desktop"))
from release_filters import apply_filter, parse_query, parse_repo, serialize_filter  # noqa: E402

data = json.loads((Path(__file__).parent / "filter-cases.json").read_text(encoding="utf-8"))
failures = 0
checks = 0


def check(ok, label, detail):
    global failures, checks
    checks += 1
    if not ok:
        failures += 1
        print(f"FAIL {label}\n     {detail}")


for case in data["cases"]:
    f, errors = parse_query(case["query"])
    if case["expect"] is not None:
        got = [a["name"] for _, a in apply_filter(data["releases"], f)]
        check(got == case["expect"], f"query {case['query']!r}", f"got {got}")
    check(len(errors) == case.get("errors", 0), f"errors for {case['query']!r}", f"got {errors}")

for q in data["roundtrip"]:
    out = serialize_filter(parse_query(q)[0])
    check(out == q, f"roundtrip {q!r}", f"got {out!r}")

for text, want in data["repos"].items():
    got = parse_repo(text)
    check(got == want, f"parse_repo {text!r}", f"got {got}")

# Inputs that used to crash the Python side.
for query in ["latest:³", "/x{99999999999}/", "/" + "(" * 1000 + "a" + ")" * 1000 + "/", "after:２０２５"]:
    try:
        f, errors = parse_query(query)
        apply_filter(data["releases"], f)
        check(len(errors) == 1, f"reports an error for {query[:30]!r}", f"got {errors}")
    except Exception as e:  # noqa: BLE001 - any exception is the failure being tested for
        check(False, f"does not crash on {query[:30]!r}", repr(e))
odd_names = [{**data["releases"][0], "assets": [{"name": n, "size": 1, "downloads": 0, "url": "u"} for n in ["v1²", "a10", "a9"]]}]
try:
    got = [a["name"] for _, a in apply_filter(odd_names, parse_query("sort:name")[0])]
    check(got[:2] == ["a9", "a10"], "sort:name orders numbers naturally", f"got {got}")
except Exception as e:  # noqa: BLE001
    check(False, "sort:name does not crash on superscript digits", repr(e))

print(f"{failures} of {checks} checks failed" if failures else f"All {checks} checks passed")
sys.exit(1 if failures else 0)
