# Report schema 3

The CLI's `--json` output and `POST /analyze` return the same analysis fields.
The API and public-GitHub CLI analyses also include `repository_url`, the normalized
HTTPS GitHub repository address. Local CLI analyses omit that optional address.
CLI reports made with `--import-root` include that folder as an optional
`import_root` string. File paths and symbol IDs remain relative to the repository.

## Existing fields

`base_commit` and `target_commit` retain the requested revision labels; the target
is `WORKING_TREE` for saved local files. Existing `changed_symbols`,
`evidence_paths`, affected-symbol/route/test summaries, `historical_impact`, and
`analysis_errors` keep their meanings. Paths run from changed code toward code
that may use it through a direct call or supported FastAPI dependency declaration.
They indicate possible dependencies, not runtime failures or tests that were run.

## Source evidence

- `schema_version`: integer `3`.
- `resolved_commits`: `base` and `target` contain full Git commit IDs. Revision
  labels are resolved before comparison and those IDs are used for analysis.
  `target` is `null` in working-tree mode; local files are not a frozen snapshot.
- `symbol_locations`: definitions involved in reported paths, plus changed
  functions even when isolated. Each entry has `source` (`base` or `target`),
  `id`, `path`, `qualname`, and inclusive `line_start` / `line_end`.
  Duplicate names can have multiple definition locations; consumers must not
  silently treat the first location as an unambiguous definition. Functions also
  have `signature` and, when the author wrote a docstring, `description` (its first
  paragraph). Each is at most 300 characters.
- `changed_symbols[].diff` (optional): `added` and `removed` line counts and `lines`
  comparing the two versions of that function. Each line has `kind` (`same`,
  `added`, `removed`, or `skipped` for unchanged lines left out), `text` (at most 240
  characters), and its `old` and `new` line numbers where they exist. No lines means
  the code inside the function is the same. At most 80 lines are listed per function;
  `truncated` marks a longer one. `diff` is absent when the older file cannot be
  parsed, when the two versions have more than 2,000 lines together, or after about
  4,000 lines in one report. Counts can differ from Git's, which compares whole files.
- `test_suggestions`: test files to run, in rank order. Each entry has `path`,
  `reason`, `distance`, and `source` (`target`, or `base` for files reached only
  through deleted code). `reason` is `edited` (a changed test file, distance 0),
  `call` (a test reaches the change through resolved calls; `distance` is the
  fewest call steps and `tests` lists the test names), or `import` (the file loads
  the changed file through imports; `distance` is the fewest imports and `via` is
  the chain of file paths from the changed file). Import edges include packages
  loaded on the way and a `conftest.py` whose fixtures the file requests by
  parameter name or that has an autouse fixture. `call` entries come before
  `import` entries; within each, smaller distances come first. Among equals, a file
  named after a changed file comes first (`test_gzip.py` for `gzip.py`). `import` entries
  are possible effects: the file loads the changed code but may not run it.
  Each entry also has `links`, every connection from a changed function or file to
  that test file: `kind` (`edited`, `call`, or `import`), `changed` (a changed
  function ID for `call`, a changed file path otherwise), `distance`, `source`, and
  `chain`. A `call` chain lists symbol IDs from the changed function to the nearest
  test function in the file; an `import` chain lists file paths from the changed
  file. `base` call links are former connections to deleted code. Ranking does not
  use `links`. At most 5,000 links are kept (edited, then call, then import); when
  more exist, `test_links_limit` gives the total.
- `changed_python_files`: every changed Python file, including files whose
  changes are outside functions.
- `import_root_hint` (optional, only without `import_root`): `folder`, `imports`,
  and an `example` module, when more of the project's imports resolve from inside
  that folder than from the repository root.
- `import_root_detected` (optional): the same fields, when ImpactLens chose
  `import_root` itself. The web app and the GitHub Action do this; the CLI does not.
- `subway` (optional): the subway map, with a `title`, the changed `parts`, the `stops` (each with the stop it comes
  `from`, the line of code that shows the connection, and whether it is an `end`), `others` that also use the change,
  and `dropped`, the number of connections the AI named that are not in the code. `POST /analyze-subway` returns this
  object on its own. `subway_available` is `true` when the server can draw one.
- `pull_request` (pull request analyses only): `number`, `title`, `html_url`,
  `state`, `merged`, `draft`, `repository` (the base repository GitHub reports,
  after any rename), `repository_url`, `base_ref`, `base_sha` (the base branch tip
  GitHub recorded), `head_ref`, `head_sha`, `head_repository` (`null` when the fork
  was deleted), `is_fork`, `github_changed_files`, `merge_base` (the commit
  compared against `head_sha`), and `compared_files`.
