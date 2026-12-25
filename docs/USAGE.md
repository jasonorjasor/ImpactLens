# Using ImpactLens

## Install locally

Install Git, Python, and Node.js. Python 3.14 and Node.js 22 are the verified container runtimes; the package requires Python 3.11 or newer, but CI checks older versions only for syntax, not by running the tests.

Clone the repository, then run from its folder:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install ".[test]"
```

Activate the environment, or use `.\.venv\Scripts\python.exe` and `.\.venv\Scripts\impactlens.exe` in the commands below (`.venv/bin/...` on Linux/macOS). Installing adds the `impactlens` command; from a source checkout, `python cli.py` runs the same command.

Install frontend dependencies once from `frontend/` with `npm ci --cache .npm-cache`.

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

Reports use `schema_version: 3`. `resolved_commits` pins the analyzed snapshots; `symbol_locations` and `call_sites` preserve versioned definitions and call-site evidence for reported connections. See [the report schema](REPORT_SCHEMA.md) for fields and compatibility notes.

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

## Draw the subway map

The subway map needs [Claude Code](https://code.claude.com/docs) on the same computer, signed in. Turn it on
when you start the app:

```powershell
$env:IMPACTLENS_AI = "claude"
.\.venv\Scripts\python.exe -m uvicorn impactlens.web:create_app --factory --workers 1
```

Map a pull request, open **Subway**, and select **Draw the subway map**. It takes one to three minutes and counts
toward your Claude plan. ImpactLens removes API keys from the program's environment, so it does not bill one.

The project's Python files and the change are sent to Claude. The AI can only read files, in a temporary folder that
holds those files. It cannot run anything. Leave this off on a server that other people can reach, because every map
would use your plan.

A map can have up to 40 changed functions. Two maps of the same change can differ, because the AI may word a stop
differently or miss one.

## Run the frontend

Start the API first, then in a second terminal:

```powershell
cd frontend
npm ci --cache .npm-cache
npm run dev
```

Open the local URL printed by Vite. The frontend sends analysis requests to the API through the development proxy.

Results open on the map. When other code uses the change, it shows that code between the change and its tests. **Tests** shows only the test files, including those that only load the changed file. Select a changed file or function to see its map, and select a box to see the lines of code behind its connection. Drag to move the map, and hold Ctrl and scroll to zoom. **List** shows the same results as text, with affected routes and every call path.

Public GitHub analyses link to source at the exact analyzed commit. Local working-tree results show file locations without claiming a committed target snapshot.

To preview the built app with one server, build the frontend with `npm run build`, then run `python -m uvicorn impactlens.web:create_app --factory --workers 1` from the project folder. Outside a source checkout, set `IMPACTLENS_FRONTEND_DIST` to the built `frontend/dist` folder. Open `http://127.0.0.1:8000`. The built frontend and API share the same address; this command reports a clear error if the frontend has not been built. Keep one worker until a deployment host and shared capacity limit are chosen.

The [demo site](https://jasonorjasor.github.io/ImpactLens/) in `frontend/demo` shows saved reports for three public pull requests, so it needs no server. Run it with `npm run demo`. To refresh the saved reports, run `python frontend/demo/build_reports.py` from the project folder.
