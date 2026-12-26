"""The web app clones without file contents, so reading an older commit downloads what is missing."""

import subprocess

import pytest

from impactlens.git_analyzer import analyze_commit


def git(repository, *arguments):
    return subprocess.run(["git", "-C", str(repository), *arguments], check=True,
                          capture_output=True, text=True).stdout.strip()


@pytest.fixture
def partial_clone(comparison, tmp_path):
    """A clone of the newer commit, and the older commit whose five files it does not have yet."""
    source, commit = comparison
    older = commit({f"part_{number}.py": f"def value():\n    return {number}\n" for number in range(5)})
    commit({f"part_{number}.py": f"def value():\n    return {number + 100}\n" for number in range(5)})
    git(source, "config", "uploadpack.allowFilter", "true")
    git(source, "config", "uploadpack.allowAnySHA1InWant", "true")
    clone = tmp_path / "clone"
    git(tmp_path, "clone", "-q", "--filter=blob:none", source.as_uri(), str(clone))
    return clone, older


@pytest.fixture
def downloads(monkeypatch, tmp_path):
    """Counts Git's downloads, including the ones Git starts by itself."""
    trace = tmp_path / "trace.txt"

    def count():
        lines = trace.read_text(encoding="utf-8", errors="replace").splitlines() if trace.exists() else []
        return sum("built-in: git fetch" in line for line in lines)

    monkeypatch.setenv("GIT_TRACE", str(trace))
    return count


def function_counts(report):
    assert report["errors"] == []
    return {file["path"]: len(file["functions"]) for file in report["files"]}


ALL_FILES = {f"part_{number}.py": 1 for number in range(5)}


def test_missing_files_are_downloaded_in_one_request(partial_clone, downloads):
    clone, older = partial_clone
    assert function_counts(analyze_commit(clone, older)) == ALL_FILES
    assert downloads() == 1


def test_nothing_is_downloaded_when_every_file_is_present(partial_clone, comparison, downloads):
    clone, _ = partial_clone
    source, _ = comparison
    assert function_counts(analyze_commit(clone, git(clone, "rev-parse", "HEAD"))) == ALL_FILES
    assert function_counts(analyze_commit(source, git(source, "rev-parse", "HEAD~1"))) == ALL_FILES
    assert downloads() == 0


def test_files_are_still_read_when_the_single_request_fails(partial_clone, downloads):
    clone, older = partial_clone
    git(clone, "remote", "rename", "origin", "upstream")
    assert function_counts(analyze_commit(clone, older)) == ALL_FILES
    assert downloads() > 1


def test_files_of_a_commit_the_clone_already_has_arrive_in_one_download(partial_clone, comparison, downloads, tmp_path):
    source, _ = comparison
    # GitHub keeps this index too. With it, a server leaves out files of commits the clone says it has.
    git(source, "repack", "-a", "-d", "-b")
    clone = tmp_path / "without_files"
    git(tmp_path, "clone", "-q", "--no-checkout", "--filter=blob:none", source.as_uri(), str(clone))
    before = downloads()
    report = analyze_commit(clone, git(clone, "rev-parse", "HEAD"))
    assert ALL_FILES.items() <= function_counts(report).items()
    assert downloads() - before == 1
