"""Divides the files of a repository into districts.

Every top-level folder is a district and files at the root form their own. A folder with more than a
quarter of all files is split into its subfolders; files directly inside it stay together in a
district named after the folder. Subfolders with less than 1% of all files are not worth a district
of their own and stay with their parent.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterable
from typing import NamedTuple

Folder = tuple[str, ...]  # path components; () is the repository root

_LARGE = 0.25
_TINY = 0.01


class District(NamedTuple):
    folder: Folder
    paths: list[str]


def plan_districts(paths: Iterable[str]) -> list[District]:
    """Districts ordered by folder, each with its paths in order. Every path is in exactly one."""
    ordered = sorted(paths, key=lambda path: path.split("/"))
    sizes: Counter[Folder] = Counter()
    for path in ordered:
        folder = _folder(path)
        for depth in range(len(folder) + 1):
            sizes[folder[:depth]] += 1
    total = len(ordered)

    def home(folder: Folder) -> Folder:
        """The deepest ancestor that is a district: go down for as long as folders are split."""
        depth = 0
        while depth < len(folder):
            inside_split = depth == 0 or sizes[folder[:depth]] > _LARGE * total
            if not inside_split or (depth > 0 and sizes[folder[: depth + 1]] < _TINY * total):
                break
            depth += 1
        return folder[:depth]

    districts: dict[Folder, list[str]] = {}
    for path in ordered:
        districts.setdefault(home(_folder(path)), []).append(path)
    return [District(folder, districts[folder]) for folder in sorted(districts)]


def folder_tree(paths: Iterable[str]) -> list[Folder]:
    """All folders that hold a path, however deep, with every parent before its children."""
    folders = {folder[:depth] for folder in map(_folder, paths) for depth in range(len(folder) + 1)}
    return sorted(folders | {()})


def _folder(path: str) -> Folder:
    return tuple(path.split("/")[:-1])
