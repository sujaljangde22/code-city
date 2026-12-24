"""Facts about one version of one file, from its bytes alone.

Cyclomatic complexity of a function is 1 plus its decision points. A file's complexity is the sum
over its functions plus that of its module-level code, which counts as one more function. Decision
points are:

- Python: `if`, `elif`, `for`, `while`, `except`, a conditional expression, each `and`/`or`, each
  `for` and `if` of a comprehension, and each `case` except a bare `case _`;
- JavaScript and TypeScript: `if`, `for`, `while`, `do`, `case`, `catch`, `?:`, each `&&`, `||` and
  `??`, and their assignment forms.

Functions are everything with a body that can be called: methods, arrow functions and nested
functions included. Python lambdas and TypeScript signatures without a body are not.
"""

from __future__ import annotations

from functools import cache
from typing import Literal, NamedTuple

import tree_sitter_javascript
import tree_sitter_python
import tree_sitter_typescript
from tree_sitter import Language, Node, Parser, Query, QueryCursor

from codecity.engine.classify import language
from codecity.engine.manifests import Alias, package_aliases, tsconfig_aliases
from codecity.engine.model import Lang

Kind = Literal["text", "python", "javascript", "typescript", "tsx", "package", "tsconfig"]

_KINDS: dict[Lang, Kind] = {
    Lang.PYTHON: "python",
    Lang.JAVASCRIPT: "javascript",
    Lang.JSX: "javascript",
    Lang.TYPESCRIPT: "typescript",
    Lang.TSX: "tsx",
}

_PYTHON_QUERY = """
(function_definition) @function
[(if_statement) (elif_clause) (for_statement) (while_statement) (except_clause)
 (conditional_expression) (boolean_operator) (for_in_clause) (if_clause)] @decision
(case_clause) @case
(import_statement) @import
(import_from_statement) @from
"""
_JAVASCRIPT_QUERY = """
[(function_declaration) (function_expression) (arrow_function) (method_definition)
 (generator_function) (generator_function_declaration)] @function
[(if_statement) (for_statement) (for_in_statement) (while_statement) (do_statement)
 (switch_case) (catch_clause) (ternary_expression)] @decision
(binary_expression operator: ["&&" "||" "??"]) @decision
(augmented_assignment_expression operator: ["&&=" "||=" "??="]) @decision
(import_statement source: (string) @module)
(export_statement source: (string) @module)
(call_expression function: (import) arguments: (arguments . (string) @module))
(call_expression function: (identifier) @_name arguments: (arguments . (string) @module)
 (#eq? @_name "require"))
"""
_TYPESCRIPT_QUERY = _JAVASCRIPT_QUERY + "(import_require_clause source: (string) @module)\n"


class ImportRef(NamedTuple):
    """`module` as written. For Python, leading dots mark a relative import and `names` holds what
    a `from` import asks for, because each name may be a submodule."""

    module: str
    names: tuple[str, ...] = ()


class BlobFacts(NamedTuple):
    loc: int
    complexity: int = 0
    functions: int = 0
    parsed: bool = False
    has_errors: bool = False
    imports: tuple[ImportRef, ...] = ()
    aliases: tuple[Alias, ...] = ()


def kind_of(path: str) -> Kind:
    """How to read a file. Two paths of the same kind get the same facts from the same blob."""
    name = path.rpartition("/")[2]
    if name == "package.json":
        return "package"
    if name.endswith(".json") and name.startswith(("tsconfig", "jsconfig")):
        return "tsconfig"
    return _KINDS.get(language(path), "text")


def parse(data: bytes, loc: int, kind: Kind) -> BlobFacts:
    if kind == "text":
        return BlobFacts(loc)
    if kind == "package":
        return BlobFacts(loc, aliases=package_aliases(data))
    if kind == "tsconfig":
        return BlobFacts(loc, aliases=tsconfig_aliases(data))
    parser, query = _grammar(kind)
    root = parser.parse(data).root_node
    found = QueryCursor(query).captures(root)
    functions = found.get("function", [])
    decisions = found.get("decision", []) + [case for case in found.get("case", []) if not _is_wildcard(case)]
    if kind == "python":
        references = [ref for node in found.get("import", []) for ref in _python_import(node)]
        references += [_python_from_import(node) for node in found.get("from", [])]
    else:
        references = [ImportRef(_text(node)[1:-1]) for node in found.get("module", [])]
    return BlobFacts(
        loc,
        complexity=1 + len(functions) + len(decisions),
        functions=len(functions),
        parsed=True,
        has_errors=root.has_error,
        imports=tuple(sorted(set(references))),
    )


@cache
def _grammar(kind: Kind) -> tuple[Parser, Query]:
    source = {
        "python": tree_sitter_python.language,
        "javascript": tree_sitter_javascript.language,
        "typescript": tree_sitter_typescript.language_typescript,
        "tsx": tree_sitter_typescript.language_tsx,
    }[kind]
    grammar = Language(source())
    text = {"python": _PYTHON_QUERY, "javascript": _JAVASCRIPT_QUERY}.get(kind, _TYPESCRIPT_QUERY)
    return Parser(grammar), Query(grammar, text)


def _is_wildcard(case: Node) -> bool:
    patterns = [child for child in case.named_children if child.type == "case_pattern"]
    return len(patterns) == 1 and patterns[0].text == b"_"


def _python_import(node: Node) -> list[ImportRef]:
    names = (_text(name.child_by_field_name("name") or name) for name in node.children_by_field_name("name"))
    return [ImportRef(name) for name in names]


def _python_from_import(node: Node) -> ImportRef:
    module = node.child_by_field_name("module_name")
    names = (_text(name.child_by_field_name("name") or name) for name in node.children_by_field_name("name"))
    return ImportRef(_text(module) if module else "", tuple(sorted(names)))


def _text(node: Node) -> str:
    raw = (node.text or b"").decode("utf-8", "replace")
    return "".join(raw.split()) if any(c.isspace() for c in raw) else raw
