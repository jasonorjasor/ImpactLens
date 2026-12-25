# Third mutation set

Ten projects not used in the first two sets, with small faults that look like
ordinary slips. The fault list and the record of which tests each fault breaks
were frozen before ImpactLens ran on any of it. It was scored once, on December 24,
2026; the results are below.

## The faults

`subtle.py` chose 20 functions per project at random and made one slip in each:

| Kind | Example |
| --- | --- |
| `boundary` | `<` becomes `<=` |
| `comparison` | `==` becomes `!=`, `is None` becomes `is not None` |
| `off_by_one` | `1` becomes `2` |
| `and_or` | `and` becomes `or` |
| `flag` | `True` becomes `False`, or a `not` is lost |
| `dropped_line` | a call or an update is removed |

Manifest SHA-256: `c1d904bb16114a6042bcfe4ad9f27ce17e5dd2f226b9df2d90b702697c0ae24a`.

The kinds take turns, so no single kind dominates. Nothing in a fault says it was
planted. The first two sets mostly made a function crash or return at once, and
some of their faults contain the words "ImpactLens mutation".

## Rules, written before the list was made

- Record which test files fail for each fault before running ImpactLens on it.
- For each project, score the first 10 faults in list order that make at least
  one test file fail. The rest are spares. A project may end up with fewer.
- Rerun a crash or timeout on its own. If it happens again, record it as a broken
  suite and move to the next fault.
- Added after the list, before any test ran on a fault: a test file counts as
  failing only if it fails twice, once with every test and once when the failing
  files run again. This keeps out tests that fail by chance or because the
  computer was busy. Files that fail only once are listed under `failed_once`.
- Main measure: every failing test file is among the first five suggestions. A
  fault that breaks more than five files is a miss for every method.
- Do not change the list, or tune ranking on it, after seeing a result.
- Added December 24, 2026, before ImpactLens ran on any fault: it runs with the
  web app's settings, so it finds the import root by itself. Its main score
  counts every file it suggests, even one that was not run here and so cannot be
  right. A second row leaves those out, because the other methods only choose
  from the files that ran.

## What the faults broke

`groundtruth.json` lists the failing test files for each fault, recorded on
December 23, 2026. Faults ran in list order until 10 in a project broke a test.

| Project | Faults run | Broke a test (scored) | Broke more than five files |
| --- | ---: | ---: | ---: |
| cyclopts | 12 | 10 | 3 |
| polyfactory | 12 | 10 | 2 |
| dishka | 17 | 10 | 3 |
| cattrs | 12 | 10 | 5 |
| sqlite-utils | 13 | 10 | 0 |
| cleo | 17 | 10 | 0 |
| markdown-it-py | 11 | 10 | 2 |
| hypercorn | 20 | 6 | 1 |
| structlog | 11 | 10 | 0 |
| glom | 10 | 10 | 2 |
| **Total** | **135** | **96** | **18** |

- 96 faults will be scored. hypercorn ran out of faults at 6; many of its faults
  are in code its tests never run.
- 51 of the 96 break one test file, 27 break two to five, and 18 break more. Those
  18 are a miss for every method, so the best possible main score is 78 of 96.
- No file failed only once, and no fault ended as a broken suite.
- The first pass called three cattrs faults broken suites. Two of them were real
  failures, of 16 and 10 files: Hypothesis spent minutes looking for the simplest
  example of each failure and passed the time limit. `no_shrink.py` turns that
  search off. The third was not looked into, because cattrs now reaches its 10
  before it.
- The four projects that use Hypothesis were then recorded again. 55 of 57 faults
  gave the same files as before; the other two were the ones above.
- A separate script repeated 22 faults from the other six projects and found the
  same failing files each time.

## Results: ImpactLens against file names

Each cell counts the 96 faults that broke a test. The last column is the main
measure, and 78 is the most any method can reach there.

