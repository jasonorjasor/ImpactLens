"""Ask an AI which test files a change will break, with and without ImpactLens's list.

python -m benchmarks.mutation.ai_contest                      show the prompt for one change
python -m benchmarks.mutation.ai_contest --with-impactlens    the same, with ImpactLens's list
python -m benchmarks.mutation.ai_contest ask --limit 10       ask about 10 changes and save the answers
python -m benchmarks.mutation.ai_contest score --limit 10     compare with file names and ImpactLens

`ask` runs Claude Code with the account it is signed in to, so it counts toward that plan's limits.
Saved answers are never asked again. After changing the prompt, delete ai_answers.json first.
Without --set, everything uses the first set, which is for practice. The third set is for the real run.
"""
import argparse
import json
import os
import statistics
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from benchmarks.mutation.score import load_cases, rank_by_name, score

PRACTICE_SET = Path(__file__).parent
MODEL = "claude-haiku-5-5"
ANSWER = {
    "type": "object", "properties": {"files": {"type": "array", "items": {"type": "string"}}},
    "required": ["files"], "additionalProperties": False,
}
MEASURES = ("mutations_where_the_first_suggestion_fails", "mutations_with_a_failing_file_in_top_5",
            "mutations_with_every_failing_file_in_top_5")


class NoAnswer(Exception):
    """The question never reached the AI, for example because the plan's limit was reached."""


def build_prompt(case, suggestions=None):
    """Return the text to send to the AI for one change.

    case["patch"]       the change, as a diff
    case["path"]        the file that changed
    case["test_files"]  every test file the AI may choose from
    suggestions         None, or ImpactLens's list, best first: [{"path": ..., "reason": "call" or "import"}, ...]

    Never use case["failing_files"], case["covering_files"], or case["kind"]: they give away the answer.
    """
    files = "\n".join(case["test_files"])
    hint = ""
    if suggestions is not None:
        listed = "\n".join(f"{item['path']} ({item['reason']})" for item in suggestions)
        hint = f"""A tool called ImpactLens read the code without running it. It suggests these test files, best guess first.
"call" means a test calls the changed code, directly or through other functions.
"import" means the test file only loads the changed file, directly or through other files.
The tool can be wrong.

{listed}

"""
    return f"""This change was made to {case["path"]}:

{case["patch"]}

{hint}Which of the test files below are most likely to fail because of this change?
Pick five files.
Put the one you are most sure about first.
Only choose files from this list:

{files}
"""


def questions(cases, runs):
    """Every question by its id: with and without ImpactLens's list, `runs` times per change."""
    return {
        f"{MODEL}_{'helped' if helped else 'alone'}_{run}_{case['id']}": (helped, run, case)
        for run in range(1, runs + 1) for case in cases for helped in (False, True)
    }


def ask(prompt, folder):
    """Ask once from an empty folder, with no tools, so the AI cannot look up the answer on this computer."""
    # Without these settings, Claude Code uses the signed-in plan and never a paid API key.
    env = {name: value for name, value in os.environ.items() if not name.startswith(("ANTHROPIC_", "CLAUDE"))}
    done = subprocess.run(
        ["claude", "-p", "--model", MODEL, "--effort", "medium", "--tools", "", "--safe-mode", "--strict-mcp-config",
         "--no-session-persistence", "--system-prompt", "Answer the question.", "--output-format", "json",
         "--json-schema", json.dumps(ANSWER)],
        input=prompt, capture_output=True, text=True, encoding="utf-8", cwd=folder, env=env, timeout=300,
    )
    try:
        return read_result(json.loads(done.stdout))
    except ValueError:
        raise NoAnswer(done.stdout or done.stderr) from None


def read_result(result):
    """The AI's first five files. A refusal or an answer in the wrong shape has no files, which scores as a miss."""
    missed = result.get("stop_reason") == "refusal" or result["subtype"] == "error_max_structured_output_retries"
    if result["is_error"] and not missed:
        raise NoAnswer(result.get("result") or result["subtype"])
    files = [] if missed else (result.get("structured_output") or {}).get("files", [])
    return {"files": files[:5], "price": result["total_cost_usd"], "seconds": result["duration_ms"] / 1000}


def _load(saved):
    return json.loads(saved.read_text(encoding="utf-8")) if saved.exists() else {}


