"""What the analysis child may say to the worker. The child has handled hostile input, so
every message is checked as if an attacker had written it.

A frame is one byte of kind, a little-endian u32 length, and the payload.
"""

from __future__ import annotations

import json
import re
import struct
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any, BinaryIO, cast, get_args

from codecity.engine.model import AnalysisError, ChunkEvent, ProgressEvent, Stage
from codecity.worker.container import InvalidContainer, Outline, outline

PROGRESS, SKELETON, DISTRICT, RESULT, FAILURE = b"P", b"S", b"D", b"R", b"F"

_MIB = 1024 * 1024
_HEADER = struct.Struct("<cI")
_DISTRICT = struct.Struct("<I")
_MAX_PAYLOAD = {PROGRESS: 4096, SKELETON: 32 * _MIB, DISTRICT: 32 * _MIB, RESULT: 64 * _MIB, FAILURE: 4096}
_MAX_TOTAL = 192 * _MIB
_MAX_PROGRESS_FRAMES = 100_000
_MAX_MESSAGE = 300
_MAX_DISTRICTS = 65_536  # FILE.district is a u16

_STAGES = get_args(Stage)[1:]  # in their order, without "clone"
_ERROR_CODES = frozenset({"repo_too_large", "timeout", "empty_repo", "too_many_commits", "internal"})
_PLACE = re.compile(r"[A-Za-z0-9_.:\[\] ]{0,200}")


class ProtocolError(Exception):
    """The child broke the protocol. Says how, never what it sent."""


@dataclass(frozen=True, slots=True)
class Finished:
    artifact: bytes
    files: int
    commits: int
    first_commit: int
    last_commit: int


@dataclass(frozen=True, slots=True)
class Failed:
    error: AnalysisError
    place: str  # where an unexpected exception came from, for the log


Message = ProgressEvent | ChunkEvent | Finished | Failed


def write_frame(stream: BinaryIO, kind: bytes, payload: bytes) -> None:
    stream.write(_HEADER.pack(kind, len(payload)))
    stream.write(payload)
    stream.flush()


def progress_payload(event: ProgressEvent) -> bytes:
    message = event.message[:_MAX_MESSAGE]
    return json.dumps({"stage": event.stage, "fraction": event.fraction, "message": message}).encode()


def district_payload(event: ChunkEvent) -> bytes:
    return _DISTRICT.pack(event.district or 0) + event.data


def failure_payload(code: str, message: str, place: str = "") -> bytes:
    return json.dumps({"code": code, "message": message[:_MAX_MESSAGE], "place": place[:200]}).encode()


