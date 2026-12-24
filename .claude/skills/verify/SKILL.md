---
name: verify
description: Prove an ImpactLens change works by running the lint rules, all tests, and the real app against commits with known answers. Use after changing code in impactlens/, frontend/, or tests/, and before saying a change is done or ready to commit.
---

# Verify ImpactLens

## 1. Run every check

From the repository root:

```
node .claude/skills/verify/verify.mjs
```

It takes one to two minutes, longer on a busy computer, and needs internet access. To repeat one part while fixing something, add its name: `lint`, `python`, `frontend`, or `app`. Finish with a full run.

`app` builds the frontend, starts the server on a free port, and sends it three comparisons from `DEMO.md`'s repository:

| Comparison | Right answer |
| --- | --- |
| A real code change | 7 changed functions, 3 caller paths, `tests/test_api.py` first |
| A docs-only change | Nothing changed, no tests suggested |
| An unknown commit | Refused with a 400 error |

## 2. Look at what the checks cannot see

- **Frontend change:** start the app as in the README, open it in a browser, and use the screen you changed. Follow `frontend/tests/README.md`.
- **Analyzer change:** follow steps 1, 4, and 5 of "Change workflow" in `AGENTS.md`. The three comparisons above are a smoke test, not a measure of accuracy.
- **Bug fix:** show the new test failing without the fix and passing with it.

## 3. Report

Give the PASS and FAIL lines as printed, what you looked at by hand, and anything you did not check.

## Rules

- Never make a check pass by weakening a test or changing an expected number. If a right answer above has really changed, show the project owner the old and new reports and ask first.
- Never score a frozen benchmark set as part of verifying. A held-out set is only a fair test the first time.
- If `app` fails because GitHub is unreachable, report it as not checked, not as passed.
- `PermissionError` on `pytest-of-<user>` comes from running pytest directly: an old temp folder is locked. Use the script, or pass pytest `--basetemp` with a new folder.
