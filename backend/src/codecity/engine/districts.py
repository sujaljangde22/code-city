"""Divides the files of a repository into districts.

Every top-level folder is a district and files at the root form their own. A folder with more than a
quarter of all files is split into its subfolders; files directly inside it stay together in a
district named after the folder. Subfolders with less than 1% of all files are not worth a district
of their own and stay with their parent. The same holds for top-level folders once there are more
than a hundred, so there are never more than a few hundred districts.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterable
from typing import NamedTuple

Folder = tuple[str, ...]  # path components; () is the repository root

_LARGE = 0.25
_TINY = 0.01
_CROWDED = 100  # top-level folders


class District(NamedTuple):
    folder: Folder
    paths: list[str]


def plan_districts(paths: Iterable[str]) -> list[District]:
    """Districts ordered by folder, each with its paths in order. Every path is in exactly one."""
    ordered = sorted(paths, key=lambda path: path.split("/"))
    counts = Counter(map(_folder, ordered))
    sizes: Counter[Folder] = Counter()
    for folder, count in counts.items():
        for depth in range(len(folder) + 1):
            sizes[folder[:depth]] += count
    total = len(ordered)
    crowded = sum(len(folder) == 1 for folder in sizes) > _CROWDED

    def home(folder: Folder) -> Folder:
        """The deepest ancestor that is a district: go down for as long as folders are split."""
        depth = 0
        while depth < len(folder):
            inside_split = depth == 0 or sizes[folder[:depth]] > _LARGE * total
            merges_tiny = depth > 0 or crowded
            if not inside_split or (merges_tiny and sizes[folder[: depth + 1]] < _TINY * total):
                break
            depth += 1
        return folder[:depth]

    homes = {folder: home(folder) for folder in counts}
    districts: dict[Folder, list[str]] = {}
    for path in ordered:
        districts.setdefault(homes[_folder(path)], []).append(path)
    return [District(folder, districts[folder]) for folder in sorted(districts)]


def folder_tree(paths: Iterable[str]) -> list[Folder]:
    """All folders that hold a path, however deep, with every parent before its children."""
    folders = {folder[:depth] for folder in set(map(_folder, paths)) for depth in range(len(folder) + 1)}
    return sorted(folders | {()})


def _folder(path: str) -> Folder:
    return tuple(path.split("/")[:-1])
