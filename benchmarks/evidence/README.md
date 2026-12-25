# Can an AI find the same evidence?

ImpactLens shows the line of code behind each connection. This checks whether a small AI
that can read the project does that too. Run on December 24, 2026.

| Places that use the change | In the key | ImpactLens | Claude Haiku 5.5, median of 3 runs |
| --- | ---: | ---: | ---: |
| Calls the changed function directly | 18 | 18 | 18 |
| One step further out | 48 | 13 | 48 |
| **All** | **66** | **31** | **66** |

**The AI found everything ImpactLens found, and more.** Neither named a place that does not
use the change. In one run the AI gave one line number that was off by one. An answer took
10 to 49 seconds.

Most of what ImpactLens missed is a call through an object or a pytest fixture, such as
`user_manager.forgot_password(user)`.

## How it was done

- Four merged pull requests, chosen because ImpactLens's map found code that uses the
  change. This favors ImpactLens. `answers.json` names the commits.
- The key, the rules, and what would count as a loss were written before the AI was asked
  and before ImpactLens's list was compared with the key.
- The key lists each function that calls the changed function (direct), or that calls one of
  those (one step out). It was built from a search of the source code. Several calls in one
  function count once. The line must be inside the call.
- The AI ran through Claude Code at medium effort in a copy of the project. It could only
  read and search files. It was given the change, the changed function's name, and this
  definition, including that calls through objects and fixture values count.
- ImpactLens's list is the first two steps of each call path in its report.

## Limits

- Four changes from two projects, and 48 of the 66 places come from one change.
- The AI may have seen these public projects in training.
- The question told the AI to look for calls that ImpactLens is known to miss.
- An AI assistant wrote the key. A person has not checked it in full.
- The rules were not published before the run.
- It does not test whether a map is easier to understand than a list.

    python -m benchmarks.evidence.compare