class Decoder:
    """Turns bytes into checked messages, and knows which message may come next."""

    def __init__(self, *, owner: str, name: str, head: str) -> None:
        self._repo = {"owner": owner, "name": name, "head": head}
        self._buffer = bytearray()
        self._total = 0
        self._progress_frames = 0
        self._last_fraction = 0.0
        self._stage = 0
        self._districts_left: set[int] | None = None  # None until the skeleton has come
        self._ended = False

    @property
    def truncated(self) -> bool:
        return bool(self._buffer) and not self._ended

    def feed(self, data: bytes) -> Iterator[Message]:
        self._total += len(data)
        if self._total > _MAX_TOTAL:
            raise ProtocolError("too much output")
        self._buffer += data
        while len(self._buffer) >= _HEADER.size:
            if self._ended:
                raise ProtocolError("output after the last message")
            kind, length = _HEADER.unpack_from(self._buffer)
            if kind not in _MAX_PAYLOAD:
                raise ProtocolError("unknown message kind")
            if length > _MAX_PAYLOAD[kind]:  # judged by the header, before waiting for the payload
                raise ProtocolError(f"message {kind.decode()} is too long")
            end = _HEADER.size + length
            if len(self._buffer) < end:
                return
            payload = bytes(memoryview(self._buffer)[_HEADER.size : end])
            del self._buffer[:end]
            yield self._decode(kind, payload)

    def _decode(self, kind: bytes, payload: bytes) -> Message:
        if kind == PROGRESS:
            return self._progress(payload)
        if kind == SKELETON:
            return self._skeleton(payload)
        if kind == DISTRICT:
            return self._district(payload)
        self._ended = True
        return self._result(payload) if kind == RESULT else self._failure(payload)

    def _progress(self, payload: bytes) -> ProgressEvent:
        self._progress_frames += 1
        if self._progress_frames > _MAX_PROGRESS_FRAMES:
            raise ProtocolError("too many progress messages")
        values = _json_object(payload)
        stage, fraction = values.get("stage"), values.get("fraction")
        if not isinstance(stage, str) or stage not in _STAGES:
            raise ProtocolError("unknown stage")
        if _STAGES.index(stage) < self._stage:
            raise ProtocolError("a stage came back")
        self._stage = _STAGES.index(stage)
        if not isinstance(fraction, int | float) or not 0 <= fraction <= 1:  # also refuses NaN
            raise ProtocolError("fraction out of range")
        self._last_fraction = max(self._last_fraction, float(fraction))
        return ProgressEvent(cast(Stage, stage), self._last_fraction, _text(values.get("message")))

    def _skeleton(self, payload: bytes) -> ChunkEvent:
        if self._districts_left is not None:
            raise ProtocolError("a second skeleton")
        city = _container(payload, partial=True)
        self._check_repo(city)
        districts = city.rows.get("DIST", 0)
        if districts > _MAX_DISTRICTS:
            raise ProtocolError("too many districts")
        self._districts_left = set(range(districts))
        return ChunkEvent("skeleton", None, payload)

    def _district(self, payload: bytes) -> ChunkEvent:
        if len(payload) < _DISTRICT.size:
            raise ProtocolError("district message is too short")
        (district,) = _DISTRICT.unpack_from(payload)
        if self._districts_left is None or district not in self._districts_left:
            raise ProtocolError("unexpected district")
        self._districts_left.remove(district)
        data = payload[_DISTRICT.size :]
        if _container(data, partial=True).meta.get("district") != district:
            raise ProtocolError("district does not match its content")
        return ChunkEvent("district", district, data)

    def _result(self, payload: bytes) -> Finished:
        city = _container(payload, partial=False)
        self._check_repo(city)
        times, files = city.snapshot_times, city.rows.get("FILE", 0)
        counts = city.meta.get("counts")
        commits = counts.get("commits") if isinstance(counts, dict) else None
        if not times or type(commits) is not int or not 0 < commits < 2**31 or files >= 2**31:
            raise ProtocolError("implausible counts")
        return Finished(payload, files, commits, times[0], times[-1])

    def _failure(self, payload: bytes) -> Failed:
        values = _json_object(payload)
        code, place = values.get("code"), values.get("place")
        if not isinstance(code, str) or code not in _ERROR_CODES:
            raise ProtocolError("unknown error code")
        if not isinstance(place, str) or not _PLACE.fullmatch(place):
            raise ProtocolError("malformed place")
        return Failed(AnalysisError(code, _text(values.get("message"))), place)

    def _check_repo(self, city: Outline) -> None:
        repo = city.meta.get("repo")
        if not isinstance(repo, dict) or any(repo.get(key) != value for key, value in self._repo.items()):
            raise ProtocolError("result is about another repository")


def _json_object(payload: bytes) -> dict[str, Any]:
    try:
        values = json.loads(payload)
    except (ValueError, RecursionError):
        raise ProtocolError("invalid JSON") from None
    if not isinstance(values, dict):
        raise ProtocolError("not a JSON object")
    return values


def _text(value: object) -> str:
    if not isinstance(value, str) or len(value) > _MAX_MESSAGE:
        raise ProtocolError("invalid message text")
    return "".join(c if c.isprintable() else " " for c in value)


def _container(data: bytes, *, partial: bool) -> Outline:
    try:
        city = outline(data)
    except InvalidContainer as exc:
        raise ProtocolError(f"invalid container: {exc}") from None
    if city.partial != partial:
        raise ProtocolError("wrong kind of container")
    return city
