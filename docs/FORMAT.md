# CCTY binary format, version 1.0

One analysed repository is one `CCTY` container. The Python writer/reader is
`backend/src/codecity/engine/format.py`; the TypeScript reader is
`web/src/data/decode.ts`. This document is the contract between them.

## Conventions
- Little-endian. No 64-bit fields, so every column can be a zero-copy typed-array view.
- Sections start on a 4-byte boundary. Inside a section, columns are stored one
  after another in the order listed, **each padded with zeros to 4 bytes**.
- `NONE = 0xFFFFFFFF` for "no value" in u32 columns.
- Readers reject an unknown **major** version, ignore unknown sections, and
  treat a missing optional section as empty. Adding a section bumps minor;
  changing or removing a column bumps major.
- Transport compression (gzip) is applied outside the container.

## Header
| offset | type | field |
|---|---|---|
| 0 | 4 bytes | magic `CCTY` |
| 4 | u16 | major = 1 |
| 6 | u16 | minor = 0 |
| 8 | u32 | flags: bit 0 = partial (a streaming chunk, not a full city) |
| 12 | u32 | section count |
| 16 | 16 bytes each | section table: `tag[4]`, `u32 offset` (from file start), `u32 byteLength`, `u32 rows` |

## Index spaces
- **file index** `0..F-1`: one *identity*, stable across renames. Files are sorted by
  `(district, path)`, so each district is one contiguous range.
- **snapshot index** `0..S-1`: oldest to newest, `S <= 120`. The last one is HEAD.
  Order is mainline order. `SNAP.time` is the raw committer time, which can step backwards.
- **string index**: into `STRS`. Text from the repository is made safe to show: control characters, line
  separators, marks that change the reading direction and bytes that are not UTF-8 become U+FFFD, and text
  is cut at 4096 characters.

## Sections
`CSR` means: `u32 offsets[rows+1]`, then value columns of length `N = offsets[rows]`.
Row `i` owns entries `offsets[i] .. offsets[i+1]-1`.

| tag | rows | columns, in order |
|---|---|---|
| `META` | 1 | UTF-8 JSON, see below |
| `STRS` | n | `u32 offsets[n+1]`, `u8 utf8[]` |
| `SNAP` | S | `u32 time` (unix s), `u32 mainlineIndex`, `u8 sha[20*S]` |
| `DIRS` | D | `u32 parent` (root is row 0, parent NONE; parent < child), `u32 name` (string) |
| `DIST` | K | `u32 dir`, `u32 firstFile`, `u32 fileCount` |
| `FILE` | F | `u32 name` (basename string), `u32 dir`, `u32 maxBytes` (largest size over all snapshots), `u16 district`, `u8 lang`, `u8 flags` |
| `TIME` | F | CSR: `u8 snap`, `u32 loc`, `u16 complexity`, `u16 functions` |
| `HEAT` | F | CSR: `u8 snap`, `u32 churn`, `u16 commits`, `u16 fixes` |
| `AUTH` | F | CSR: `u32 author` (string: display name), `u16 commits`; then `u16 distinct[F]` |
| `IMPT` | E | `u32 src`, `u32 dst`, `u8 from`, `u8 to` (snapshot range, inclusive) |
| `COUP` | P | `u32 a`, `u32 b` (a < b), `u16 together`, `u16 strength` (Jaccard * 65535), `u8 kind` |
| `PATH` | F | CSR: `u8 snap`, `u32 path` (string: full path) |
| `PRED` | F | `f32 score` (NaN = not scored). Optional |

**TIME** is a step function. An entry's values hold from `snap` until the file's next
entry. Before the first entry the file does not exist. `loc = NONE` means the file is
absent from that snapshot on (deleted; it may be revived by a later entry).
`complexity` is the sum of cyclomatic complexity over the file's functions and its
module-level code; 0 when the language is not parsed. u16 columns saturate at 65535, and
`TIME.loc` and `HEAT.churn` at the end of u32 (4294967294 for `loc`, because NONE means deleted).

**HEAT** holds totals for commits in `(snap[i-1], snap[i]]`, not running totals.
`churn` = lines added + deleted. `fixes` = commits classified as bug fixes.

**AUTH** keeps the top 8 authors per file by commits; `distinct` is the true count.
Names only. Emails are used in memory to merge identities and are never written.

**IMPT** one edge may appear in several rows if it was removed and re-added.

**COUP.kind**: 0 = an import links the pair in some snapshot, 1 = **hidden**: both files are in a
parsed language and no import ever linked them directly (a path through a third file still counts as hidden), 2 = unknown: at least one file is
not parsed, so the absence of an import proves nothing.

**PATH** has rows only for files that were renamed: the full path in force from `snap` on.

`lang`: 0 other text, 1 Python, 2 JavaScript, 3 TypeScript, 4 JSX, 5 TSX, 6 C/C++,
7 Go, 8 Rust, 9 Java/Kotlin, 10 Ruby, 11 PHP, 12 shell, 13 HTML/templates, 14 CSS,
15 Markdown/docs, 16 JSON/YAML/TOML/config. Only 1 to 5 are parsed.

`flags`: bit 0 alive at HEAD, bit 1 test file, bit 2 parsed, bit 3 parse had errors.
Bits 2 and 3 are only meaningful in a full container.

Binary files, lockfiles, minified and vendored files are left out; `META.counts` says how many.

## META
```jsonc
{
  "engine": "0.2.0",
  "repo": {"owner": "pallets", "name": "flask", "head": "<40 hex>", "branch": "main"},
  "generatedAt": 1790000000,
  "counts": {"commits": 0, "mainline": 0, "files": 0, "authors": 0,
             "excludedBinary": 0, "excludedGenerated": 0, "excludedByLimit": 0},
  "params": {"maxSnapshots": 120, "couplingMaxFiles": 30, "couplingMinTogether": 5, "couplingMinStrength": 0.3},
  "timingsMs": {"history": 0, "sizes": 0, "parse": 0, "coupling": 0, "encode": 0},
  "warnings": ["human readable"],
  // present only with PRED
  "prediction": {"model": "id", "horizonDays": 180, "cutoff": 1790000000, "inTrainingSet": false,
                 "withinTestedRange": true}  // the repo meets the size and activity rules of ML_PROTOCOL.md
}
```

`prediction.withinTestedRange` applies the rules by which the test repositories were chosen, as of the last commit
(`cutoff`): at least 60 candidate files, at least 100 qualifying fixes in the 24 months before it, 180 days of history, and
at most 1 % of mainline dates out of order by over 30 days. Outside that range the scores were never tested.
`PRED` is NaN for files that are not candidates: deleted, tests, or in a language that is not parsed.

## Streaming chunks (flags bit 0 set)
1. **Skeleton**: `META, STRS, SNAP, DIRS, DIST, FILE`. Enough to lay out every plot.
2. **District**: `META` = `{"district": k, "firstFile": i}` plus `TIME` whose row `r` is file `firstFile + r`.
3. The finished city is an ordinary full container. File indices in chunks and in
   the full container are identical, so the client can swap it in without a jump.
