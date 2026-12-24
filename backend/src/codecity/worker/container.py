"""Looks into a CCTY container that a hostile child may have made.

`engine.format.read` decodes everything, and a small crafted file can make that take gigabytes
(overlapping strings, a huge META). The worker needs a few numbers, so it reads only those, in
bounded memory. Browsers check the rest when they decode.
"""

from __future__ import annotations

import json
import struct
from dataclasses import dataclass
from typing import Any

from codecity.engine.format import FLAG_PARTIAL, MAGIC, MAJOR

_HEADER = struct.Struct("<4sHHII")
_ENTRY = struct.Struct("<4sIII")
_MAX_SECTIONS = 32
_MAX_META = 1024 * 1024
_MAX_SNAPSHOTS = 120


class InvalidContainer(ValueError):
    pass


@dataclass(frozen=True, slots=True)
class Outline:
    partial: bool
    meta: dict[str, Any]
    rows: dict[str, int]
    snapshot_times: tuple[int, ...]


def outline(data: bytes) -> Outline:
    try:
        magic, major, _, flags, count = _HEADER.unpack_from(data)
        if magic != MAGIC or major != MAJOR or count > _MAX_SECTIONS:
            raise InvalidContainer("header")
        entries = [_ENTRY.unpack_from(data, _HEADER.size + i * _ENTRY.size) for i in range(count)]
    except struct.error:
        raise InvalidContainer("truncated") from None
    places: dict[str, tuple[int, int, int]] = {}
    for raw_tag, offset, length, rows in entries:
        tag = raw_tag.decode("ascii", "replace")
        if offset % 4 or offset + length > len(data) or tag in places:
            raise InvalidContainer("section table")
        places[tag] = offset, length, rows
    return Outline(
        partial=bool(flags & FLAG_PARTIAL),
        meta=_meta(data, *places.get("META", (0, 0, 0))),
        rows={tag: rows for tag, (_, _, rows) in places.items()},
        snapshot_times=_times(data, *places.get("SNAP", (0, 0, 0))),
    )


def _meta(data: bytes, offset: int, length: int, _: int) -> dict[str, Any]:
    if length > _MAX_META:
        raise InvalidContainer("META is too large")
    try:
        meta = json.loads(data[offset : offset + length])
    except (ValueError, RecursionError):
        raise InvalidContainer("META is not JSON") from None
    if not isinstance(meta, dict):
        raise InvalidContainer("META is not an object")
    return meta


def _times(data: bytes, offset: int, length: int, rows: int) -> tuple[int, ...]:
    if rows > _MAX_SNAPSHOTS or rows * 4 > length:
        raise InvalidContainer("SNAP")
    return struct.unpack_from(f"<{rows}I", data, offset)
