"""Reader and writer for the CCTY container. The contract is docs/FORMAT.md."""

from __future__ import annotations

import itertools
import json
import re
import struct
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

import numpy as np
import numpy.typing as npt

MAGIC = b"CCTY"
MAJOR = 1
MINOR = 0
FLAG_PARTIAL = 1

_HEADER = struct.Struct("<4sHHII")
_ENTRY = struct.Struct("<4sIII")

Array = npt.NDArray[Any]

# Column layout per section. Length is a multiple of `rows`, or "nnz" for CSR values.
_U8, _U16, _U32, _F32 = (np.dtype(t) for t in ("<u1", "<u2", "<u4", "<f4"))
PLAIN: dict[str, list[tuple[str, np.dtype[Any], int]]] = {
    "SNAP": [("time", _U32, 1), ("mainlineIndex", _U32, 1), ("sha", _U8, 20)],
    "DIRS": [("parent", _U32, 1), ("name", _U32, 1)],
    "DIST": [("dir", _U32, 1), ("firstFile", _U32, 1), ("fileCount", _U32, 1)],
    "FILE": [
        ("name", _U32, 1), ("dir", _U32, 1), ("maxBytes", _U32, 1),
        ("district", _U16, 1), ("lang", _U8, 1), ("flags", _U8, 1),
    ],
    "IMPT": [("src", _U32, 1), ("dst", _U32, 1), ("from", _U8, 1), ("to", _U8, 1)],
    "COUP": [("a", _U32, 1), ("b", _U32, 1), ("together", _U16, 1), ("strength", _U16, 1), ("kind", _U8, 1)],
    "PRED": [("score", _F32, 1)],
}  # fmt: skip
CSR: dict[str, list[tuple[str, np.dtype[Any]]]] = {
    "TIME": [("snap", _U8), ("loc", _U32), ("complexity", _U16), ("functions", _U16)],
    "HEAT": [("snap", _U8), ("churn", _U32), ("commits", _U16), ("fixes", _U16)],
    "AUTH": [("author", _U32), ("commits", _U16)],
    "PATH": [("snap", _U8), ("path", _U32)],
}
CSR_TRAILING: dict[str, list[tuple[str, np.dtype[Any]]]] = {"AUTH": [("distinct", _U16)]}


# Control characters, line separators, marks that change the reading direction (names that read
# differently than they are), and the surrogates that stand for bytes that are not UTF-8.
_NOT_SHOWN = re.compile(r"[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069\ud800-\udfff]")
_MAX_TEXT = 4096  # PATH_MAX: whoever could check out the repository has nothing longer


class FormatError(ValueError):
    pass


def displayable(text: str) -> str:
    """Text from a repository, made safe to show to a person."""
    return _NOT_SHOWN.sub("\ufffd", text[:_MAX_TEXT])


def _pad4(data: bytes) -> bytes:
    return data + b"\0" * (-len(data) % 4)


def _column(values: npt.ArrayLike, dtype: np.dtype[Any], where: str) -> Array:
    """Convert to the wire type. u16 columns saturate; anything else out of range is a bug."""
    array = np.asarray(values)
    if array.size == 0:
        return np.zeros(0, dtype)
    if dtype.kind == "u":
        top = int(np.iinfo(dtype).max)
        if int(array.min()) < 0 or (int(array.max()) > top and dtype != _U16):
            raise FormatError(f"{where}: value out of range for {dtype}")
        array = np.minimum(array, top)
    return array.astype(dtype)


class StringTable:
    def __init__(self) -> None:
        self._index: dict[str, int] = {}

    def add(self, text: str) -> int:
        return self._index.setdefault(displayable(text), len(self._index))

    def encode(self) -> bytes:
        blobs = [s.encode() for s in self._index]
        offsets = np.zeros(len(blobs) + 1, _U32)
        np.cumsum([len(b) for b in blobs], out=offsets[1:]) if blobs else None
        return offsets.tobytes() + _pad4(b"".join(blobs))

    def __len__(self) -> int:
        return len(self._index)


