"""What a path says about a file: its language, whether it is a test, whether it belongs in the city.

Only the path is used, so the answer never depends on reading content. Excluded are files that no
one wrote by hand in this repository:

- lockfiles, by name;
- minified and bundled assets and source maps, by suffix;
- vendored code, by a folder such as `node_modules`, `vendor` or `third_party`;
- generated output, by a folder such as `dist` or `__snapshots__`, or a suffix such as `_pb2.py`;
- artwork exported as PostScript or PDF, which git often takes for text.

Binary files are recognised separately, from git's own diff statistics.
"""

from __future__ import annotations

import re
from functools import lru_cache

from codecity.engine.model import Lang

_BY_EXTENSION: dict[str, Lang] = {
    extension: lang
    for lang, extensions in {
        Lang.PYTHON: "py pyi pyw",
        Lang.JAVASCRIPT: "js mjs cjs",
        Lang.TYPESCRIPT: "ts mts cts",
        Lang.JSX: "jsx",
        Lang.TSX: "tsx",
        Lang.C: "c h cc cpp cxx hh hpp hxx m mm",
        Lang.GO: "go",
        Lang.RUST: "rs",
        Lang.JVM: "java kt kts scala groovy",
        Lang.RUBY: "rb rake gemspec erb",
        Lang.PHP: "php",
        Lang.SHELL: "sh bash zsh fish bat cmd ps1",
        Lang.HTML: "html htm xhtml jinja jinja2 j2 ejs hbs pug jade mustache njk vue svelte djt haml",
        Lang.CSS: "css scss sass less styl",
        Lang.DOCS: "md mdx markdown rst txt adoc",
        Lang.CONFIG: "json json5 jsonc yaml yml toml ini cfg conf properties",
    }.items()
    for extension in extensions.split()
}
_BY_NAME: dict[str, Lang] = {
    "makefile": Lang.SHELL,
    "gemfile": Lang.RUBY,
    "rakefile": Lang.RUBY,
    "license": Lang.DOCS,
    "licence": Lang.DOCS,
    "readme": Lang.DOCS,
    "changes": Lang.DOCS,
    "authors": Lang.DOCS,
    "copying": Lang.DOCS,
    ".editorconfig": Lang.CONFIG,
    ".babelrc": Lang.CONFIG,
    ".eslintrc": Lang.CONFIG,
    ".prettierrc": Lang.CONFIG,
}

_LOCKFILES = frozenset(
    """
    package-lock.json npm-shrinkwrap.json yarn.lock pnpm-lock.yaml bun.lock bun.lockb deno.lock poetry.lock
    uv.lock pdm.lock pipfile.lock cargo.lock composer.lock gemfile.lock go.sum flake.lock gradle.lockfile
    mix.lock pubspec.lock podfile.lock
    """.split()  # noqa: SIM905 - easier to read than a list
)
_FOLDERS = frozenset(
    """
    node_modules bower_components jspm_packages site-packages pods .yarn .next
    vendor vendors vendored _vendor _vendored third_party third-party thirdparty
    dist __snapshots__ __generated__
    """.split()  # noqa: SIM905
)
_SUFFIX = re.compile(
    r"(?:[.\-](?:min|bundle|prod|umd)\.(?:js|mjs|cjs|css)|\.(?:js|mjs|cjs|css|ts)\.map|\.snap"
    r"|_pb2(?:_grpc)?\.pyi?|\.pb\.go|[._]generated\.\w+|\.g\.(?:dart|cs)|\.(?:ai|eps|ps|pdf))$"
)
_TEST_FOLDERS = frozenset(["test", "tests", "__tests__", "testing", "spec", "specs", "e2e", "testdata"])
_TEST_NAME = re.compile(
    r"^(?:test_.*|tests?|conftest|.*_tests?|.*[.\-_](?:spec|test|e2e))\.\w+$|\.test-d\.ts$"
)


@lru_cache(maxsize=1 << 16)
def language(path: str) -> Lang:
    name = path.rpartition("/")[2].lower()
    if name in _BY_NAME:
        return _BY_NAME[name]
    stem, dot, extension = name.rpartition(".")
    return _BY_EXTENSION.get(extension, Lang.OTHER) if dot and stem else Lang.OTHER


@lru_cache(maxsize=1 << 16)
def is_test(path: str) -> bool:
    *folders, name = path.lower().split("/")
    return not _TEST_FOLDERS.isdisjoint(folders) or _TEST_NAME.search(name) is not None


@lru_cache(maxsize=1 << 16)
def is_generated(path: str) -> bool:
    """Lockfiles, minified, vendored and generated files."""
    *folders, name = path.lower().split("/")
    return name in _LOCKFILES or not _FOLDERS.isdisjoint(folders) or _SUFFIX.search(name) is not None
