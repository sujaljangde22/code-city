"""Import aliases declared in package.json and tsconfig.json. The files are read as data, never run."""

from __future__ import annotations

import json
import posixpath
import re
from typing import Any, NamedTuple

_ENTRY_FIELDS = ("source", "types", "typings", "module", "main")
_CONDITIONS = ("source", "types", "import", "module", "require", "node", "default")
_JSONC_TOKEN = re.compile(
    r'("(?:[^"\\]|\\.)*")|//[^\n]*|/\*.*?\*/|,(?=\s*(?:(?://[^\n]*|/\*.*?\*/)\s*)*[}\]])', re.S
)


class Alias(NamedTuple):
    """`pattern` may end in `*`; targets are paths relative to the manifest's folder."""

    pattern: str
    targets: tuple[str, ...]
    everywhere: bool  # package names hold for the whole repository, tsconfig paths below their folder


def package_aliases(data: bytes) -> tuple[Alias, ...]:
    """A workspace package: its name points at its entry files, or at its sources if those are built."""
    package = _load(data)
    name = package.get("name")
    if not isinstance(name, str) or not name:
        return ()
    exports = package.get("exports")
    root = exports.get(".", exports) if isinstance(exports, dict) else exports
    entries = [_first_path(root), *(package.get(field) for field in _ENTRY_FIELDS)]
    targets = [entry for entry in entries if isinstance(entry, str)] + ["src/index", "index", "src/main"]
    return (
        Alias(name, tuple(dict.fromkeys(targets)), everywhere=True),
        Alias(f"{name}/*", ("*", "src/*"), everywhere=True),
    )


def tsconfig_aliases(data: bytes) -> tuple[Alias, ...]:
    """`baseUrl` and `paths` as written in this file; `extends` is not followed."""
    options = _load(data).get("compilerOptions")
    if not isinstance(options, dict):
        return ()
    base = options.get("baseUrl")
    folder = base if isinstance(base, str) else "."
    paths = options.get("paths")
    aliases = [
        Alias(pattern, tuple(posixpath.join(folder, t) for t in targets if isinstance(t, str)), False)
        for pattern, targets in (paths.items() if isinstance(paths, dict) else ())
        if isinstance(targets, list)
    ]
    if isinstance(base, str):
        aliases.append(Alias("*", (posixpath.join(base, "*"),), False))
    return tuple(aliases)


def _first_path(node: Any) -> str | None:
    """The first file named by a package.json `exports` entry, looking through its conditions."""
    while isinstance(node, dict):
        node = next((node[key] for key in _CONDITIONS if key in node), None)
    return node if isinstance(node, str) else None


def _load(data: bytes) -> dict[str, Any]:
    text = _JSONC_TOKEN.sub(lambda m: m[1] or "", data.decode("utf-8-sig", "replace"))
    try:
        value = json.loads(text)
    except (ValueError, RecursionError):
        return {}
    return value if isinstance(value, dict) else {}
