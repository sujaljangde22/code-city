"""Keeps one identity per file while paths come and go.

`FileTracker` walks the first-parent chain. A rename keeps the identity, and adding a path again after
its deletion revives it. Commits on side branches are resolved backwards from the merge that brought
them in: starting from the paths the merge produced, undoing the branch's own renames one commit at a
time. That way a branch commit is always credited to the file the main line ended up with, whatever
the file was called on the branch.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence

from codecity.engine.git import TreeChange
from codecity.engine.model import FileChange, FileIdentity


class FileTracker:
    def __init__(self) -> None:
        self.files: list[FileIdentity] = []
        self.live: dict[str, int] = {}
        self._deleted: dict[str, int] = {}  # path -> the file that was last deleted there
        self._last_at: dict[str, int] = {}  # path -> the last file that ever lived there
        self._arrived: set[str] = set()  # paths that the latest mainline commit put in place

    def advance(
        self, index: int, changes: Sequence[TreeChange], branch_renames: Mapping[str, str] | None = None
    ) -> list[FileChange]:
        """Apply the first-parent diff of mainline commit `index`.

        `branch_renames` (new path -> original path) is what a merged branch did step by step. It
        joins a deletion and an addition that look unrelated when only the end result is compared.
        """
        changes = _join_renames(changes, branch_renames) if branch_renames else changes
        # Take every old path away before putting any new one in place, so chains and swaps work.
        leaving = {path: self.live.pop(path) for path in (_source(c) for c in changes) if path is not None}
        self._arrived = {change.path for change in changes if change.status in "AR"}
        result = []
        for change in changes:
            if change.status == "A":
                file_id = self._deleted.pop(change.path, None)
                if file_id is None:
                    file_id = len(self.files)
                    self.files.append(FileIdentity(file_id, [(index, change.path)]))
                self.live[change.path] = file_id
            elif change.status == "R":
                assert change.old_path is not None
                file_id = leaving[change.old_path]
                self.files[file_id].paths.append((index, change.path))
                self.live[change.path] = file_id
            elif change.status == "D":
                file_id = leaving[change.path]
                self._deleted[change.path] = file_id
            else:
                file_id = self.live[change.path]
            self._last_at[change.path] = file_id
            result.append(_resolved(change, file_id))
        return result

    def resolve_branch(self, diffs: Sequence[Sequence[TreeChange]]) -> list[list[FileChange]]:
        """Resolve the commits (oldest first) that the latest mainline commit merged.

        Changes to paths that never reached the main line are dropped.
        """
        overlay: dict[str, int] = {}
        resolved: list[list[FileChange]] = []
        for changes in reversed(diffs):
            by_file: dict[int, FileChange] = {}
            earlier_names: dict[str, int] = {}
            for change in changes:
                file_id = self._find(change.path, overlay)
                if file_id is None and change.old_path is not None:
                    file_id = self._find(change.old_path, overlay)
                if file_id is None:
                    continue
                if change.old_path is not None and not self._stayed(change.old_path):
                    earlier_names[change.old_path] = file_id
                known = by_file.get(file_id)
                found = _resolved(change, file_id)
                by_file[file_id] = _combined(known, found) if known else found
            for change in changes:
                if change.status in "AR":
                    overlay.pop(change.path, None)
            overlay.update(earlier_names)
            resolved.append(list(by_file.values()))
        resolved.reverse()
        return resolved

    def _stayed(self, path: str) -> bool:
        """The main line has the same file here before and after the merge. A branch that moved it away
        and then put a file back has split it, and the older commits belong to the original."""
        return path in self.live and path not in self._arrived

    def _find(self, path: str, overlay: Mapping[str, int]) -> int | None:
        for paths in (overlay, self.live, self._last_at):
            if (file_id := paths.get(path)) is not None:
                return file_id
        return None


def compose_renames(diffs: Sequence[Sequence[TreeChange]]) -> dict[str, str]:
    """New path -> original path after a series of commits, oldest first."""
    origin: dict[str, str] = {}
    for changes in diffs:
        moved = {}
        for change in changes:
            if change.status == "R" and change.old_path is not None:
                moved[change.path] = origin.pop(change.old_path, change.old_path)
            elif change.status == "D":
                origin.pop(change.path, None)
        origin.update(moved)
    return origin


def _join_renames(changes: Sequence[TreeChange], renames: Mapping[str, str]) -> Sequence[TreeChange]:
    deleted = {c.path: c for c in changes if c.status == "D"}
    joined: dict[str, TreeChange] = {}
    for change in changes:
        source = deleted.pop(renames.get(change.path, ""), None) if change.status == "A" else None
        if source is not None:
            joined[source.path] = joined[change.path] = change._replace(
                status="R",
                old_path=source.path,
                added=change.added + source.added,
                deleted=change.deleted + source.deleted,
                binary=change.binary or source.binary,
            )
    if not joined:
        return changes
    return [
        joined.get(c.path, c) if c.status == "A" else c
        for c in changes
        if not (c.status == "D" and c.path in joined)
    ]


def _source(change: TreeChange) -> str | None:
    if change.status == "R":
        return change.old_path
    return change.path if change.status == "D" else None


def _resolved(change: TreeChange, file_id: int) -> FileChange:
    return FileChange(
        file_id,
        change.status,
        change.path,
        change.old_path,
        change.blob,
        change.added,
        change.deleted,
        change.binary,
    )


def _combined(first: FileChange, second: FileChange) -> FileChange:
    """Two paths of one commit that turned out to be the same file, such as an undetected rename."""
    kept, other = (second, first) if first.status == "D" else (first, second)
    if kept.status == "A" and other.status == "D":
        kept.status, kept.old_path = "R", other.path
    kept.added += other.added
    kept.deleted += other.deleted
    kept.binary = kept.binary or other.binary
    return kept
