"""Record which test files fail for each frozen fault, in Docker with no network.

python -m benchmarks.mutation.docker_groundtruth CHECKOUTS_DIR --set SET_DIR [--check-only]
Needs one image per project, named impactlens-SET-PROJECT (see SET_DIR/README.md).
Every fault gets a new container. This step never calls ImpactLens. Results are saved
after each fault, and running it again continues where it stopped.
"""
import argparse
import json
import re
import subprocess
import tempfile
import time
import uuid
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from pathlib import Path

RESULT = re.compile(r"^(?:FAILED|ERROR) ([^\s:]+\.py)", re.MULTILINE)
COLLECTED = re.compile(r"^([^\s:]+\.py)(?:::|: \d)", re.MULTILINE)
PYTEST = ["python", "-m", "pytest", "-p", "no:cacheprovider", "-p", "no:randomly"]
REPORT = ["-rfE", "--tb=no", "--continue-on-collection-errors"]
MEMORY_MB = 1500
AT_ONCE = 5


def failing_files(output):
    return sorted(set(RESULT.findall(output.partition("short test summary info")[2])))


def crashed(exit_code, output):
    """True when pytest itself stopped early, so its list of failures cannot be trusted."""
    return exit_code not in (0, 1) or re.search(r"worker '\w+' crashed", output) is not None


def faulty_source(original, path, patch):
    with tempfile.TemporaryDirectory() as directory:
        file = Path(directory) / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(original)
        subprocess.run(["git", "-c", "core.autocrlf=false", "apply", "-"], cwd=directory,
                       input=patch.encode(), capture_output=True, check=True)
        return file.read_bytes()


def next_faults(order, broke, running, wanted):
    """The faults to start now, in list order. A running fault may break a test, so it holds a place."""
    places = wanted - sum(broke.values()) - len(running)
    return [fault for fault in order if fault not in broke and fault not in running][:max(places, 0)]


def pytest_command(project, *tests):
    plugin = ["-p", "no_shrink"] if "--hypothesis-seed=0" in project["pytest_args"] else []
    return [*PYTEST, *plugin, *tests, *project["pytest_args"]]


class Container:
    def __init__(self, set_name, project):
        self.name = f"impactlens-{set_name}-{project['id']}-{uuid.uuid4().hex[:8]}"
        environment = {"PYTHONHASHSEED": "0", "PYTHONPATH": "/tmp", **project.get("environment", {})}
        self.start = ["docker", "run", "-d", "--rm", "--init", "--network", "none", "--name", self.name,
                      "--cpus", "6" if "-n" in project["pytest_args"] else "2",
                      *(part for item in environment.items() for part in ("-e", "=".join(item))),
                      f"impactlens-{set_name}-{project['id']}", "sleep", "7200"]

    def __enter__(self):
        subprocess.run(self.start, capture_output=True, check=True)
        self.write("/tmp/no_shrink.py", (Path(__file__).parent / "no_shrink.py").read_bytes())
        return self

    def __exit__(self, *_):
        subprocess.run(["docker", "rm", "-f", self.name], capture_output=True)

    def write(self, path, content):
        subprocess.run(["docker", "exec", "-i", self.name, "sh", "-c", 'cat > "$1"', "-", path],
                       input=content, capture_output=True, check=True)

    def run(self, *command, timeout=None):
        try:
            done = subprocess.run(["docker", "exec", self.name, *command], capture_output=True, text=True,
                                  encoding="utf-8", errors="replace", timeout=timeout)
        except subprocess.TimeoutExpired:
            return "timeout", ""
        return done.returncode, done.stdout