| Method | First pick fails | A failing file in the top 5 | Every failing file in the top 5 |
| --- | ---: | ---: | ---: |
| File names only | 47 | 61 | 32 |
| Traced calls only | 31 | 33 | 18 |
| ImpactLens, ties from A to Z | 47 | 72 | 42 |
| **ImpactLens** | **55** | **74** | **44** |
| ImpactLens, only files that ran | 58 | 76 | 46 |

Main measure by project:

| Project | File names only | ImpactLens | Faults |
| --- | ---: | ---: | ---: |
| cyclopts | 2 | 2 | 10 |
| polyfactory | 1 | 2 | 10 |
| dishka | 3 | 3 | 10 |
| cattrs | 0 | 2 | 10 |
| sqlite-utils | 4 | 6 | 10 |
| cleo | 5 | 8 | 10 |
| markdown-it-py | 3 | 3 | 10 |
| hypercorn | 3 | 4 | 6 |
| structlog | 7 | 7 | 10 |
| glom | 4 | 7 | 10 |

- ImpactLens alone gets 15 faults right on the main measure, and file names alone
  get 3. A gap that uneven would come from luck about 1 time in 100. Treat that as
  a guide, because faults in the same project are alike.
- The gain comes from faults that break several files: 6 of 27 against 0 for two to
  five files, and 38 of 51 against 32 for one file.
- The first pick is a weaker win: 55 against 47 is a gap luck could explain.
- Letting a matching file name break a tie was an idea from the second set. Here it
  moved the first pick from 47 to 55 and the main measure from 42 to 44.
- ImpactLens missed 34 faults it could have got right. In all 34, every failing file
  was on its list, but at least one was below fifth place. Of those failing files, 61
  were linked by imports only and 19 by a call.
- It never listed 23 of the 329 failing results. All 23 are in polyfactory.

To repeat the scoring (`results.json` holds every suggestion):

    python -m benchmarks.mutation.score CHECKOUTS --set benchmarks/mutation/set3

## The AI contest: rules, written before any AI saw this set

Does an AI model pick better test files than ImpactLens, and does ImpactLens's
list make the AI better? Four methods answer for the same 96 faults: file names,
ImpactLens, an AI alone, and the same AI with ImpactLens's list.

- Model: `claude-haiku-5-5` at medium effort, asked through Claude Code. It gets the
  change and the names of the test files. It has no tools and starts in an empty
  folder, so it cannot open the project or look up the answers.
- The prompt is `build_prompt` in `../ai_contest.py`. Both versions are the same
  apart from ImpactLens's list and the lines that explain it. Claude Code adds the
  same short text of its own to both.
- The prompt may change after practice on the first set, and not after an answer for
  this set has been seen.
- Each question is asked three times, because answers vary. The table shows the
  lowest and highest run.
- Main measure: every failing file in the top five, as above. The first pick, a
  failing file in the top five, the price the API would charge, and the time per
  answer are also reported.
- Only the first five files count. A file that does not exist or never ran takes a
  place, as it does for ImpactLens. A refusal or an answer in the wrong shape is a
  miss. A question that never reached the AI is asked again.
- The result is published whoever wins.

These projects are public, so a model may have seen their code in training. The
result is about this model with this prompt. An AI that can search the code is a
different test.

    python -m benchmarks.mutation.ai_contest ask --set benchmarks/mutation/set3
    python -m benchmarks.mutation.ai_contest score --set benchmarks/mutation/set3

## Results: the AI contest

Run once on December 24, 2026. Each cell counts the 96 faults, and the last column is
the main measure. A range is the lowest and highest of the AI's three runs.

| Method | First pick fails | A failing file in the top 5 | Every failing file in the top 5 |
| --- | ---: | ---: | ---: |
| File names only | 47 | 61 | 32 |
| ImpactLens | 55 | 74 | 44 |
| **Claude Haiku 5.5** | **64 to 67** | **89 to 91** | **55 to 58** |
| Claude Haiku 5.5 with ImpactLens's list | 68 to 72 | 88 to 92 | 55 to 58 |

