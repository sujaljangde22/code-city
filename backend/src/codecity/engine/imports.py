"""Resolves import statements to files of the same repository, for every snapshot at once.

Sets of snapshots are integers used as bit masks. An import is turned into candidate paths once; which
candidate exists at which snapshot then takes a few bit operations instead of a file system lookup
per snapshot.

What is resolved:

- Python: relative imports; absolute imports from the repository root, `src` or `lib`, the folder
  above any package, and the folder of a script; `from package import submodule`.
- JavaScript and TypeScript: relative paths with or without extension, folders with an index file,
  `.js` written for a `.ts` file, tsconfig `paths` and `baseUrl`, names of workspace packages.

What is not: Python 2 implicit relative imports, names built at run time, tsconfig `extends`,
loader-specific aliases. Anything unresolved is taken to be an external package.
"""

from __future__ import annotations

import posixpath
import sys
from collections import defaultdict
from collections.abc import Callable, Iterable, Iterator, Mapping
from typing import NamedTuple

from codecity.engine.blobs import ParseCache
from codecity.engine.manifests import Alias
from codecity.engine.parse import ImportRef, kind_of

_ALWAYS = -1  # a mask with every bit set
_SCRIPT_EXTENSIONS = (".ts", ".tsx", ".d.ts", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", ".vue", ".json")
_WRITTEN_AS = {
    ".js": (".ts", ".tsx", ".d.ts", ".jsx"),
    ".jsx": (".tsx",),
    ".mjs": (".mts",),
    ".cjs": (".cts",),
}
_STANDARD_LIBRARY = sys.stdlib_module_names

Candidates = tuple[tuple[str, int], ...]  # (path, snapshots in which this way of resolving holds)


class Span(NamedTuple):
    """A file with one path and one content during the snapshots in `mask`."""

    file: int
    path: str
    blob: str
    mask: int


def resolve_imports(spans: Iterable[Span], facts: ParseCache) -> dict[tuple[int, int], int]:
    """(importing file, imported file) -> mask of the snapshots in which the import holds."""
    spans = list(spans)
    holders: dict[str, dict[int, int]] = defaultdict(dict)
    for span in spans:
        at = holders[span.path]
        at[span.file] = at.get(span.file, 0) | span.mask
    python = _PythonModules(holders)
    scripts = _ScriptModules(holders, _collect_aliases(spans, facts))
    edges: dict[tuple[int, int], int] = defaultdict(int)
    known: dict[tuple[str, bool, ImportRef], list[Candidates]] = {}
    for file, path, blob, mask in spans:
        kind = kind_of(path)
        references = facts[blob, kind].imports
        folder = path.rpartition("/")[0]
        is_python = kind == "python"
        for reference in references:
            key = (folder, is_python, reference)
            targets = known.get(key)
            if targets is None:
                find: Callable[[str, ImportRef], Iterator[Candidates]]
                find = python.find if is_python else scripts.find
                targets = known[key] = list(dict.fromkeys(c for c in find(folder, reference) if c))
            for candidates in targets:
                remaining = mask
                for candidate, valid in candidates:
                    for target, held in holders[candidate].items():
                        hit = remaining & valid & held
                        if hit:
                            remaining &= ~hit
                            if target != file:
                                edges[file, target] |= hit
                    if not remaining:
                        break
    return dict(edges)


def mask_ranges(mask: int) -> Iterator[tuple[int, int]]:
    """Runs of set bits as inclusive (first, last) pairs."""
    at = 0
    while mask:
        skip = (mask & -mask).bit_length() - 1
        mask >>= skip
        run = (~mask & (mask + 1)).bit_length() - 1
        yield at + skip, at + skip + run - 1
        mask >>= run
        at += skip + run


class _PythonModules:
    def __init__(self, paths: Iterable[str]) -> None:
        self._paths = {path for path in paths if path.endswith((".py", ".pyi"))}
        self._roots: dict[str, set[str]] = defaultdict(set)  # top-level name -> folders that hold it
        for path in self._paths:
            parts = path.split("/")
            package = len(parts) - 1
            while package and "/".join([*parts[:package], "__init__.py"]) in self._paths:
                package -= 1
            for root in {0, package, 1 if parts[0] in ("src", "lib") else 0}:
                if root < len(parts):
                    self._roots[parts[root].partition(".")[0]].add("/".join(parts[:root]))

    def find(self, folder: str, reference: ImportRef) -> Iterator[Candidates]:
        dotted = reference.module.lstrip(".")
        level = len(reference.module) - len(dotted)
        names = dotted.split(".") if dotted else []
        if level:
            parts = folder.split("/") if folder else []
            if level - 1 > len(parts):
                return
            bases = ["/".join([*parts[: len(parts) - level + 1], *names])]
        else:
            bases = [posixpath.join(root, *names) for root in self._search_path(folder, names[0])]
        module = [path for base in bases for path in self._files(base)]
        # Each name may be a submodule. If it is not, the import reaches the module itself.
        submodules = [
            [path for base in bases for path in self._files(f"{base}/{n}")] for n in reference.names
        ]
        for paths in submodules or [[]]:
            yield tuple((path, _ALWAYS) for path in dict.fromkeys([*paths, *module]))

    def _search_path(self, folder: str, top: str) -> list[str]:
        """Folders that contain a module named `top`: those above the importer first, nearest first."""
        roots = self._roots.get(top, set())
        above = [root for root in roots if not root or folder == root or folder.startswith(f"{root}/")]
        elsewhere = [] if top in _STANDARD_LIBRARY else [root for root in roots if root not in above]
        return sorted(above, key=len, reverse=True) + sorted(elsewhere, key=lambda r: (r.count("/"), r))

    def _files(self, base: str) -> Iterator[str]:
        base = base.strip("/")
        for path in (f"{base}.py", f"{base}/__init__.py", f"{base}.pyi", f"{base}/__init__.pyi"):
            if path.lstrip("/") in self._paths:
                yield path.lstrip("/")


class _ScriptModules:
    def __init__(self, paths: Iterable[str], aliases: Mapping[tuple[str, Alias], int]) -> None:
        self._paths = {path for path in paths if path.endswith(_SCRIPT_EXTENSIONS)}
        self._packages: dict[str, list[tuple[str, Alias, int]]] = defaultdict(list)
        self._scoped: dict[str, list[tuple[Alias, int]]] = defaultdict(list)
        for (folder, alias), mask in sorted(aliases.items()):
            if alias.everywhere:
                self._packages[_package_name(alias.pattern)].append((folder, alias, mask))
            else:
                self._scoped[folder].append((alias, mask))
        for scoped in self._scoped.values():  # the most specific pattern wins, as in TypeScript
            scoped.sort(key=lambda entry: -len(entry[0].pattern))

    def find(self, folder: str, reference: ImportRef) -> Iterator[Candidates]:
        specifier = reference.module.partition("?")[0]
        if specifier.startswith("."):
            base = _join(folder, specifier)
            yield tuple((path, _ALWAYS) for path in self._files(base))
        elif specifier and not specifier.startswith("/"):
            yield tuple(self._through_aliases(folder, specifier))

    def _through_aliases(self, folder: str, specifier: str) -> Iterator[tuple[str, int]]:
        parts = folder.split("/") if folder else []
        for depth in range(len(parts), -1, -1):
            home = "/".join(parts[:depth])
            for alias, mask in self._scoped.get(home, ()):
                yield from self._expand(home, alias, mask, specifier)
        for home, alias, mask in self._packages.get(_package_name(specifier), ()):
            yield from self._expand(home, alias, mask, specifier)

    def _expand(self, home: str, alias: Alias, mask: int, specifier: str) -> Iterator[tuple[str, int]]:
        prefix, star, suffix = alias.pattern.partition("*")
        if star:
            if not (specifier.startswith(prefix) and specifier.endswith(suffix)):
                return
            matched = specifier[len(prefix) : len(specifier) - len(suffix)]
        elif specifier != prefix:
            return
        else:
            matched = ""
        for target in alias.targets:
            for path in self._files(_join(home, target.replace("*", matched, 1))):
                yield path, mask

    def _files(self, base: str | None) -> Iterator[str]:
        if base is None:
            return
        if base in self._paths:
            yield base
        stem, extension = posixpath.splitext(base)
        endings = [f"{stem}{other}" for other in _WRITTEN_AS.get(extension, ())]
        endings += [f"{base}{other}" for other in _SCRIPT_EXTENSIONS]
        endings += [f"{base}/index{other}".lstrip("/") for other in _SCRIPT_EXTENSIONS]
        yield from (path for path in endings if path in self._paths)


def _collect_aliases(spans: Iterable[Span], facts: ParseCache) -> dict[tuple[str, Alias], int]:
    aliases: dict[tuple[str, Alias], int] = defaultdict(int)
    for _, path, blob, mask in spans:
        kind = kind_of(path)
        if kind in ("package", "tsconfig"):
            for alias in facts[blob, kind].aliases:
                aliases[path.rpartition("/")[0], alias] |= mask
    return aliases


def _package_name(specifier: str) -> str:
    parts = specifier.split("/")
    return "/".join(parts[: 2 if specifier.startswith("@") else 1])


def _join(folder: str, relative: str) -> str | None:
    """A normal path inside the repository, or None when it leads outside."""
    path = posixpath.normpath(posixpath.join(folder, relative))
    if path == ".":
        return ""
    return None if path.startswith(("..", "/")) else path
