from contextlib import contextmanager
import io
import subprocess
import urllib.error

import pytest
from fastapi.testclient import TestClient

from impactlens import api
from impactlens.github_pr import (
    GitHubUnavailable, PullRequestError, PullRequestNotFound, analyze_pull_request, fetch_pull_request,
    parse_pull_request_url, pull_request_facts,
)
from impactlens.repository_loader import RepositoryLoadError, _fetch_ref


client = TestClient(api.app)
BASE_SHA = "a" * 40
HEAD_SHA = "b" * 40


def payload(**changes):
    data = {
        "number": 7, "title": "Fix login", "html_url": "https://github.com/owner/repo/pull/7",
        "state": "open", "merged": False, "draft": False, "changed_files": 2,
        "base": {"ref": "main", "sha": BASE_SHA, "repo": {
            "full_name": "owner/repo", "html_url": "https://github.com/owner/repo", "private": False}},
        "head": {"ref": "fix-login", "sha": HEAD_SHA, "repo": {
            "full_name": "contributor/repo", "html_url": "https://github.com/contributor/repo"}},
    }
    data.update(changes)
    return data


@pytest.mark.parametrize("link", [
    "https://github.com/owner/repo/pull/7",
    "https://github.com/owner/repo/pull/7/",
    "https://github.com/owner/repo/pull/7/files",
    "https://github.com/owner/repo/pull/7/files#diff-abc",
    "https://github.com/owner/repo/pull/7/commits/" + HEAD_SHA,
    "https://www.github.com/owner/repo/pull/7?w=1",
    "  https://github.com/owner/repo.git/pull/7  ",
])
def test_parses_pull_request_links(link):
    assert parse_pull_request_url(link) == ("owner", "repo", 7)


@pytest.mark.parametrize("link", [
    "http://github.com/owner/repo/pull/7",
    "https://gitlab.com/owner/repo/pull/7",
    "https://github.com/owner/repo",
    "https://github.com/owner/repo/issues/7",
    "https://github.com/owner/repo/pull/0",
    "https://github.com/owner/repo/pull/seven",
    "https://user:token@github.com/owner/repo/pull/7",
    "https://github.com/owner/repo/pull/7/files/extra/parts",
    "github.com/owner/repo/pull/7",
])
def test_rejects_other_links(link):
    with pytest.raises(PullRequestError):
        parse_pull_request_url(link)


def test_fork_pull_request_is_marked_and_keeps_the_base_repository():
    facts = pull_request_facts(payload(), 7)
    assert facts["repository"] == "owner/repo"
    assert facts["repository_url"] == "https://github.com/owner/repo"
    assert facts["head_repository"] == "contributor/repo"
    assert facts["is_fork"] is True


def test_pull_request_from_a_deleted_fork_still_resolves():
    data = payload()
    data["head"]["repo"] = None
    facts = pull_request_facts(data, 7)
    assert facts["head_repository"] is None and facts["is_fork"] is True
    assert facts["head_sha"] == HEAD_SHA


def test_same_repository_pull_request_is_not_a_fork():
    data = payload()
    data["head"]["repo"] = data["base"]["repo"]
    assert pull_request_facts(data, 7)["is_fork"] is False


@pytest.mark.parametrize("change, error", [
    (lambda data: data["base"]["repo"].update(private=True), PullRequestError),
    (lambda data: data["head"].update(sha="not-a-commit"), GitHubUnavailable),
    (lambda data: data.update(number=8), GitHubUnavailable),
    (lambda data: data["base"]["repo"].update(html_url="https://evil.example/owner/repo"), GitHubUnavailable),
    (lambda data: data.pop("base"), GitHubUnavailable),
])
def test_rejects_unexpected_or_private_pull_request_data(change, error):
    data = payload()
    change(data)
    with pytest.raises(error):
        pull_request_facts(data, 7)


