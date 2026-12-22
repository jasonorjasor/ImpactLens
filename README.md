# ImpactLens

You changed one Python function. What else uses it, and which tests should you run first?

ImpactLens reads the change and draws a map: the changed function, the tests connected
to it, and the line of code behind each connection. It helps most in a codebase you do
not know well, or one where the full test suite is slow. In a small project, just run
every test.

**[Try the live demo](https://jasonorjasor.github.io/ImpactLens/)**: three real pull requests, already analyzed. Nothing to install.

[![The map for a one-line change: the changed function in the middle, the tests to run first in a dark zone around it, and weaker links further out](docs/demo/test-map.png)](https://jasonorjasor.github.io/ImpactLens/)

An earlier version of the map is shown in this [74-second video](https://www.youtube.com/watch?v=Vh1nYdAHHyE). [Download the MP4](docs/demo/ImpactLens-Map-Demo.mp4) · [Caption file](docs/demo/ImpactLens-Map-Demo.srt)

## What it does

- Ranks test files to run: edited tests first, then tests reached through calls, then
  test files that load the changed code through imports or `conftest.py` fixtures.
- Lists unchanged callers and affected FastAPI routes, with the call paths and source
  lines behind each connection.
- Runs as a command (`impactlens`), a web app with a visual map, and a read-only GitHub
  Action that writes a summary on each pull request.

In the web app, paste a public GitHub pull request link (or compare two commits).
ImpactLens compares the pull request head with its merge base, as GitHub's Files changed
tab does, and shows both commits so you can check. The test map starts on one changed
function or file. Solid lines lead to tests that call the change, dashed lines to tests
that only load the changed file, and number 1 is the file to run first. Select a test file to
see the calls or imports that connect it. If the Python code lives in a subfolder such
as `backend/` and most imports need it, ImpactLens uses that folder and says so. Set the
import root yourself under Advanced, or enter `.` to keep the repository root.
Suggestions do not establish complete coverage.

## How well it works

The benchmark breaks one function on purpose, runs the tests to see which fail, and checks
whether ImpactLens suggested them. The three outside projects and their 30 changes were
fixed before scoring, so nothing was tuned to them.

- **It found every test file that failed**: 40 of 40 failing results, across 22 distinct
  test files.
- **A failing file was usually near the top**: among the first five suggestions for 23 of
  the 25 changes that broke a test (16 of 18 without a project that has only three test files).
- **It also suggests files you do not need**: about one in five suggested files runs the
  changed code, so read the list as ranked, not minimal.

[Benchmark details](benchmarks/mutation/set2/README.md)

## Learn more

- [Second held-out benchmark](benchmarks/mutation/set2/README.md) and [first held-out benchmark](benchmarks/mutation/README.md)
- [Real-PR casebook](benchmarks/PR_REVIEW.md): findings and limitations on nine frozen pull requests
- [Hand-reviewed examples](benchmarks/ACCURACY.md), including a known missed dependency
- [Repeatable demo walkthrough](DEMO.md) and [usability checkpoint](docs/usability/README.md)
- [Docker deployment notes](DEPLOYMENT.md) and [report schema](docs/REPORT_SCHEMA.md)
- [Decision log](docs/decisions.md): why the project works the way it does

## Limitations

ImpactLens reads Python source without executing it. A reported path is a possible dependency, not proof of a failure. An empty report does not prove a change is safe.

Change detection focuses on functions and methods. Classes are parsed for structure, but class attributes and module-level code can change without producing a changed-function result.

Dynamic calls such as `getattr`, runtime-selected callbacks, monkey-patching, and generated code can be missed. Import and method resolution uses source-level rules rather than a full type system, so ambiguous calls may be unresolved or matched imperfectly. The analyzer does not run tests or analyze JavaScript, configuration, database changes, or external services. Parse errors are included in the report and indicate incomplete analysis.

A call to a function that a package passes on, such as `requests.get()` from
`requests/api.py`, is followed when the package imports that name exactly once.

Creating an object, such as `App("x")`, leads to `App.__init__`. After
`app = App("x")`, a call such as `app.run()` in the same function leads to
`App.run`. This is skipped when `app` is assigned more than once, is a parameter,
or has that method replaced in the function. A method that the class inherits
leads to the parent class that defines it, unless a parent before it comes from
outside the project. Methods changed by a decorator, objects stored at module
level, and pytest fixtures are not followed yet.

For a module-level function such as `def test_login(transport: BearerTransport)`,
ImpactLens can match `transport.get_login_response()` to a method defined on the
named class. This handles direct class imports, aliases, and one explicit package
re-export. Reassigned names, complex annotations, and runtime
dispatch can still leave connections unresolved.

Suggested test files are ranked in three groups: edited test files, tests that
reach the change through resolved calls (fewest call steps first), and test files
that only load the changed file through imports or a requested `conftest.py`
fixture (fewest imports first). The import group is a safety net: when a call
cannot be resolved, for example a method on a pytest fixture, the test file still appears.
ImpactLens does not infer endpoint coverage from HTTP test requests.
The web app and the GitHub Action choose a clear import root automatically. In the CLI,
set it with `--import-root`.

FastAPI support includes explicit function parameter dependencies (`Depends(helper)`
and inline `Annotated` forms), imported names, literal router prefixes, and direct
`app.include_router(...)` registrations. Evidence labels dependency declarations
separately from direct calls. Unmounted routers are labeled as declarations whose
addresses may be partial. Dynamic paths/prefixes, nested registration, shared
dependency type aliases, class dependencies, and app/router/decorator-level
dependencies are outside this first subset; recognized unsupported declarations
appear under Analysis limitations. This is not a complete list of every missed
framework pattern. Factory-built or conditionally configured apps are unsupported.
This interprets registrations in each snapshot; changing a module-level router
prefix or dependency setting alone can still produce no changed-function result.

Working-tree mode reads saved files, not unsaved editor changes. Rename detection uses Git metadata or conservative file similarity; ambiguous cases may appear as an addition and deletion.

Connection tracing is bounded across all changed functions and both snapshots:
50,000 tracing steps, 2,000 paths, 512 symbols per path, and 100,000 stored path
symbols. These are initial resource limits, not a measured hosting capacity.
Repeated calls retain their source locations but share one graph connection.
If a limit is reached, ImpactLens stops listing impact paths and says so in the
report (`evidence_limit`). Affected symbols, routes, and tests are still complete,
because they come from a reachability search that does not list every path.
`--all-paths` changes display length, not these tracing limits.

## Install locally

Install Git, Python, and Node.js. Python 3.14 and Node.js 22 are the verified container runtimes; the package requires Python 3.11 or newer, but CI checks older versions only for syntax, not by running the tests.

Clone the repository, then run from its folder:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install ".[test]"
```

Activate the environment, or use `.\.venv\Scripts\python.exe` and `.\.venv\Scripts\impactlens.exe` in the commands below (`.venv/bin/...` on Linux/macOS). Installing adds the `impactlens` command; from a source checkout, `python cli.py` runs the same command.

Install frontend dependencies once from `frontend/` with `npm ci --cache .npm-cache`.

## Run the tests

From the project folder:

```powershell
python -m ruff check
python -m pytest -q
```

The first command checks the code rules in `pyproject.toml`; CI runs both.

For frontend report tests, run `npm test` from `frontend/`.

## Run an analysis

The CLI compares two commits in a local Git repository or a public GitHub repository:

```powershell
impactlens PATH_TO_REPOSITORY BASE_COMMIT TARGET_COMMIT
```

For a public GitHub repository:

```powershell
impactlens https://github.com/OWNER/REPOSITORY BASE_COMMIT TARGET_COMMIT
```

If the project imports `app.crud` from `backend/app/crud.py`, use `backend` as the
Python import root:

```powershell
impactlens PATH_TO_REPOSITORY BASE_COMMIT TARGET_COMMIT --import-root backend
```

The CLI accepts one repository-relative folder, such as `backend` or `src`. The
folder must exist in at least one of the compared versions. It applies to local
and public GitHub comparisons and to `--working-tree`. Files outside the folder
remain in the analysis, and source paths stay relative to the repository. If the
chosen folder creates conflicting module names or top-level packages, the CLI
reports the conflicting paths. The web app chooses a clear folder by itself.

Compare the current files with `HEAD`:

```powershell
impactlens PATH_TO_REPOSITORY HEAD --working-tree
```

Use `--json` for machine-readable output:

```powershell
impactlens PATH_TO_REPOSITORY BASE_COMMIT TARGET_COMMIT --json
```

Human-readable output shows up to 20 impact paths by default. Use `--all-paths` to show the full list.
New functions are labeled `added`, including when they are added to an existing file.
An impact path connects changed code to a caller. A changed function with no callers still appears under changed symbols, but has no impact path.
Directly changed routes and tests are distinguished from code reached through calls.

Deleted functions are matched against the base version, including when a whole file is removed.
Their former callers, routes, and tests appear as historical results. Those dependencies may no longer exist in the target version.

In JSON reports, `evidence_paths` and each function's `impact_paths` contain objects with `source` (`base` or `target`) and a `symbols` list.
The top-level affected symbols, routes, and tests use target-version evidence. `historical_impact` contains the same three lists using base-version evidence.
`changed_lines` refers to the target version; `removed_lines` refers to the base version. Deleted functions' start and end lines refer to the base version.
If a Python file cannot be parsed, `analysis_errors` names the file and version. The report may be incomplete.

Reports use `schema_version: 3`. `resolved_commits` pins the analyzed snapshots; `symbol_locations` and `call_sites` preserve versioned definitions and call-site evidence for reported connections. See [the report schema](docs/REPORT_SCHEMA.md) for fields and compatibility notes.

## Run on pull requests

ImpactLens can write a summary to each pull request's GitHub Actions job page.
It needs no secrets or write permissions and works on pull requests from forks.
It installs its own copy of ImpactLens and reads the checkout only as data, so
code in the pull request does not run. Analysis problems are reported in the
summary instead of failing the check; setup problems, such as a failed Python
install, can still fail the job.

```yaml
name: ImpactLens summary
on:
  pull_request:
permissions:
  contents: read
jobs:
  impact:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0  # ImpactLens compares from the pull request's merge base
          persist-credentials: false
      - uses: jasonorjasor/ImpactLens@master
        with:
          import-root: backend  # optional, as with --import-root
```

For routine use, replace `master` with a reviewed commit SHA so the analyzer
version stays fixed across pull requests.

The summary lists changed functions, unchanged callers, related test files,
impact paths, connections from the base version (for example, tests that called
deleted code), and grouped analysis warnings. Generate the same Markdown locally
with `python -m impactlens.github_summary REPOSITORY BASE_COMMIT HEAD_COMMIT`.

## Run the API

Start the development server:

```powershell
python -m uvicorn impactlens.api:app --reload
```

The API provides `GET /health` and `POST /analyze`. FastAPI's interactive documentation is available at `http://127.0.0.1:8000/docs`.
`POST /analyze` validates its response against the report model before returning JSON. Invalid requests return 422; repository loading errors return 400.
Git read failures during analysis return 500 with a readable JSON error. Server logs include the Git operation, exit code, and bounded diagnostic output; those details are excluded from the response. A failed read stops analysis rather than producing an empty report.
The API runs at most two analyses at once per process; extra requests return 503. Each analysis request has a 120-second deadline. Git loading commands have a 120-second ceiling and Git commands during analysis have a 60-second ceiling; each also uses the remaining request time. Timeouts return 504. Python analysis checks the deadline between files and graph work, so a single long operation can finish before the deadline is noticed.
For public GitHub repositories, the temporary checkout is sampled while Git runs and Git's process tree is stopped if it exceeds 100 MiB. Size is also checked after cloning, after each commit fetch, and after analysis. Sampling can overshoot the limit between checks; this is a disk-use guard, not a network download cap.
For a server without development reload, use one worker: `python -m uvicorn impactlens.api:app --workers 1`. Each additional worker would have its own two-analysis limit; deployment capacity and shared admission control have not been established.

## Run the frontend

Start the API first, then in a second terminal:

```powershell
cd frontend
npm ci --cache .npm-cache
npm run dev
```

Open the local URL printed by Vite. The frontend sends analysis requests to the API through the development proxy.

Results open on the test map. Select a changed file or function to see its tests, or **How they connect** to see the functions and files in between. Select a box to see the lines of code behind its connection. Drag to move the map, and hold Ctrl and scroll to zoom. **List** shows the same results as text, with affected routes and every call path.

Public GitHub analyses link to source at the exact analyzed commit. Local working-tree results show file locations without claiming a committed target snapshot.

To preview the built app with one server, build the frontend with `npm run build`, then run `python -m uvicorn impactlens.web:create_app --factory --workers 1` from the project folder. Outside a source checkout, set `IMPACTLENS_FRONTEND_DIST` to the built `frontend/dist` folder. Open `http://127.0.0.1:8000`. The built frontend and API share the same address; this command reports a clear error if the frontend has not been built. Keep one worker until a deployment host and shared capacity limit are chosen.

The [demo site](https://jasonorjasor.github.io/ImpactLens/) in `frontend/demo` shows saved reports for three public pull requests, so it needs no server. Run it with `npm run demo`. To refresh the saved reports, run `python frontend/demo/build_reports.py` from the project folder.

## Main files

The Python code is the `impactlens` package:

- `impactlens/analyzer.py` runs the analysis for a repository or a set of source files.
- `impactlens/parsing.py` reads source into symbols, calls, and imports; `impactlens/scopes.py` decides which names a scope binds.
- `impactlens/resolution.py` turns imports and calls into the functions they refer to; `impactlens/graph.py` follows callers, imports, and conftest fixtures.
- `impactlens/pytest_facts.py` decides which symbols are tests and which functions are fixtures.
- `impactlens/fastapi_analysis.py` adds FastAPI routes and `Depends()` dependencies.
- `impactlens/git_analyzer.py` compares two versions and builds the report. `impactlens/git_reader.py` runs Git, `impactlens/changes.py` finds the changed lines and functions, and `impactlens/suggestions.py` ranks the test files.
- `impactlens/cli.py` is the `impactlens` command; `cli.py` at the top level runs it from a source checkout.
- `impactlens/github_summary.py` formats a report for pull request job summaries; `action.yml` runs it in GitHub Actions.
- `impactlens/repository_loader.py`, `impactlens/git_process.py`, and `impactlens/request_budget.py` load repositories and enforce size and time limits.
- `impactlens/api.py` exposes the analyzer through FastAPI; `impactlens/web.py` serves the built frontend with it.
- `frontend/` contains the React interface, `tests/` the tests, `benchmarks/` the accuracy and performance checks, and `examples/` small repositories used by the tests.
