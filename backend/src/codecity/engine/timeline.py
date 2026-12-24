"""Which version of which file existed at each snapshot."""

from __future__ import annotations

from bisect import bisect_left
from collections.abc import Iterator, Sequence
from dataclasses import dataclass, field

from codecity.engine.model import History


@dataclass(slots=True)
class Timeline:
    """One file, as step functions over snapshot indices. Values hold until the next entry."""

    file_id: int
    blobs: list[tuple[int, str | None]] = field(default_factory=list)  # None = absent from here on
    paths: list[tuple[int, str]] = field(default_factory=list)

    @property
    def alive(self) -> bool:
        return self.blobs[-1][1] is not None

    def versions(self) -> Iterator[tuple[int, str, str | None]]:
        """(first snapshot, path, blob) of each stretch with one path and one content, in order."""
        blob_at, path_at = dict(self.blobs), dict(self.paths)
        blob: str | None = None
        path = ""
        for start in sorted(blob_at.keys() | path_at.keys()):
            blob, path = blob_at.get(start, blob), path_at.get(start, path)
            yield start, path, blob

    def spans(self, snapshots: int) -> Iterator[tuple[str, str, int]]:
        """(path, blob, mask) of each stretch in which the file exists; bit s of mask = snapshot s."""
        versions = list(self.versions())
        ends = [start for start, _, _ in versions[1:]] + [snapshots]
        for (start, path, blob), end in zip(versions, ends, strict=True):
            if blob is not None:
                yield path, blob, (1 << end) - (1 << start)


def choose_snapshots(commits: int, limit: int) -> list[int]:
    """Mainline indices, evenly spaced, always with the first and the last."""
    if commits <= limit:
        return list(range(commits))
    if limit < 2:
        return [commits - 1]
    return [i * (commits - 1) // (limit - 1) for i in range(limit)]


def build_timelines(history: History, snapshots: Sequence[int]) -> dict[int, Timeline]:
    """Timelines of all files visible in at least one snapshot, by file id."""
    timelines: dict[int, Timeline] = {}
    position = 0
    for at, mainline_index in enumerate(snapshots):
        latest: dict[int, tuple[str | None, str]] = {}
        for commit in history.mainline[position : mainline_index + 1]:
            for change in commit.changes:
                latest[change.file_id] = (change.blob, change.path)
        position = mainline_index + 1
        for file_id, (blob, path) in latest.items():
            timeline = timelines.get(file_id)
            if timeline is None:
                if blob is None:  # came and went between two snapshots
                    continue
                timeline = timelines[file_id] = Timeline(file_id)
            if not timeline.blobs or timeline.blobs[-1][1] != blob:
                timeline.blobs.append((at, blob))
            if blob is not None and (not timeline.paths or timeline.paths[-1][1] != path):
                timeline.paths.append((at, path))
    return timelines


def snapshot_of(snapshots: Sequence[int], mainline_index: int) -> int:
    """The first snapshot that contains a mainline commit."""
    return bisect_left(snapshots, mainline_index)


def binary_files(history: History) -> set[int]:
    """Files whose latest content change was binary. git says so in its diff statistics."""
    binary: dict[int, bool] = {}
    for commit in history.mainline:
        for change in commit.changes:
            binary[change.file_id] = change.binary
    return {file_id for file_id, is_binary in binary.items() if is_binary}