class Writer:
    def __init__(self, *, partial: bool = False) -> None:
        self._flags = FLAG_PARTIAL if partial else 0
        self._sections: list[tuple[str, bytes, int]] = []

    def meta(self, value: Mapping[str, Any]) -> None:
        text = json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
        self._sections.append(("META", text.encode(), 1))

    def strings(self, table: StringTable) -> None:
        self._sections.append(("STRS", table.encode(), len(table)))

    def plain(self, tag: str, rows: int, columns: Mapping[str, npt.ArrayLike]) -> None:
        spec = PLAIN[tag]
        self._check_names(tag, columns, [name for name, _, _ in spec])
        parts = []
        for name, dtype, width in spec:
            column = _column(columns[name], dtype, f"{tag}.{name}").reshape(-1)
            if len(column) != rows * width:
                raise FormatError(f"{tag}.{name}: expected {rows * width} values, got {len(column)}")
            parts.append(_pad4(column.tobytes()))
        self._sections.append((tag, b"".join(parts), rows))

    def csr(self, tag: str, offsets: npt.ArrayLike, columns: Mapping[str, npt.ArrayLike]) -> None:
        spec, trailing = CSR[tag], CSR_TRAILING.get(tag, [])
        self._check_names(tag, columns, [name for name, _ in spec + trailing])
        starts = _column(offsets, _U32, f"{tag}.offsets")
        if len(starts) == 0 or starts[0] != 0 or np.any(np.diff(starts.astype(np.int64)) < 0):
            raise FormatError(f"{tag}.offsets: must start at 0 and never decrease")
        rows, nnz = len(starts) - 1, int(starts[-1])
        parts = [starts.tobytes()]
        for (name, dtype), length in [(c, nnz) for c in spec] + [(c, rows) for c in trailing]:
            column = _column(columns[name], dtype, f"{tag}.{name}")
            if len(column) != length:
                raise FormatError(f"{tag}.{name}: expected {length} values, got {len(column)}")
            parts.append(_pad4(column.tobytes()))
        self._sections.append((tag, b"".join(parts), rows))

    def finish(self) -> bytes:
        offset = _HEADER.size + _ENTRY.size * len(self._sections)
        table, body = [], []
        for tag, data, rows in self._sections:
            table.append(_ENTRY.pack(tag.encode("ascii"), offset, len(data), rows))
            body.append(_pad4(data))
            offset += len(body[-1])
        header = _HEADER.pack(MAGIC, MAJOR, MINOR, self._flags, len(self._sections))
        return header + b"".join(table) + b"".join(body)

    @staticmethod
    def _check_names(tag: str, columns: Mapping[str, Any], names: Iterable[str]) -> None:
        if set(columns) != set(names):
            raise FormatError(f"{tag}: columns {sorted(columns)} do not match {sorted(names)}")


@dataclass(slots=True)
class Container:
    major: int
    minor: int
    partial: bool
    meta: dict[str, Any]
    strings: list[str]
    sections: dict[str, dict[str, Array]]

    def __getitem__(self, tag: str) -> dict[str, Array]:
        return self.sections[tag]

    def __contains__(self, tag: str) -> bool:
        return tag in self.sections


def read(data: bytes) -> Container:
    """Decode and bounds-check a container. Raises FormatError on anything malformed."""
    try:
        magic, major, minor, flags, count = _HEADER.unpack_from(data, 0)
        entries = [_ENTRY.unpack_from(data, _HEADER.size + i * _ENTRY.size) for i in range(count)]
    except struct.error as exc:
        raise FormatError("truncated header") from exc
    if magic != MAGIC:
        raise FormatError("not a CCTY container")
    if major != MAJOR:
        raise FormatError(f"unsupported major version {major}")
    meta: dict[str, Any] = {}
    strings: list[str] = []
    sections: dict[str, dict[str, Array]] = {}
    for raw_tag, offset, length, rows in entries:
        tag = raw_tag.decode("ascii", "replace")
        if offset % 4 or offset + length > len(data):
            raise FormatError(f"{tag}: section out of bounds")
        view = memoryview(data)[offset : offset + length]
        if tag == "META":
            meta = json.loads(bytes(view))
        elif tag == "STRS":
            starts = _offsets(view, rows, tag)
            blob = bytes(view[4 * (rows + 1) :])
            if int(starts[-1]) > len(blob):
                raise FormatError(f"{tag}: column out of bounds")
            strings = [blob[a:b].decode("utf-8") for a, b in itertools.pairwise(starts)]
        elif tag in PLAIN:
            sections[tag] = _columns(view, 0, [(n, d, rows * w) for n, d, w in PLAIN[tag]], tag)
        elif tag in CSR:
            starts = _offsets(view, rows, tag)
            nnz = int(starts[-1])
            spec = [(n, d, nnz) for n, d in CSR[tag]] + [(n, d, rows) for n, d in CSR_TRAILING.get(tag, [])]
            sections[tag] = {"offsets": starts, **_columns(view, 4 * (rows + 1), spec, tag)}
    return Container(major, minor, bool(flags & FLAG_PARTIAL), meta, strings, sections)


def _take(view: memoryview, at: int, dtype: np.dtype[Any], length: int, tag: str) -> Array:
    if at + length * dtype.itemsize > len(view):
        raise FormatError(f"{tag}: column out of bounds")
    return np.frombuffer(view, dtype, length, at)


def _offsets(view: memoryview, rows: int, tag: str) -> Array:
    """Offsets that go backwards would let a small file claim the same bytes again and again."""
    starts = _take(view, 0, _U32, rows + 1, tag)
    if starts[0] != 0 or np.any(starts[1:] < starts[:-1]):
        raise FormatError(f"{tag}: offsets must start at 0 and never decrease")
    return starts


def _columns(
    view: memoryview, at: int, spec: Sequence[tuple[str, np.dtype[Any], int]], tag: str
) -> dict[str, Array]:
    out = {}
    for name, dtype, length in spec:
        out[name] = _take(view, at, dtype, length, tag)
        size = length * dtype.itemsize
        at += size + (-size % 4)
    return out
