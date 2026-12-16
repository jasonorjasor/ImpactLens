"""Resolve a public GitHub pull request link to the commits that GitHub's Files changed tab compares."""

import json
import os
import re
import urllib.error
import urllib.request
from urllib.parse import urlparse

from .request_budget import check_deadline, command_timeout


API_ROOT = "https://api.github.com"
API_TIMEOUT_SECONDS = 20
NAME = r"[A-Za-z0-9_.-]+"
PULL_PATH = re.compile(
    rf"^/({NAME})/({NAME})/pull/([1-9][0-9]{{0,9}})(?:/(?:files|commits|checks|changes)(?:/[^/]*)?)?/?$"
)
COMMIT = re.compile(r"^(?:[0-9a-f]{40}|[0-9a-f]{64})$")
EXAMPLE = "https://github.com/owner/repository/pull/123"


class PullRequestError(RuntimeError):
    status_code = 400


class PullRequestNotFound(PullRequestError):
    status_code = 404


class GitHubUnavailable(PullRequestError):
    status_code = 503


def parse_pull_request_url(value):
    """Return (owner, repository, number) for a github.com pull request link, or raise."""
    text = str(value).strip()
    try:
        parsed = urlparse(text)
    except ValueError as error:
        raise PullRequestError(f"Enter a public GitHub pull request link, such as {EXAMPLE}.") from error
    if parsed.scheme.lower() != "https" or parsed.netloc.lower() not in {"github.com", "www.github.com"}:
        raise PullRequestError(f"Enter a public GitHub pull request link, such as {EXAMPLE}.")
    if parsed.username or parsed.password or "@" in parsed.netloc:
        raise PullRequestError("Pull request links cannot include credentials.")
    match = PULL_PATH.fullmatch(parsed.path)
    if not match:
        raise PullRequestError(f"That is not a pull request link. Use the form {EXAMPLE}.")
    owner, repository, number = match.groups()
    if repository.endswith(".git"):
        repository = repository[:-4]
    if not owner or not repository or owner.startswith(".") or repository.startswith("."):
        raise PullRequestError(f"That is not a pull request link. Use the form {EXAMPLE}.")
    return owner, repository, int(number)


def _request_json(url, open_url, token):
    headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "ImpactLens",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(url, headers=headers)
    try:
        with open_url(request, timeout=command_timeout(API_TIMEOUT_SECONDS)) as response:
            body = response.read(5 * 1024 * 1024 + 1)
    except urllib.error.HTTPError as error:
        check_deadline()
        remaining = error.headers.get("x-ratelimit-remaining") if error.headers else None
        if error.code == 404:
            return None
        if error.code in {403, 429} and (remaining == "0" or error.code == 429):
            raise GitHubUnavailable(
                "GitHub's request limit for this server was reached. Try again in a few minutes, "
                "or compare two commits instead."
            ) from error
        if error.code in {401, 403}:
            raise PullRequestNotFound(
                "GitHub refused access to this pull request. ImpactLens supports public repositories only."
            ) from error
        raise GitHubUnavailable(f"GitHub returned an error ({error.code}). Try again shortly.") from error
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        check_deadline()
        raise GitHubUnavailable("Could not reach GitHub to look up the pull request. Try again shortly.") from error
    check_deadline()
    if len(body) > 5 * 1024 * 1024:
        raise GitHubUnavailable("GitHub returned an unexpectedly large response.")
    try:
        return json.loads(body)
    except ValueError as error:
        raise GitHubUnavailable("GitHub returned a response ImpactLens could not read.") from error


def fetch_pull_request(owner, repository, number, *, open_url=urllib.request.urlopen, token=None):
    """Read the pull request from GitHub's REST API. A server-side GITHUB_TOKEN raises the rate limit."""
    token = token if token is not None else os.environ.get("GITHUB_TOKEN")
    data = _request_json(f"{API_ROOT}/repos/{owner}/{repository}/pulls/{number}", open_url, token)
    if data is None:
        raise PullRequestNotFound(
            f"Pull request #{number} was not found in {owner}/{repository}. "
            "Check the link; private repositories are not supported."
        )
    return pull_request_facts(data, number)