- **The AI alone beats ImpactLens on every measure.** Count a fault as right for the
  AI when at least two of its three runs are. Then the AI alone gets 17 faults that
  ImpactLens misses, and ImpactLens gets 5 that the AI misses. A gap that uneven would
  come from luck about 1 time in 60. Treat that as a guide, because faults in the same
  project are alike.
- **ImpactLens's list did not help the AI on the main measure.** With the list it got 4
  faults it had missed, and lost 3. Its first pick improved on 7 faults and got worse on
  1. That is a hint, not proof: luck would do it about 1 time in 14.
- The AI's lead comes from faults that break one file: 48 of 51, against 38 for
  ImpactLens. All methods are weak on faults that break two to five files: of 27,
  ImpactLens gets 6, the AI alone 8, and the AI with the list 9.
- All 576 questions got an answer with five files. Four of the 2,880 files named do
  not exist.
- An answer took about 5 seconds. All 576 would cost about $0.36 through the API.
- The prompt was not changed after practice. The rules were written before the run but
  were not published first, so readers have only this file's word for the order.

`ai_answers.json` holds every answer.

## The projects

| Project | Version | Commit | Test files run |
| --- | --- | --- | ---: |
| [cyclopts](https://github.com/BrianPugh/cyclopts) | 5.9.0 | `c8cb767` | 139 |
| [polyfactory](https://github.com/litestar-org/polyfactory) | 3.5.0 | `3bb1453` | 54 |
| [dishka](https://github.com/reagento/dishka) | 1.6.0 | `322cafb` | 44 |
| [cattrs](https://github.com/python-attrs/cattrs) | 26.2.1 | `150d96f` | 55 |
| [sqlite-utils](https://github.com/simonw/sqlite-utils) | 4.4 | `ede1f8f` | 55 |
| [cleo](https://github.com/python-poetry/cleo) | 2.1.0 | `30df507` | 27 |
| [markdown-it-py](https://github.com/executablebooks/markdown-it-py) | 4.4.0 | `08b742a` | 24 |
| [hypercorn](https://github.com/pgjones/hypercorn) | 0.18.0 | `2ec3e0e` | 22 |
| [structlog](https://github.com/hynek/structlog) | 26.1.0 | `3403c4e` | 17 |
| [glom](https://github.com/mahmoud/glom) | 25.12.0 | `fd70d30` | 16 |

"Version" is the latest tag before the commit; most commits are newer than it.

## How the projects were chosen

By size, number of test files, recent activity, license, and variety, from a
list written by hand. It is not a random sample. How well test file names match
source file names was not looked at, because that could favor one method.

## Left out

- No faults in glom's tests, which sit inside its source folder, or in dishka's
  `_adaptix`, which its own lint settings treat as bundled code.
- cattrs: `test_tomlkit` and `test_tomlkit_converter` fail on the unmodified
  commit with these package versions.
- dishka: tests for each web framework. The project runs them in a separate
  environment per framework, so only its unit and base integration tests run.
- cyclopts: 29 tests the project itself marks as slow.

## Running the tests

`projects.json` holds the commits, test folders, options, and requirements.
`environments/` lists the exact packages installed. Tests run in Docker with no
network. `Dockerfile` expects the project's files as `source.tar`:

    git -C CHECKOUT archive --format=tar HEAD > source.tar
    docker build --build-arg REQUIREMENTS="..." --build-arg PRETEND=VERSION -t impactlens-set3-ID .

For cattrs, also pass `--build-arg NO_COMPILER=immutables`. Then record which test
files each fault breaks:

    python -m benchmarks.mutation.docker_groundtruth CHECKOUTS --set benchmarks/mutation/set3

- Keep each project's own pytest options. cyclopts uses them to skip slow tests.
- Hypothesis picks random inputs, so its seed is fixed. cattrs also uses its own
  fast mode (`FAST=1`). polyfactory also makes random data with no fixed seed, so
  a fault there can break a test on some runs and not others.
- cattrs needs about 820 MB with six workers. With 2 GB for Docker, running all
  ten projects at once made one cattrs run crash and one cyclopts test time out.
  Both passed when run with less going on.