def ask_all(cases, suggested, saved, runs, at_once=3):
    """Ask every question that has no saved answer yet. Each answer is saved as it arrives."""
    answers = _load(saved)
    waiting = {name: item for name, item in questions(cases, runs).items() if name not in answers}
    print(f"Asking {len(waiting)} questions, {at_once} at a time.")
    problem = None
    with tempfile.TemporaryDirectory() as folder, ThreadPoolExecutor(at_once) as pool:
        jobs = {pool.submit(ask, build_prompt(case, suggested[case["id"]] if helped else None), folder): name
                for name, (helped, _, case) in waiting.items()}
        for job in as_completed(jobs):
            if job.cancelled():
                continue
            try:
                answers[jobs[job]] = job.result()
            except (NoAnswer, subprocess.TimeoutExpired) as reason:
                problem = problem or reason
                for other in jobs:
                    other.cancel()
                continue
            saved.write_text(json.dumps(answers, indent=1, sort_keys=True) + "\n", encoding="utf-8")
    if problem:
        raise SystemExit(f"Stopped: {problem}\nThe answers so far are saved. Run the same command again to ask the rest.")


def count(cases, picks):
    """How many changes pass each measure, given the files picked for each change, in order."""
    result = score([{"P": picks[case["id"]], "F": set(case["failing_files"]), "suite_broken": False} for case in cases])
    return tuple(result[measure]["hit"] for measure in MEASURES)


def totals(cases, answers, helped, runs):
    """The three counts for each run, with or without ImpactLens's list."""
    chosen = {(run, case["id"]): answers[name]["files"]
              for name, (had_list, run, case) in questions(cases, runs).items() if had_list == helped}
    return [count(cases, {case["id"]: chosen[run, case["id"]] for case in cases}) for run in range(1, runs + 1)]


def show_scores(cases, answers, suggested, runs):
    missing = [name for name in questions(cases, runs) if name not in answers]
    if missing:
        raise SystemExit(f"{len(missing)} questions have no answer yet, so nothing is scored.")
    possible = sum(len(case["failing_files"]) <= 5 for case in cases)
    print(f"{len(cases)} changes, runs per change: {runs}. A range is the lowest and highest run. Third column: at most {possible}.")
    print("| Method | First pick fails | A failing file in the top 5 | Every failing file in the top 5 | API price | Seconds per answer |")
    print("| --- | ---: | ---: | ---: | ---: | ---: |")
    names = count(cases, {case["id"]: rank_by_name(case["path"], case["test_files"]) for case in cases})
    tool = count(cases, {case["id"]: [item["path"] for item in suggested[case["id"]]] for case in cases})
    print("| File names only |", " | ".join(map(str, names)), "| none | |")
    print("| ImpactLens |", " | ".join(map(str, tool)), "| none | |")
    for helped in (False, True):
        columns = zip(*totals(cases, answers, helped, runs))
        ranges = [str(min(hits)) if min(hits) == max(hits) else f"{min(hits)} to {max(hits)}" for hits in columns]
        used = [answers[name] for name, asked in questions(cases, runs).items() if asked[0] == helped]
        price, seconds = sum(item["price"] for item in used), statistics.median(item["seconds"] for item in used)
        print(f"| {MODEL}{' + ImpactLens' if helped else ''} |", " | ".join(ranges), f"| ${price:.2f} | {seconds:.0f} |")
    unread = sum(not answers[name]["files"] for name in questions(cases, runs))
    print(f"\nAnswers without any files, counted as misses: {unread}")


def spread(cases, limit):
    """`limit` changes taken evenly from the whole set, so a small trial covers several projects."""
    return cases if not limit or limit >= len(cases) else [cases[len(cases) * step // limit] for step in range(limit)]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", nargs="?", default="prompt", choices=["prompt", "ask", "score"])
    parser.add_argument("--set", type=Path, default=PRACTICE_SET, dest="set_dir")
    parser.add_argument("--runs", type=int, default=3, help="How many times to ask each question")
    parser.add_argument("--limit", type=int, help="Use only this many changes")
    parser.add_argument("--case", default="pydantic-settings-10", help="The change to show the prompt for")
    parser.add_argument("--with-impactlens", action="store_true")
    args = parser.parse_args()

    cases = [case for case in load_cases(args.set_dir) if case["failing_files"] and not case["suite_broken"]]
    results = json.loads((args.set_dir / "results.json").read_text(encoding="utf-8"))["mutations"]
    suggested = {item["id"]: item["suggested"] for item in results}
    saved = args.set_dir / "ai_answers.json"

    if args.action == "prompt":
        case = next((case for case in cases if case["id"] == args.case), None)
        if case is None:
            parser.error(f"{args.case} is not a scored change in this set")
        print(build_prompt(case, suggested[case["id"]] if args.with_impactlens else None))
        print("--- Not part of the prompt. The files that failed:", ", ".join(case["failing_files"]))
    elif args.action == "ask":
        ask_all(spread(cases, args.limit), suggested, saved, args.runs)
    else:
        show_scores(spread(cases, args.limit), _load(saved), suggested, args.runs)


if __name__ == "__main__":
    main()
