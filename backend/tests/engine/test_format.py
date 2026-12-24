import struct

import numpy as np
import pytest
from hypothesis import given
from hypothesis import strategies as st

from codecity.engine.format import MAGIC, FormatError, StringTable, Writer, read


def sample() -> bytes:
    table = StringTable()
    names = [table.add(s) for s in ("", "src", "naïve.py", "日本.ts")]
    w = Writer()
    w.meta({"repo": {"owner": "a", "name": "b"}})
    w.strings(table)
    w.plain("DIRS", 2, {"parent": [0xFFFFFFFF, 0], "name": names[:2]})
    w.csr(
        "TIME",
        [0, 1, 3],
        {"snap": [0, 1, 2], "loc": [10, 5, 0xFFFFFFFF], "complexity": [1, 70000, 0], "functions": [1, 1, 0]},
    )
    w.csr("AUTH", [0, 1, 1], {"author": [3], "commits": [9], "distinct": [1, 0]})
    return w.finish()


def test_round_trip() -> None:
    c = read(sample())
    assert not c.partial
    assert c.strings == ["", "src", "naïve.py", "日本.ts"]
    assert c["TIME"]["loc"].tolist() == [10, 5, 0xFFFFFFFF]
    assert c["TIME"]["complexity"].tolist() == [1, 65535, 0]  # saturates
    assert c["AUTH"]["distinct"].tolist() == [1, 0]


def test_text_from_a_repository_cannot_disturb_the_page_that_shows_it() -> None:
    """A right-to-left override makes `exe.gpj` out of `jpg.exe`; control characters end up in logs."""
    table = StringTable()
    hostile = ["\u202egpj.exe", "a\nb", "\x1b[31mred", "\u2066x\u2069", "caf\udce9.py", "n" * 1_000_000]
    for text in hostile:
        table.add(text)
    writer = Writer()
    writer.strings(table)
    strings = read(writer.finish()).strings
    assert strings[:5] == ["\ufffdgpj.exe", "a\ufffdb", "\ufffd[31mred", "\ufffdx\ufffd", "caf\ufffd.py"]
    assert strings[5] == "n" * 4096  # the longest path a file system can hold
    joined = "\u0646\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645"  # Persian needs its joiners
    assert table.add(joined) == len(strings)
    writer = Writer()
    writer.strings(table)
    assert read(writer.finish()).strings[-1] == joined


def test_sections_are_aligned() -> None:
    data = sample()
    count = struct.unpack_from("<I", data, 12)[0]
    offsets = [struct.unpack_from("<I", data, 16 + 16 * i + 4)[0] for i in range(count)]
    assert all(o % 4 == 0 for o in offsets)


def test_rejects_bad_input() -> None:
    data = sample()
    with pytest.raises(FormatError, match="not a CCTY"):
        read(b"NOPE" + data[4:])
    with pytest.raises(FormatError, match="major"):
        read(MAGIC + b"\x02\x00" + data[6:])
    with pytest.raises(FormatError):
        read(data[: len(data) // 2])
    with pytest.raises(FormatError, match="range"):
        Writer().plain("DIRS", 1, {"parent": [-1], "name": [0]})
    with pytest.raises(FormatError, match="never decrease"):
        Writer().csr("PATH", [0, 2, 1], {"snap": [0], "path": [0]})


@pytest.mark.parametrize("tag", [b"STRS", b"TIME"])
@pytest.mark.parametrize("offsets", [(0, 8, 0, 8), (4, 4, 4, 4), (0, 0, 0, 0xFFFFFFF0)])
def test_rejects_offsets_that_reuse_or_overrun_data(tag: bytes, offsets: tuple[int, ...]) -> None:
    body = struct.pack("<4I", *offsets) + b"abcdefgh"
    data = struct.pack("<4sHHII", MAGIC, 1, 0, 0, 1) + struct.pack("<4sIII", tag, 32, len(body), 3) + body
    with pytest.raises(FormatError):
        read(data)


@given(st.lists(st.lists(st.integers(0, 119), max_size=5), max_size=20))
def test_csr_property(rows: list[list[int]]) -> None:
    offsets = np.cumsum([0] + [len(r) for r in rows])
    flat = [v for r in rows for v in r]
    w = Writer()
    w.csr("PATH", offsets, {"snap": flat, "path": flat})
    got = read(w.finish())["PATH"]
    assert [
        got["snap"][a:b].tolist() for a, b in zip(got["offsets"], got["offsets"][1:], strict=False)
    ] == rows
