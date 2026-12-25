# ImpactLens

**You changed one Python function. What else uses it, and which test should you run first?**

ImpactLens reads the change and draws a map: the changed function on the left, the code that
uses it in the middle, and the tests that reach it on the right. Select any box to see the
line of code behind its connection.

[![ImpactLens sorts 18 test files around a one-line change, then moves in on the test to run first and the line that calls the change](docs/demo/impactlens-loop.webp)](https://www.youtube.com/watch?v=afL2LTuP2Ws)

**[Try the live demo](https://jasonorjasor.github.io/ImpactLens/)** with three real pull requests, nothing to install, or **[watch the 46-second video](https://www.youtube.com/watch?v=afL2LTuP2Ws)**.

In a small project, just run every test.

## How to read the map

![The map for a one-line change: the changed function on the left, six functions in three files that use it in the middle, and four test files on the right](docs/demo/code-map.svg)

- **Blue box**: the code that changed.
- **Middle**: the code that uses it, grouped by file. Each arrow leads from a function to one that calls it.
- **Right**: the test files that reach the change, or that the change edits. **Yellow** is the one to run first.
- **"14 test files only load this file"**: a weaker link, kept so a missed call does not hide a test. Select it to open **Tests**, the view in the video, where the closest tests sit nearest the change.

Code with no arrow to a test may still be tested. ImpactLens does not yet follow some calls, such as methods on pytest fixtures.

## The subway map

The demo opens on a simpler picture for people who do not read code. Each line runs from the
change to something a person does, such as "Log in", and every stop has a name in everyday words.

An AI finds and names the stops, so this view is off by default. ImpactLens looks up every
connection in the code and leaves out any it cannot find. It cannot tell when the AI missed one or
chose a wrong name. Nobody new to the project has tried it yet.

[How to turn it on](docs/USAGE.md#draw-the-subway-map)

## Try it on your own code

You need Git, Python 3.11 or newer, and Node.js. From a clone of this repository:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install .
cd frontend
npm ci
npm run build
cd ..
.\.venv\Scripts\python.exe -m uvicorn impactlens.web:create_app --factory --workers 1
```

Open `http://127.0.0.1:8000` and paste a public GitHub pull request link. On Linux or macOS, use `.venv/bin/python`.

For text output, compare two commits of a local or public repository:

```powershell
.\.venv\Scripts\impactlens.exe PATH_OR_GITHUB_URL BASE_COMMIT TARGET_COMMIT
```

[All commands, options, and the API](docs/USAGE.md)

## Run it on every pull request

This GitHub Action writes a summary on the job page. It needs no secrets or write
permissions, and it never runs the pull request's code.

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

For routine use, replace `master` with a reviewed commit SHA.

## How well it works

The benchmark breaks one function on purpose, runs the tests to see which fail, and checks
whether ImpactLens suggested them. The newest set makes small, realistic slips, such as `<`
becoming `<=`, in ten outside projects. The slips, the answers, and the scoring rules were
fixed before ImpactLens ran on them, once.

The simple rule to beat reads no code at all: if `gzip.py` changed, run `test_gzip.py` first.

| Of the 96 changes that broke a test | First pick fails | A failing file in the top 5 | Every failing file in the top 5 |
| --- | ---: | ---: | ---: |
| File names only | 47 | 61 | 32 |
| ImpactLens | 55 | 74 | 44 |
| A small AI model (Claude Haiku 5.5) | 64 to 67 | 89 to 91 | 55 to 58 |
| The same AI with ImpactLens's list | 68 to 72 | 88 to 92 | 55 to 58 |

- **It beats file names, but a small AI model beats it.** The AI saw only the change and the
  names of the test files, and was asked three times. ImpactLens's list did not help it in the
  last column. The most anyone could score there is 78, because 18 changes broke more than
  five files.
- **It usually lists the right files, but often too low.** It listed 306 of the 329 failing
  results; the 23 it missed are all in one project.
- **It also suggests files you do not need**: half of the lists have 23 files or more, so read
  the list as ranked, not minimal.

On an earlier, easier set of 25 changes, ImpactLens and file names alone tied: both had a
failing file in the top five for 23.

An AI that can read the code also finds more connections. For four pull requests, we listed
the 66 places that use the changed function, directly or one step further out. ImpactLens found
31 of them, including all 18 direct calls. Claude Haiku 5.5 found all 66. Neither named a place
that does not use the change.

**If you already use an AI that can read your code, ask it.** ImpactLens draws the connections as a
map, and only the subway map needs an AI account. Whether the map is easier to understand has not been tested.

[Benchmark details](benchmarks/mutation/set3/README.md) and [the comparison of connections](benchmarks/evidence/README.md)

## What it can miss

ImpactLens reads source code without running it.

- A link is a possible effect, not proof that a test will fail. An empty map does not prove a change is safe.
- It follows changes inside functions and methods. A change to a constant, an import, or a class field is listed without its lines.
- It does not follow calls chosen while the program runs, such as `getattr`, or methods on pytest fixtures and objects stored at module level.
- It reads Python only, not JavaScript, configuration, or database changes.

[The full list](docs/LIMITATIONS.md)

## Learn more

- Held-out benchmarks: [third](benchmarks/mutation/set3/README.md), [second](benchmarks/mutation/set2/README.md), and [first](benchmarks/mutation/README.md)
- [Real-PR casebook](benchmarks/PR_REVIEW.md): findings and limitations on nine frozen pull requests
- [Hand-reviewed examples](benchmarks/ACCURACY.md), including a known missed dependency
- [Repeatable demo walkthrough](DEMO.md) and [usability checkpoint](docs/usability/README.md)
- [Docker deployment notes](DEPLOYMENT.md) and [report schema](docs/REPORT_SCHEMA.md)
- [Decision log](docs/decisions.md): why the project works the way it does

## Work on ImpactLens

```powershell
.\.venv\Scripts\python.exe -m pip install ".[test]"
.\.venv\Scripts\python.exe -m ruff check
.\.venv\Scripts\python.exe -m pytest -q
```

Run `npm test` in `frontend/` for the web app. CI runs all of these.

The Python code is the `impactlens` package:

- `impactlens/analyzer.py` runs the analysis for a repository or a set of source files.
- `impactlens/domain.py` defines the words the code and the map share: symbols, versions, and links.
- `impactlens/parsing.py` reads source into symbols, calls, and imports; `impactlens/scopes.py` decides which names a scope binds.
- `impactlens/resolution.py` turns imports and calls into the functions they refer to; `impactlens/graph.py` follows callers, imports, and conftest fixtures.
- `impactlens/pytest_facts.py` decides which symbols are tests and which functions are fixtures.
- `impactlens/fastapi_analysis.py` adds FastAPI routes and `Depends()` dependencies.
- `impactlens/git_analyzer.py` compares two versions and builds the report. `impactlens/git_reader.py` runs Git, `impactlens/changes.py` finds the changed lines and functions, and `impactlens/suggestions.py` ranks the test files.
- `impactlens/subway_ai.py` asks Claude what uses a change; `impactlens/subway.py` checks the answer against the code.
- `impactlens/cli.py` is the `impactlens` command; `cli.py` at the top level runs it from a source checkout.
- `impactlens/github_summary.py` formats a report for pull request job summaries; `action.yml` runs it in GitHub Actions.
- `impactlens/repository_loader.py`, `impactlens/git_process.py`, and `impactlens/request_budget.py` load repositories and enforce size and time limits.
- `impactlens/api.py` exposes the analyzer through FastAPI; `impactlens/web.py` serves the built frontend with it.
- `video/` draws the demo video from the app's own map code.
- `frontend/` contains the React interface, `tests/` the tests, `benchmarks/` the accuracy and performance checks, and `examples/` small repositories used by the tests.
