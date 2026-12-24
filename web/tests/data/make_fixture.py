"""Write the cross-language fixtures read by decode.test.ts.

Run from the project root:  backend/.venv/bin/python web/tests/data/make_fixture.py
The city is hand-made (synthetic); its values are chosen to reach the edges of the format.
"""

from pathlib import Path

from codecity.engine.format import StringTable, Writer
from codecity.engine.model import NONE

HERE = Path(__file__).parent
FILES = 5
SNAPSHOTS = 3


def skeleton(writer: Writer, meta: dict[str, object]) -> StringTable:
    strings = StringTable()
    root, src, docs = (strings.add(s) for s in ("", "src", "docs"))
    names = [strings.add(s) for s in ("guide.md", "app.py", "naïve_ünïcode.py", "util.ts", "日本語.js")]
    for extra in ("Ada", "Grace", "src/old_app.py", "src/app.py"):
        strings.add(extra)
    writer.meta(meta)
    writer.strings(strings)
    writer.plain("SNAP", SNAPSHOTS, {
        "time": [1_500_000_000, 1_600_000_000, 1_700_000_000],
        "mainlineIndex": [0, 7, 19],
        "sha": list(range(20 * SNAPSHOTS)),
    })  # fmt: skip
    writer.plain("DIRS", 3, {"parent": [NONE, 0, 0], "name": [root, src, docs]})
    writer.plain("DIST", 2, {"dir": [2, 1], "firstFile": [0, 1], "fileCount": [1, 4]})
    writer.plain("FILE", FILES, {
        "name": names, "dir": [2, 1, 1, 1, 1], "maxBytes": [900, 4_000_000_000, 0, 5120, 77],
        "district": [0, 1, 1, 1, 1], "lang": [15, 1, 1, 3, 2], "flags": [1, 5, 4, 7, 13],
    })  # fmt: skip
    return strings


def full() -> bytes:
    writer = Writer()
    strings = skeleton(writer, {
        "engine": "fixture",
        "repo": {"owner": "synthetic", "name": "fixture", "head": "0" * 40, "branch": "main"},
        "generatedAt": 1_700_000_001,
        "counts": {"commits": 20, "mainline": 20, "files": FILES, "authors": 2,
                   "excludedBinary": 0, "excludedGenerated": 0, "excludedByLimit": 0},
        "params": {"maxSnapshots": SNAPSHOTS}, "timingsMs": {}, "warnings": ["ünïcode warning"],
        "prediction": {"model": "fixture", "horizonDays": 180, "cutoff": 1_700_000_000,
                       "inTrainingSet": False},
    })  # fmt: skip
    writer.csr("TIME", [0, 1, 4, 6, 7, 8], {
        "snap": [0, 0, 1, 2, 0, 1, 2, 1], "loc": [40, 100, 250, 90, 10, NONE, 300, 0],
        "complexity": [0, 5, 70_000, 9, 1, 0, 22, 1], "functions": [0, 3, 8, 4, 0, 0, 11, 0],
    })  # fmt: skip
    writer.csr("HEAT", [0, 0, 2, 2, 3, 3], {
        "snap": [1, 2, 2], "churn": [150, 4_000_000_000, 300], "commits": [4, 2, 1], "fixes": [1, 2, 0],
    })  # fmt: skip
    ada, grace = strings.add("Ada"), strings.add("Grace")
    writer.csr("AUTH", [0, 1, 3, 4, 5, 6], {
        "author": [ada, ada, grace, grace, ada, ada], "commits": [1, 5, 1, 1, 1, 1],
        "distinct": [1, 9, 1, 1, 1],
    })  # fmt: skip
    writer.plain("IMPT", 2, {"src": [1, 3], "dst": [2, 4], "from": [0, 2], "to": [0, 2]})
    writer.plain("COUP", 1, {"a": [1], "b": [3], "together": [6], "strength": [32768], "kind": [1]})
    old, new = strings.add("src/old_app.py"), strings.add("src/app.py")
    writer.csr("PATH", [0, 0, 2, 2, 2, 2], {"snap": [0, 1], "path": [old, new]})
    writer.plain("PRED", FILES, {"score": [float("nan"), 0.75, float("nan"), 0.125, 0.0]})
    return writer.finish()


def partial_skeleton() -> bytes:
    writer = Writer(partial=True)
    skeleton(writer, {"repo": {"owner": "synthetic", "name": "fixture", "head": "0" * 40, "branch": "main"}})
    return writer.finish()


def district() -> bytes:
    writer = Writer(partial=True)
    writer.meta({"district": 1, "firstFile": 1})
    writer.csr("TIME", [0, 3, 5, 6, 7], {
        "snap": [0, 1, 2, 0, 1, 2, 1], "loc": [100, 250, 90, 10, NONE, 300, 0],
        "complexity": [5, 70, 9, 1, 0, 22, 1], "functions": [3, 8, 4, 0, 0, 11, 0],
    })  # fmt: skip
    return writer.finish()


if __name__ == "__main__":
    for name, data in {"full": full(), "skeleton": partial_skeleton(), "district": district()}.items():
        (HERE / f"{name}.ccty").write_bytes(data)
        print(f"{name}.ccty  {len(data)} bytes")