def check(set_name, project):
    """Run the unmodified project, which must pass, and measure it."""
    with Container(set_name, project) as container:
        _, collected = container.run(*pytest_command(project, *project["tests"]), "--collect-only", "-qqq")
        started = time.monotonic()
        code, output = container.run(*pytest_command(project, *project["tests"]), *REPORT, timeout=400)
        seconds = round(time.monotonic() - started)
        _, peak = container.run("cat", "/sys/fs/cgroup/memory.peak")
    if code != 0:
        raise SystemExit(f"{project['id']} fails before any fault: exit {code}, {failing_files(output)}")
    return {"test_files": sorted(set(COLLECTED.findall(collected))), "seconds": seconds,
            "memory_mb": int(peak) // 2**20 + 1}


def record(set_name, project, fault, source, seconds):
    """Run every test, then only the files that failed. A file counts when it fails both times."""
    with Container(set_name, project) as container:
        container.write(fault["path"], source)
        code, output = container.run(*pytest_command(project, *project["tests"]), *REPORT, timeout=max(120, 4 * seconds))
        first, again = failing_files(output), []
        broken = crashed(code, output)
        if first and not broken:
            repeat, output = container.run(*pytest_command(project, *first), *REPORT, timeout=max(120, 4 * seconds))
            again, broken = failing_files(output), crashed(repeat, output)
    return {"id": fault["id"], "failing_files": [path for path in first if path in again] if not broken else [],
            "failed_once": sorted(set(first) ^ set(again)) if not broken else [],
            "pytest_exit": code, "suite_broken": broken}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("checkouts", type=Path)
    parser.add_argument("--set", type=Path, required=True, dest="set_dir")
    parser.add_argument("--output", type=Path, default=None)
    parser.add_argument("--check-only", action="store_true", help="Only run the unmodified projects")
    args = parser.parse_args()
    output, name = args.output or args.set_dir / "groundtruth.json", args.set_dir.name
    config = json.loads((args.set_dir / "projects.json").read_text(encoding="utf-8"))
    faults = json.loads((args.set_dir / "manifest.json").read_text(encoding="utf-8"))["mutations"]
    projects = {project["id"]: project for project in config["projects"]}
    results = json.loads(output.read_text(encoding="utf-8")) if output.exists() else {"projects": {}, "mutations": []}
    rows = {row["id"]: row for row in results["mutations"]}
    by_id = {fault["id"]: fault for fault in faults}
    order = {project: [fault["id"] for fault in faults if fault["project"] == project] for project in projects}

    def save():
        results["projects"] = {project: results["projects"][project] for project in projects
                               if project in results["projects"]}
        results["mutations"] = [rows[fault["id"]] for fault in faults if fault["id"] in rows]
        output.write_text(json.dumps(results, indent=2) + "\n", encoding="utf-8", newline="\n")

    def start(pool, fault):
        project = projects[by_id[fault]["project"]]
        original = subprocess.run(["git", "-C", str(args.checkouts / project["id"]), "show",
                                   f"{project['commit']}:{by_id[fault]['path']}"], capture_output=True, check=True).stdout
        source = faulty_source(original, by_id[fault]["path"], by_id[fault]["patch"])
        return pool.submit(record, name, project, by_id[fault], source, results["projects"][project["id"]]["seconds"])

    def finish(row):
        rows[row["id"]] = row
        save()
        print(f"{row['id']}: {len(row['failing_files'])} failing, exit {row['pytest_exit']}"
              f"{', suite broken' if row['suite_broken'] else ''}"
              f"{', failed once: ' + ' '.join(row['failed_once']) if row['failed_once'] else ''}", flush=True)

    with ThreadPoolExecutor(AT_ONCE) as pool:
        waiting = [project for project in projects if project not in results["projects"]]
        for group in [[p for p in waiting if "-n" in projects[p]["pytest_args"]],
                      [p for p in waiting if "-n" not in projects[p]["pytest_args"]]]:
            for project, measured in zip(group, pool.map(lambda p: check(name, projects[p]), group), strict=True):
                results["projects"][project] = measured
                save()
                print(f"{project}: {len(measured['test_files'])} test files, {measured['seconds']}s, "
                      f"{measured['memory_mb']} MB", flush=True)
        if args.check_only:
            return

        size = {project: measured["memory_mb"] for project, measured in results["projects"].items()}
        running, rerun = {}, []
        while True:
            held = {*running.values(), *rerun}
            ready = []
            for project, listed in order.items():
                broke = {fault: bool(rows[fault]["failing_files"]) for fault in listed if fault in rows}
                left = config["scored_per_project"] - sum(broke.values())
                ready.extend((left * results["projects"][project]["seconds"], fault) for fault in
                             next_faults(listed, broke, held.intersection(listed), config["scored_per_project"]))
            for _, fault in sorted(ready, key=lambda item: -item[0]):
                used = sum(size[by_id[other]["project"]] for other in running.values())
                if len(running) < AT_ONCE and used + size[by_id[fault]["project"]] <= MEMORY_MB:
                    running[start(pool, fault)] = fault
            if running:
                for done in wait(running, return_when=FIRST_COMPLETED).done:
                    fault, row = running.pop(done), done.result()
                    if row["suite_broken"]:
                        print(f"{fault}: exit {row['pytest_exit']}, will run again alone", flush=True)
                        rerun.append(fault)
                    else:
                        finish(row)
            elif rerun:
                finish({**start(pool, rerun.pop(0)).result(), "rerun_alone": True})
            else:
                break


if __name__ == "__main__":
    main()
