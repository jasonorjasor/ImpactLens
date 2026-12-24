# Second held-out mutation set

Same method as [the first set](../README.md), with new projects and a new seed,
frozen before the milestone 2 suggestions were run on any of it. Until December 23,
2026 it was only used to score. The matching-name tie-break came from looking at this
set, so it cannot confirm that change, and it is no longer held out for ranking.

- Manifest SHA-256: `55ff4c6bf1ab31ec90c362e29e63d35ac568f968b425cbff9eb8a266b44e40cc`,
  committed in `e128da4` before ground truth (`557abff`) and before scoring.
- Projects, pinned commits, and exclusions: `projects.json`. Tests that already
  failed on the unmodified commits were excluded before mutations were chosen:
  two Starlette permission tests (they cannot pass when run as root) and
  `tests/test_semantic_version.py` in pydantic-extra-types (an incompatible
  `semver` release).

| Project | Commit | Test files | Mutations |
| --- | --- | ---: | ---: |
| [Starlette](https://github.com/encode/starlette) | `3b1f01e` | 31 | 10 |
| [python-multipart](https://github.com/Kludex/python-multipart) | `55054bf` | 3 | 10 |
| [pydantic-extra-types](https://github.com/pydantic/pydantic-extra-types) | `c701dff` | 38 | 10 |

Mutations: 12 raise at entry, 13 return at entry, 5 negated conditions. One
Starlette mutation (`WebSocket.accept` returning early) made a test wait forever
and is recorded as a broken suite; it counts toward coverage scores only. Four
other mutations broke no test.

## Results — December 13, 2026

Counts are (mutation, test file) pairs. "Caught" means at least one suggested
file actually fails; "top 5" means one of the first five suggestions fails.

| Version | Failing (mutation, test file) results found | Mutations caught | Caught in top 5 | Suggestions that cover the changed code |
| --- | ---: | ---: | ---: | ---: |
| Before milestone 2 (`a0e3e3a`, call tracing only) | 1 / 40 | 1 / 25 | 1 / 25 | 1 / 1 |
| Milestone 2 (ranked calls and imports) | 40 / 40 | 25 / 25 | 23 / 25 | 58 / 314 |

By project, with milestone 2:

| Project | Caught in top 5 | Average files suggested | Rank of the first failing file |
| --- | ---: | ---: | --- |
| Starlette | 7 / 9 | 22.4 of 31 | 1, 1, 1, 1, 2, 2, 2, 10, 11 |
| python-multipart | 7 / 7 | 3 of 3 | 1, 1, 2, 2, 3, 3, 3 |
| pydantic-extra-types | 9 / 9 | 6.0 of 38 | 1, 1, 1, 1, 1, 1, 1, 1, 2 |

Read with care:

- python-multipart has three test files, so any suggestion list puts a failing
  file in the top five there. Without it, 16 of 18 mutations were caught in the
  top five.
- Call tracing alone still finds almost nothing (1 of 40 failing files). The
  gain comes from import-based suggestions, and their ranking: within the import
  group, files that import the changed module directly come first.
- Precision is low: 18% of suggested files run the changed code. In Starlette the
  list covers most of the suite, so it ranks well but narrows little.
- Both top-five misses are Starlette WebSocket and exception-middleware code that
  Starlette's ASGI machinery calls at runtime; no source call connects them to a test.

## Compared with file names — December 23, 2026

The simple rule reads no code. It ranks every test file: first the one named after the
changed file, then names that contain each other, then the rest from A to Z.
Each cell counts the 25 mutations that broke a test.

| Method | First pick fails | A failing file in the top 5 | Every failing file in the top 5 |
| --- | ---: | ---: | ---: |
| File names only | 21 | 23 | 18 |
| ImpactLens, ties from A to Z | 16 | 23 | 20 |
| ImpactLens, matching names break ties | 24 | 24 | 21 |

- **The last row is not held out.** The idea came from this set. On
  [the first set](../README.md) the tie-break changed nothing. It needs a new set.
- File names alone match ImpactLens in the top five and beat it on the first pick, because
  many Starlette test files load the changed file at the same distance and tied from A to Z.
- To reach every failing file, ImpactLens without names needed fewer picks than file names on
  9 mutations, the same on 11, and more on 5. With names, 10, 14, and 1.
- ImpactLens helps most when the names differ. A fault in `trustedhost.py` broke two test
  files: ImpactLens had both in its first 2 picks, and file names needed 13.

## Rerun

```bash
python -m benchmarks.mutation.score CHECKOUTS --set benchmarks/mutation/set2
```