def _text(value, limit=300):
    return value[:limit] if isinstance(value, str) else None


def pull_request_facts(data, number):
    """Keep the fields ImpactLens needs, after checking that they have the expected shape."""
    try:
        base, head = data["base"], data["head"]
        base_repository = base["repo"]
        facts = {
            "number": int(data["number"]),
            "title": _text(data.get("title")) or "",
            "html_url": data["html_url"],
            "state": data["state"],
            "merged": bool(data.get("merged")),
            "draft": bool(data.get("draft")),
            "repository": base_repository["full_name"],
            "repository_url": base_repository["html_url"],
            "base_ref": base["ref"],
            "base_sha": base["sha"],
            "head_ref": head["ref"],
            "head_sha": head["sha"],
            "head_repository": (head.get("repo") or {}).get("full_name"),
            "github_changed_files": data.get("changed_files"),
        }
        private = bool(base_repository.get("private"))
    except (KeyError, TypeError, ValueError) as error:
        raise GitHubUnavailable("GitHub returned pull request data in an unexpected format.") from error

    if facts["number"] != number:
        raise GitHubUnavailable("GitHub returned a different pull request than the one requested.")
    if private:
        raise PullRequestError("This repository is private. ImpactLens supports public repositories only.")
    owner_repo = re.fullmatch(rf"({NAME})/({NAME})", str(facts["repository"]))
    if not owner_repo or facts["repository_url"] != f"https://github.com/{facts['repository']}":
        raise GitHubUnavailable("GitHub returned an unexpected repository address.")
    if not (COMMIT.fullmatch(str(facts["base_sha"])) and COMMIT.fullmatch(str(facts["head_sha"]))):
        raise GitHubUnavailable("GitHub returned an unexpected commit ID.")
    if facts["state"] not in {"open", "closed"}:
        raise GitHubUnavailable("GitHub returned an unexpected pull request state.")
    if not isinstance(facts["github_changed_files"], int):
        facts["github_changed_files"] = None
    for key in ("base_ref", "head_ref", "head_repository"):
        facts[key] = _text(facts[key], 255)
    facts["is_fork"] = facts["head_repository"] != facts["repository"]
    return facts


def pull_request_ref(number):
    """GitHub keeps every pull request's head here in the base repository, including heads from forks
    and from forks that were deleted, so ImpactLens never needs to contact the fork."""
    return f"refs/pull/{int(number)}/head"


def merge_base(repository, base_sha, head_sha):
    from .git_analyzer import AnalysisGitError, resolve_commit, run_git

    try:
        commit = run_git(repository, "merge-base", base_sha, head_sha).strip()
    except AnalysisGitError as error:
        if error.returncode == 1:
            raise PullRequestError(
                "The pull request's branch shares no history with its base branch, so there is nothing to compare."
            ) from error
        raise
    return resolve_commit(repository, commit)


def changed_file_count(repository, base, target):
    """Files in the comparison, counted like GitHub's Files changed tab (a rename counts once)."""
    from .git_analyzer import run_git

    output = run_git(repository, "diff", "--name-only", "--find-renames", "-z", base, target, binary=True)
    return sum(1 for path in output.split(b"\0") if path)


def analyze_pull_request(repository, facts, *, import_root=None, detect_import_root=False):
    """Compare the pull request head with its merge base, as GitHub's Files changed tab does."""
    from .git_analyzer import analyze_change

    base = merge_base(repository, facts["base_sha"], facts["head_sha"])
    report = analyze_change(repository, base, facts["head_sha"], import_root=import_root,
                            detect_import_root=detect_import_root)
    report["pull_request"] = {
        **facts,
        "merge_base": base,
        "compared_files": changed_file_count(repository, base, facts["head_sha"]),
    }
    return report