- `call_sites`: resolved source relationships that support edges in reported paths
  and in `call` link chains. Each
  entry has `source`, `caller_id`, `callee_id`, `path`, inclusive `line` /
  `line_end`, `column`, `expression`, `resolution`, `code`, `code_truncated`, and
  `relationship` (`call` or `fastapi_dependency`). A method matched by an explicit
  parameter type also includes the optional `receiver_annotation` name as written.

Call-site direction is **caller → callee**, the reverse of the displayed impact
path direction. Sites are stored once per recorded call, rather than copied into
each path. Repeated calls remain separate, including calls on the same line.
`column` is the AST's zero-based UTF-8 byte offset. Line numbers are one-based.
For `call`, `expression` is the source call target reconstructed by Python's AST
tools, before local `self` / `cls` normalization. For `fastapi_dependency`, it is
the reconstructed `Depends(...)` declaration. Its source range and preview point
to the declaration, not a fictional direct call to the supplied helper. The
caller/callee IDs retain the using-function/dependency direction in both cases.

`resolution` is `local` (a name matched within the file) or `import` (matched
through an imported name). These are resolution rules, not confidence scores or
proofs of runtime dispatch. Unresolved/ambiguous calls do not gain invented edges;
this list is not an inventory of every unsupported or unresolved call.

`code` is the trimmed first source line of the call, limited to 240 characters.
`code_truncated` indicates clipping. Multiline calls link to the full line range;
the inline preview does not reproduce every line. Consumers must display source
as text, never interpret it as HTML.

Deleted-code evidence uses base-version locations, call sites, and source links.
GitHub links use the normalized repository, full resolved commit ID, encoded
file path, and line anchors. Local working-tree target evidence has no immutable
GitHub link. No extra source-fetch API or persistent repository cache is required.

## FastAPI registration and limitations

Affected routes now include `registration`: `registered` when a named FastAPI app
and a supported registration are found, or `declared` for an unmounted APIRouter.
`declared` paths include a known router prefix but may be partial app addresses.
Registered paths combine literal include/router prefixes and the decorator path;
multiple direct mounts can produce multiple addresses for the same symbol.
This does not prove the app is deployed or that the registration executes.

`analysis_warnings` contains source-qualified `path`, one-based `line`, and
`message` entries for recognized unsupported FastAPI declarations or unresolved
dependencies. Warnings do not mean the whole file failed to parse: parse/source
errors remain in `analysis_errors`. Warnings are not an exhaustive inventory of
all unsupported Python/FastAPI behavior. A known route with a dynamic prefix/path
is omitted rather than presented as a complete address.

The initial subset handles simple module-level app/router assignments, direct
app includes, explicit function parameter Depends (default or inline Annotated),
and unique local/imported function names. Reassigned bindings are treated
conservatively. Nested includes, shared Annotated aliases, app factories,
conditional setup, class dependencies, Security, and app/router/decorator/include
dependencies remain unsupported. Import/execution ordering across modules and
runtime mutation are not modeled; registered means a static declaration match.

## Compatibility

Successful reports retain schema 3. Function-level graph connections and impact
paths are unique even when a function calls the same helper repeatedly; all
supporting source call locations remain separate in `call_sites`. This can remove
duplicate entries from a changed symbol's `impact_paths` without changing the
distinct global paths, affected routes/tests, or source evidence.

Tracing limits are shared across the entire comparison, including target and
historical changed symbols: 50,000 root/edge processing steps, 2,000 nontrivial paths,
512 symbols per path (including a cycle-closing marker), and 100,000 symbols
summed across those paths. A root with no callers spends a tracing step but not a
reported-path slot. When a limit is reached, path listing stops, the paths found
so far are kept, and the report adds `evidence_limit` with the `resource` that ran
out and its `limit`. Affected symbols, routes, and tests are then completed with a
reachability search, so they do not depend on the limit; only `evidence_paths`,
`impact_paths`, and the source evidence for them are partial. Reports under the
limits omit `evidence_limit`. A new analysis receives a fresh budget. These limits do not bound
all parsing, Git loading, source-evidence size, or total process memory; the
existing request deadline and checkout safeguards still apply independently.

Schema 2 added evidence to the earlier unversioned report. Schema 3 adds typed
relationships, route registration, and warnings, and uses import-aware FastAPI
recognition instead of treating any `.get(...)` decorator as a route. New
dependency paths and corrected addresses can intentionally change summary/path
contents, not just whole-report hashes. The API validates schema 3; strict clients
must update. The web map still reads schema 2 evidence as direct calls and shows
an evidence-unavailable message for earlier unversioned reports.

Change detection currently focuses on functions and methods. Parsing classes does
not establish support for tracing class-attribute or module-level changes.
