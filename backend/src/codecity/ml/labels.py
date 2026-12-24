"""What counts as a bug fix to a file, and which files got one in a stretch of history."""

from __future__ import annotations

from collections.abc import Iterator

from codecity.engine.model import Commit, FileChange, History
from codecity.ml.protocol import MAX_FIX_FILES


def is_edit(change: FileChange) -> bool:
    """Whether lines changed in a file that still exists afterwards; a pure rename is no edit."""
    return change.status != "D" and change.added + change.deleted > 0


def edited_files(commit: Commit) -> set[int]:
    return {change.file_id for change in commit.changes if is_edit(change)}


def is_focused_fix(commit: Commit, max_files: int | None = MAX_FIX_FILES) -> bool:
    return commit.is_fix and (max_files is None or len(commit.changes) <= max_files)


def fixed_files(history: History, start: int, stop: int, max_files: int | None = MAX_FIX_FILES) -> set[int]:
    """Files edited by a focused fix that landed with mainline commits `start <= index < stop`."""
    return {
        file_id
        for commit in history.commits
        if start <= commit.mainline_index < stop and is_focused_fix(commit, max_files)
        for file_id in edited_files(commit)
    }


def tree_at(history: History, count: int) -> dict[str, int]:
    """Path to file id for the files that exist after the first `count` mainline commits."""
    tree: dict[str, int] = {}
    for change in _mainline_changes(history, count):
        if change.status == "D":
            tree.pop(change.path, None)
        else:
            if change.old_path is not None and tree.get(change.old_path) == change.file_id:
                del tree[change.old_path]
            tree[change.path] = change.file_id
    return tree


def _mainline_changes(history: History, count: int) -> Iterator[FileChange]:
    for commit in history.mainline[:count]:
        # Removals first: a rename chain (a to b, b to c) must not drop the new b.
        yield from sorted(commit.changes, key=lambda change: change.status != "D")
