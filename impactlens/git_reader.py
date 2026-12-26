"""Run Git commands against a repository and report their failures."""

import re
import subprocess
from contextlib import suppress

from .git_process import GitDiskLimitExceeded, run_git_command
from .repository_loader import RepositoryLoadError
from .request_budget import check_deadline, command_timeout

GIT_TIMEOUT_SECONDS = 60


class AnalysisTimeoutError(RuntimeError):
    pass


class AnalysisGitError(RuntimeError):
    def __init__(self, operation, returncode=None, stderr=None, *, message=None):
        super().__init__(message or (
            "Git could not read the repository during analysis. "
            "Try again. If it keeps failing, report the problem."
        ))
        self.operation = operation
        self.returncode = returncode
        detail = (stderr[:2000].decode("utf-8", errors="replace")
                  if isinstance(stderr, bytes) else str(stderr or "")[:2000])
        self.diagnostic_stderr = " ".join(
            "".join(character if character.isprintable() else " " for character in detail).split()
        )
        if stderr and len(stderr) > 2000:
            self.diagnostic_stderr += " [truncated]"


def run_git(repository, *arguments, binary=False, input_data=None):
    operation = arguments[0] if arguments else "unknown"
    # Otherwise diff and ls-files escape non-English file names, and fetch leaves out files of commits it already has.
    options = {"diff": ["-c", "core.quotePath=false"], "ls-files": ["-c", "core.quotePath=false"],
               "fetch": ["-c", "fetch.negotiationAlgorithm=noop"]}.get(operation, [])
    try:
        result = run_git_command(
            ["git", "-C", str(repository), *options, *arguments],
            input_data=input_data,
            timeout=command_timeout(GIT_TIMEOUT_SECONDS),
        )
    except GitDiskLimitExceeded as error:
        raise RepositoryLoadError(str(error)) from error
    except subprocess.TimeoutExpired as error:
        check_deadline()
        raise AnalysisTimeoutError("Analysis Git command timed out") from error
    except subprocess.CalledProcessError as error:
        check_deadline()
        raise AnalysisGitError(operation, error.returncode, error.stderr) from error
    except OSError as error:
        check_deadline()
        message = "Git is required to analyze a repository." if isinstance(error, FileNotFoundError) else None
        raise AnalysisGitError(operation, stderr=str(error), message=message) from error
    check_deadline()
    if binary:
        return result.stdout
    return result.stdout.decode("utf-8", errors="surrogateescape")


def resolve_commit(repository, revision):
    commit = run_git(repository, "rev-parse", "--verify", "--end-of-options", f"{revision}^{{commit}}").strip()
    if not re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}", commit):
        raise ValueError("Git returned an invalid commit ID")
    return commit


def fetch_missing_files(repository, commit, object_ids):
    """Download the given files of a commit in one request when a partial clone does not have them yet.

    Git would otherwise download each file separately as it is read, and still does if this request fails.
    """
    listing = run_git(repository, "rev-list", "--objects", "--no-walk", "--missing=print", commit, binary=True)
    missing = {line[1:] for line in listing.splitlines() if line.startswith(b"?")}.intersection(object_ids)
    if missing:
        with suppress(AnalysisGitError):
            run_git(repository, "fetch", "--no-tags", "--no-write-fetch-head", "--recurse-submodules=no",
                    "--filter=blob:none", "--stdin", "origin", input_data=b"\n".join(sorted(missing)) + b"\n")
