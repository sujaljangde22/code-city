"""Tiny but valid CCTY containers."""

from __future__ import annotations

from codecity.engine.format import StringTable, Writer


def _meta(owner: str, name: str, head: str) -> dict[str, object]:
    return {"repo": {"owner": owner, "name": name, "head": head, "branch": "trunk"}, "counts": {"commits": 2}}


def _common(writer: Writer, owner: str, name: str, head: str) -> None:
    strings = StringTable()
    root, a, b = strings.add(""), strings.add("a.py"), strings.add("b.py")
    writer.meta(_meta(owner, name, head))
    writer.strings(strings)
    writer.plain("SNAP", 2, {"time": [100, 200], "mainlineIndex": [0, 1], "sha": [0] * 40})
    writer.plain("DIRS", 1, {"parent": [0xFFFFFFFF], "name": [root]})
    writer.plain("DIST", 2, {"dir": [0, 0], "firstFile": [0, 1], "fileCount": [1, 1]})
    file = {
        "name": [a, b],
        "dir": [0, 0],
        "maxBytes": [11, 11],
        "district": [0, 1],
        "lang": [1, 1],
        "flags": [1, 1],
    }
    writer.plain("FILE", 2, file)


def skeleton(owner: str, name: str, head: str) -> bytes:
    writer = Writer(partial=True)
    _common(writer, owner, name, head)
    return writer.finish()


def district(index: int) -> bytes:
    writer = Writer(partial=True)
    writer.meta({"district": index, "firstFile": index})
    writer.csr("TIME", [0, 1], {"snap": [index], "loc": [1], "complexity": [1], "functions": [0]})
    return writer.finish()


def city(owner: str, name: str, head: str) -> bytes:
    writer = Writer()
    _common(writer, owner, name, head)
    rows = {"snap": [0, 1], "loc": [1, 1], "complexity": [1, 1], "functions": [0, 0]}
    writer.csr("TIME", [0, 1, 2], rows)
    return writer.finish()