class Response(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def opener(result, seen=None):
    def open_url(request, timeout):
        if seen is not None:
            seen.append(request)
        if isinstance(result, Exception):
            raise result
        return Response(result)
    return open_url


def http_error(code, remaining=None):
    headers = {"x-ratelimit-remaining": remaining} if remaining is not None else {}
    return urllib.error.HTTPError("https://api.github.com", code, "error", headers, io.BytesIO(b"{}"))


def test_fetch_uses_the_rest_api_and_an_optional_server_token():
    import json
    seen = []
    facts = fetch_pull_request("owner", "repo", 7, open_url=opener(json.dumps(payload()).encode(), seen), token="t")
    assert seen[0].full_url == "https://api.github.com/repos/owner/repo/pulls/7"
    assert seen[0].get_header("Authorization") == "Bearer t"
    assert facts["head_sha"] == HEAD_SHA


@pytest.mark.parametrize("failure, error, text", [
    (http_error(404), PullRequestNotFound, "was not found in owner/repo"),
    (http_error(403, "0"), GitHubUnavailable, "request limit"),
    (http_error(429), GitHubUnavailable, "request limit"),
    (http_error(403, "40"), PullRequestNotFound, "public repositories only"),
    (http_error(502), GitHubUnavailable, "502"),
    (urllib.error.URLError("offline"), GitHubUnavailable, "Could not reach GitHub"),
])
def test_fetch_explains_unavailable_pull_requests(failure, error, text):
    with pytest.raises(error, match=text):
        fetch_pull_request("owner", "repo", 7, open_url=opener(failure), token="")


def git(repository, *arguments):
    return subprocess.run(["git", "-C", str(repository), *arguments], check=True,
                          capture_output=True, text=True).stdout.strip()


@pytest.fixture
def fork_pull_request(tmp_path):
    """An upstream repository whose main branch moved on after a contributor forked it.

    The contributor's commits exist upstream only under refs/pull/7/head, as on GitHub."""
    upstream = tmp_path / "upstream"
    work = tmp_path / "work"
    git(tmp_path, "init", "-q", "--bare", "-b", "main", str(upstream))
    git(tmp_path, "init", "-q", "-b", "main", str(work))
    for key, value in (("user.email", "t@example.com"), ("user.name", "T"), ("commit.gpgsign", "false")):
        git(work, "config", key, value)

    def commit(files, message):
        for path, text in files.items():
            (work / path).parent.mkdir(parents=True, exist_ok=True)
            (work / path).write_text(text)
        git(work, "add", ".")
        git(work, "commit", "-q", "-m", message)
        return git(work, "rev-parse", "HEAD")

    fork_point = commit({
        "app/auth.py": "def verify(user):\n    return bool(user)\n",
        "app/views.py": "from app.auth import verify\n\ndef login(user):\n    return verify(user)\n",
        "tests/test_login.py": "from app.views import login\n\ndef test_login():\n    assert login('a')\n",
        "app/other.py": "def other():\n    return 1\n",
    }, "start")
    git(work, "checkout", "-q", "-b", "fork")
    head = commit({"app/auth.py": "def verify(user):\n    return user is not None\n"}, "fix verify")
    git(work, "checkout", "-q", "main")
    base_tip = commit({"app/other.py": "def other():\n    return 2\n"}, "unrelated change on main")
    git(work, "push", "-q", str(upstream), "main")
    git(work, "push", "-q", str(upstream), f"{head}:refs/pull/7/head")

    clone = tmp_path / "clone"
    git(tmp_path, "clone", "-q", "--no-tags", f"file://{upstream}", str(clone))
    facts = pull_request_facts(payload(base={**payload()["base"], "sha": base_tip},
                                       head={**payload()["head"], "sha": head}), 7)
    return clone, facts, fork_point, head


def test_fork_head_is_fetched_from_the_base_repository(fork_pull_request):
    clone, facts, _, head = fork_pull_request
    with pytest.raises(subprocess.CalledProcessError):
        git(clone, "cat-file", "-e", f"{head}^{{commit}}")
    _fetch_ref(clone, "refs/pull/7/head")
    git(clone, "cat-file", "-e", f"{head}^{{commit}}")


def test_compares_the_merge_base_like_files_changed(fork_pull_request):
    clone, facts, fork_point, head = fork_pull_request
    _fetch_ref(clone, "refs/pull/7/head")
    report = analyze_pull_request(clone, facts)

    pull = report["pull_request"]
    assert pull["merge_base"] == fork_point != facts["base_sha"]
    assert report["resolved_commits"] == {"base": fork_point, "target": head}
    assert pull["compared_files"] == 1
    # The unrelated change on main after the fork point is not part of the pull request.
    assert [symbol["id"] for symbol in report["changed_symbols"]] == ["app/auth.py::verify"]
    assert [item["path"] for item in report["test_suggestions"]] == ["tests/test_login.py"]


def test_rejects_refs_other_than_pull_request_heads(tmp_path):
    for ref in ("refs/heads/main", "refs/pull/7/merge", "--upload-pack=x", "refs/pull/7/head:refs/heads/x"):
        with pytest.raises(RepositoryLoadError):
            _fetch_ref(tmp_path, ref)


def test_api_analyzes_a_pull_request_link(monkeypatch, tmp_path):
    calls = {}
    facts = pull_request_facts(payload(base={**payload()["base"], "repo": {
        "full_name": "new-owner/repo", "html_url": "https://github.com/new-owner/repo"}}), 7)

    def fake_fetch(owner, repository, number):
        calls["fetch"] = (owner, repository, number)
        return facts

    @contextmanager
    def fake_open(location, base, target, fetch_refs=()):
        calls["open"] = (location, base, target, list(fetch_refs))
        yield tmp_path

    def fake_analyze(repository, given, *, import_root=None):
        calls["import_root"] = import_root
        return {
            "schema_version": 3, "resolved_commits": {"base": "c" * 40, "target": HEAD_SHA},
            "symbol_locations": [], "call_sites": [], "base_commit": "c" * 40, "target_commit": HEAD_SHA,
            "changed_symbols": [], "evidence_paths": [], "test_suggestions": [],
            "affected_symbols": [], "affected_routes": [], "related_tests": [],
            "historical_impact": {"affected_symbols": [], "affected_routes": [], "related_tests": []},
            "analysis_errors": [], "analysis_warnings": [],
            "pull_request": {**given, "merge_base": "c" * 40, "compared_files": 2},
        }

    monkeypatch.setattr(api, "fetch_pull_request", fake_fetch)
    monkeypatch.setattr(api, "open_repository", fake_open)
    monkeypatch.setattr(api, "analyze_pull_request", fake_analyze)
    response = client.post("/analyze-pull-request", json={
        "pull_request_url": "https://github.com/old-owner/repo/pull/7/files", "import_root": " backend ",
    })
    assert response.status_code == 200, response.text
    body = response.json()
    assert calls["fetch"] == ("old-owner", "repo", 7)
    # Clone the repository GitHub reports (it may have been renamed), and fetch the pull request head ref.
    assert calls["open"] == ("https://github.com/new-owner/repo", BASE_SHA, HEAD_SHA, ["refs/pull/7/head"])
    assert calls["import_root"] == "backend"
    assert body["repository_url"] == "https://github.com/new-owner/repo"
    assert body["pull_request"]["is_fork"] is True
    assert body["pull_request"]["merge_base"] == "c" * 40


@pytest.mark.parametrize("failure, status, text", [
    (PullRequestNotFound("Pull request #7 was not found in owner/repo."), 404, "was not found"),
    (GitHubUnavailable("GitHub's request limit for this server was reached."), 503, "request limit"),
])
def test_api_reports_unavailable_pull_requests(monkeypatch, failure, status, text):
    def fake_fetch(*args):
        raise failure
    monkeypatch.setattr(api, "fetch_pull_request", fake_fetch)
    response = client.post("/analyze-pull-request", json={"pull_request_url": "https://github.com/owner/repo/pull/7"})
    assert response.status_code == status
    assert text in response.json()["detail"]
    assert api.analysis_slots.acquire(blocking=False)
    api.analysis_slots.release()


@pytest.mark.parametrize("body, text", [
    ({"pull_request_url": "https://github.com/owner/repo"}, "not a pull request link"),
    ({"pull_request_url": "https://github.com/owner/repo/pull/7", "import_root": "../up"}, "repository-relative"),
])
def test_api_rejects_invalid_links_and_import_roots(body, text):
    response = client.post("/analyze-pull-request", json=body)
    assert response.status_code == 400
    assert text in response.json()["detail"]


def test_commit_comparison_accepts_an_import_root(monkeypatch, tmp_path):
    seen = {}

    @contextmanager
    def fake_open(*args):
        yield tmp_path

    def fake_analyze(repository, base, target, **options):
        seen.update(options)
        raise RepositoryLoadError("stop here")

    monkeypatch.setattr(api, "open_repository", fake_open)
    monkeypatch.setattr(api, "analyze_change", fake_analyze)
    response = client.post("/analyze", json={
        "repository": "https://github.com/owner/repo", "base_commit": "a", "target_commit": "b",
        "import_root": "backend",
    })
    assert response.status_code == 400
    assert seen == {"import_root": "backend"}

    for given, options in [("", {"detect_import_root": True}), (".", {"import_root": None})]:
        seen.clear()
        client.post("/analyze", json={"repository": "https://github.com/owner/repo", "base_commit": "a",
                                      "target_commit": "b", "import_root": given})
        assert seen == options


def test_loader_does_not_pin_an_ssl_backend_that_breaks_later_fetches(monkeypatch):
    """Debian's Git (used by the Docker image) supports only GnuTLS, so a saved
    http.sslBackend=openssl made every fetch after the clone fail, including fork pull request heads."""
    from impactlens import repository_loader
    commands = []

    def fake_run(arguments):
        commands.append(arguments)
        if "clone" in arguments:
            (__import__("pathlib").Path(arguments[-1])).mkdir()
        return ""

    monkeypatch.setattr(repository_loader, "_run_command", fake_run)
    with repository_loader.open_repository("https://github.com/owner/repo", BASE_SHA, HEAD_SHA,
                                           fetch_refs=["refs/pull/7/head"]):
        pass
    assert not any("config" in command for command in commands)
    assert commands[1][3:] == ["fetch", "--no-tags", "origin", "+refs/pull/7/head:refs/pull/7/head"]


@pytest.mark.parametrize("path, body", [
    ("/analyze-pull-request", {"pull_request_url": "https://[github.com/owner/repo/pull/7"}),
    ("/analyze", {"repository": "https://[github.com/owner/repo", "base_commit": "a", "target_commit": "b"}),
])
def test_malformed_urls_get_a_readable_400(path, body):
    response = TestClient(api.app, raise_server_exceptions=False).post(path, json=body)
    assert response.status_code == 400
    assert "GitHub" in response.json()["detail"]
