"""Record which test files cover and which fail for each frozen mutation.

python -m benchmarks.mutation.groundtruth CHECKOUTS_DIR --python PROJECT=PYTHON [...]
Each PYTHON is an environment with the project's requirements from projects.json.
This step runs the projects' own tests and never calls ImpactLens.
"""
import argparse
import ast
import json
import os
import re
import subprocess
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).parent
RESULT = re.compile(r"^(?:FAILED|ERROR) ([^\s:]+\.py)")


def _pytest(python, checkout, project, *extra, env=None, timeout=900):
    command = [python, "-m", "pytest", "-q", "-p", "no:cacheprovider", "-p", "no:randomly", "-o", "addopts=",
               *project["tests"], *project["pytest_args"], *extra]
    return subprocess.run(command, cwd=checkout, capture_output=True, text=True, timeout=timeout, env=env)


def _function_lines(checkout, path, line):
    tree = ast.parse((checkout / path).read_text(encoding="utf-8"))
    function = next(node for node in ast.walk(tree)
                    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.lineno == line)
    return set(range(function.body[0].lineno, function.end_lineno + 1))


def coverage_by_line(python, checkout, project, wanted):
    """Coverage contexts for the wanted lines only ({path: [line, ...]}); reading every line of a
    large suite's coverage can exhaust memory."""
    with tempfile.TemporaryDirectory() as directory:
        data_file = Path(directory) / ".coverage"
        env = {**os.environ, "COVERAGE_FILE": str(data_file)}
        result = _pytest(python, checkout, project, f"--cov={project['source']}", "--cov-context=test",
                         "--cov-report=", "--cov-fail-under=0", env=env)
        if result.returncode != 0:
            raise SystemExit(f"{project['id']} baseline suite failed:\n{result.stdout[-2000:]}")
        wanted_file = Path(directory) / "wanted.json"
        wanted_file.write_text(json.dumps({
            str(checkout / path): sorted(lines) for path, lines in wanted.items()}), encoding="utf-8")
        script = (
            "import json, sys\nfrom coverage import CoverageData\n"
            "data = CoverageData(sys.argv[1]); data.read()\n"
            "wanted = json.load(open(sys.argv[2]))\nout = {}\n"
            "for path in data.measured_files():\n"
            "    lines = set(wanted.get(path, ()))\n"
            "    if lines:\n"
            "        by_line = data.contexts_by_lineno(path)\n"
            "        out[path] = {str(line): sorted(by_line.get(line, ())) for line in lines}\n"
            "print(json.dumps(out))\n"
        )
        output = subprocess.run([python, "-c", script, str(data_file), str(wanted_file)],
                                capture_output=True, text=True, check=True)
    root = str(checkout.resolve()) + os.sep
    return {path.removeprefix(root).replace(os.sep, "/"): lines for path, lines in json.loads(output.stdout).items()}


def context_file(context, modules):
    """Map a coverage context to its test file.

    pytest-cov labels contexts "tests/test_x.py::test_a|run"; a project's own
    dynamic_context = "test_function" labels them "tests.test_x.test_a".
    """
    if "::" in context:
        return context.split("::")[0]
    parts = context.split(".")
    for end in range(len(parts) - 1, 0, -1):
        path = modules.get(".".join(parts[:end]))
        if path:
            return path
    return None


def test_files(python, checkout, project):
    result = _pytest(python, checkout, project, "--collect-only")
    return sorted({line.split("::")[0] for line in result.stdout.splitlines() if "::" in line})


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("checkouts", type=Path)
    parser.add_argument("--set", type=Path, default=HERE, dest="set_dir",
                        help="Folder with projects.json and manifest.json (default: the first set)")
    parser.add_argument("--python", action="append", required=True, metavar="PROJECT=PYTHON")
    parser.add_argument("--output", type=Path, default=None)
    parser.add_argument("--resume", action="store_true", help="Keep projects already recorded in the output")
    args = parser.parse_args()
    args.output = args.output or args.set_dir / "groundtruth.json"
    pythons = dict(item.split("=", 1) for item in args.python)
    config = json.loads((args.set_dir / "projects.json").read_text(encoding="utf-8"))
    manifest = json.loads((args.set_dir / "manifest.json").read_text(encoding="utf-8"))["mutations"]
    results = {"projects": {}, "mutations": []}
    if args.resume and args.output.exists():
        results = json.loads(args.output.read_text(encoding="utf-8"))

    for project in config["projects"]:
        if project["id"] in results["projects"]:
            print(f"{project['id']}: already recorded", flush=True)
            continue
        checkout = (args.checkouts / project["id"]).resolve()
        python = pythons[project["id"]]
        head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=checkout,
                              capture_output=True, text=True, check=True).stdout.strip()
        if head != project["commit"]:
            raise SystemExit(f"{checkout} is at {head}, expected pinned commit {project['commit']}")
        if subprocess.run(["git", "status", "--porcelain", "--untracked-files=no"], cwd=checkout,
                          capture_output=True, text=True, check=True).stdout:
            raise SystemExit(f"{checkout} has uncommitted changes")
        targets = [item for item in manifest if item["project"] == project["id"]]
        bodies = {item["id"]: _function_lines(checkout, item["path"], item["line"]) for item in targets}
        wanted = {}
        for item in targets:
            wanted.setdefault(item["path"], set()).update(bodies[item["id"]])
        started = time.monotonic()
        lines = coverage_by_line(python, checkout, project, wanted)
        # A mutation can make a test wait forever; such a run counts as a broken suite.
        limit = max(120, 5 * (time.monotonic() - started))
        files = test_files(python, checkout, project)
        modules = {path.removesuffix(".py").replace("/", "."): path for path in files}
        recorded = []

        for mutation in targets:
            body = bodies[mutation["id"]]
            covering = sorted({path for line, contexts in lines.get(mutation["path"], {}).items()
                               if int(line) in body
                               for context in contexts if context and (path := context_file(context, modules))})
            subprocess.run(["git", "apply", "-"], cwd=checkout, input=mutation["patch"], text=True, check=True)
            try:
                run = _pytest(python, checkout, project, "-rfE", "--tb=no", timeout=limit)
                exit_code, output = run.returncode, run.stdout
            except subprocess.TimeoutExpired:
                exit_code, output = "timeout", ""
            finally:
                subprocess.run(["git", "checkout", "--", "."], cwd=checkout, check=True)
            failing = sorted({match.group(1) for line in output.splitlines() if (match := RESULT.match(line))})
            recorded.append({
                "id": mutation["id"], "covering_files": covering, "failing_files": failing,
                "pytest_exit": exit_code, "suite_broken": exit_code not in (0, 1),
            })
            print(f"{mutation['id']}: {len(covering)} covering, {len(failing)} failing, exit {exit_code}", flush=True)

        results["projects"][project["id"]] = {"test_files": files}
        results["mutations"].extend(recorded)
        args.output.write_text(json.dumps(results, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
