from __future__ import annotations

import contextlib
import json
import struct
import tracemalloc

import pytest
from hypothesis import given
from hypothesis import strategies as st

from codecity.engine.format import MAGIC, Writer
from codecity.engine.model import ChunkEvent, ProgressEvent
from codecity.worker import protocol
from codecity.worker.container import InvalidContainer, outline
from codecity.worker.protocol import Decoder, Failed, Finished, ProtocolError
from worker import samples

HEAD = "a" * 40
REPO = ("o", "r", HEAD)
SKELETON, CITY = samples.skeleton(*REPO), samples.city(*REPO)


def frame(kind: bytes, payload: bytes) -> bytes:
    return struct.pack("<cI", kind, len(payload)) + payload


def progress(**values: object) -> bytes:
    return frame(b"P", json.dumps({"stage": "parse", "fraction": 0.5, "message": "m"} | values).encode())


def district(index: int, content: int | None = None) -> bytes:
    data = samples.district(index if content is None else content)
    return frame(b"D", struct.pack("<I", index) + data)


def decode(data: bytes, step: int = 1 << 20) -> list[protocol.Message]:
    decoder = Decoder(owner="o", name="r", head=HEAD)
    return [m for i in range(0, len(data), step) for m in decoder.feed(data[i : i + step])]


@pytest.mark.parametrize("step", [1, 7, 1 << 20])
def test_a_whole_conversation_in_any_pieces(step: int) -> None:
    data = progress() + frame(b"S", SKELETON) + district(1) + district(0) + frame(b"R", CITY)
    assert decode(data, step) == [
        ProgressEvent("parse", 0.5, "m"),
        ChunkEvent("skeleton", None, SKELETON),
        ChunkEvent("district", 1, samples.district(1)),
        ChunkEvent("district", 0, samples.district(0)),
        Finished(CITY, files=2, commits=2, first_commit=100, last_commit=200),
    ]


def test_progress_never_goes_back_and_text_is_cleaned() -> None:
    events = decode(progress(fraction=0.6) + progress(fraction=0.2, message="a\x00\x1b[31m\ud800b"))
    assert events[1] == ProgressEvent("parse", 0.6, "a  [31m b")


S, R = frame(b"S", SKELETON), frame(b"R", CITY)


@pytest.mark.parametrize(
    "data",
    [
        b"hello, this is not a frame",
        frame(b"X", b""),
        struct.pack("<cI", b"R", 0xFFFFFFFF),  # refused by its header alone
        struct.pack("<cI", b"P", 5000),
        progress(stage="clone"),
        progress(stage=["parse"]),
        progress() + progress(stage="history"),  # every change of stage is written to the database
        progress(fraction=1.01),
        progress(fraction="1"),
        progress(message=None),
        progress(message="x" * 301),
        frame(b"P", b"\xff"),
        frame(b"P", b"[" * 4000),
        frame(b"P", b'{"stage": "parse", "fraction": NaN, "message": ""}'),
        district(0),  # before the skeleton
        S + S,
        S + district(2),
        S + district(0) + district(0),
        S + district(0, content=1),
        S + frame(b"D", b"\x00"),
        frame(b"S", CITY),  # a full city as a skeleton
        frame(b"R", SKELETON),
        frame(b"R", samples.city("someone", "r", HEAD)),
        frame(b"R", samples.city("o", "r", "b" * 40)),
        frame(b"R", b""),
        frame(b"R", CITY[:-200]),
        R + progress(),
        frame(b"F", b'{"code": "whatever", "message": "", "place": ""}'),
        frame(b"F", b'{"code": "internal", "message": "", "place": "a@b"}'),
    ],
)
def test_refuses(data: bytes) -> None:
    with pytest.raises(ProtocolError):
        decode(data)


@given(st.binary(max_size=300) | st.binary(max_size=300).map(lambda b: S + b))
def test_garbage_is_only_ever_a_protocol_error(data: bytes) -> None:
    try:
        messages = decode(data)
    except ProtocolError:
        return
    assert not any(isinstance(m, Finished | Failed) for m in messages)


@given(st.integers(0, len(CITY) - 1), st.integers(0, 255))
def test_a_flipped_byte_never_breaks_the_worker(position: int, value: int) -> None:
    data = bytearray(CITY)
    data[position] = value
    with contextlib.suppress(ProtocolError):
        decode(frame(b"R", bytes(data)))


def test_a_container_bomb_costs_nothing() -> None:
    """Overlapping strings: 4 MB that a naive reader would unpack to terabytes."""
    rows = 500_000
    offsets = struct.pack("<I", 0) + struct.pack("<II", 2_000_000, 0) * (rows // 2)
    writer = Writer()
    writer.meta({"counts": {"commits": 1}})
    writer._sections.append(("STRS", offsets + b"x" * 2_000_000, rows))
    data = writer.finish()
    tracemalloc.start()
    outline(data)
    _, peak = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    assert peak < 1_000_000


@pytest.mark.parametrize(
    "data",
    [
        b"",
        MAGIC,
        struct.pack("<4sHHII", MAGIC, 2, 0, 0, 0),
        struct.pack("<4sHHII", MAGIC, 1, 0, 0, 0xFFFFFFFF),
        struct.pack("<4sHHII", MAGIC, 1, 0, 0, 1) + struct.pack("<4sIII", b"SNAP", 0, 32, 0xFFFFFFFF),
        struct.pack("<4sHHII", MAGIC, 1, 0, 0, 1) + struct.pack("<4sIII", b"META", 32, 0xFFFFFFFF, 1),
    ],
)
def test_malformed_containers(data: bytes) -> None:
    with pytest.raises(InvalidContainer):
        outline(data)
