import json
import subprocess

import pytest

from impactlens import git_analyzer
from impactlens.analyzer import analyze_sources
from impactlens.graph import build_import_graph, caller_distances, import_dependents

SOURCES = {
    "pkg/__init__.py": "",
    "pkg/service.py": "class Client:\n    def fetch(self):\n        return 1\n\ndef helper():\n    return 2\n",
    "pkg/api.py": "from pkg.service import helper\n\ndef endpoint():\n    return helper()\n",
    "pkg/star.py": "from pkg.service import *\n",
    "tests/conftest.py": "import pytest\nfrom pkg.service import Client\n\n@pytest.fixture\ndef client():\n    return Client()\n",
    "tests/test_calls.py": "from pkg.api import endpoint\n\ndef test_endpoint():\n    assert endpoint() == 2\n",
    "tests/test_objects.py": "from pkg.service import Client\n\ndef test_fetch():\n    assert Client().fetch() == 1\n",
    "tests/test_fixture.py": "def test_uses_fixture(client):\n    assert client\n",
    "tests/test_unrelated.py": "import os\n\ndef test_os():\n    assert os.sep\n",
    "tests/deep/test_star.py": "import pkg.star\n\ndef test_star():\n    assert pkg.star\n",
}


def files():
    return analyze_sources({path: source.encode() for path, source in SOURCES.items()})["files"]


def test_import_graph_follows_imports_packages_wildcards_and_conftest():
    graph = build_import_graph(files())

    assert graph["pkg/api.py"] == ["pkg/__init__.py", "pkg/service.py"]
    assert "pkg/service.py" in graph["pkg/star.py"]
    assert "tests/conftest.py" in graph["tests/test_fixture.py"]
    assert "tests/conftest.py" not in graph["tests/deep/test_star.py"]
    assert "tests/conftest.py" not in graph["tests/test_unrelated.py"]
    assert "tests/conftest.py" not in graph["pkg/api.py"]


def test_import_dependents_are_nearest_first_with_their_chain():
    dependents = import_dependents({"pkg/service.py"}, build_import_graph(files()))

    assert dependents["tests/test_objects.py"] == ["pkg/service.py", "tests/test_objects.py"]
    assert dependents["tests/test_calls.py"] == ["pkg/service.py", "pkg/api.py", "tests/test_calls.py"]
    assert dependents["tests/test_fixture.py"] == ["pkg/service.py", "tests/conftest.py", "tests/test_fixture.py"]
    assert "tests/test_unrelated.py" not in dependents


def test_caller_distances_count_call_steps():
    graph = {"work": ["first"], "first": ["second", "work"], "second": []}

    assert caller_distances("work", graph) == {"first": 1, "second": 2}


def test_traced_tests_rank_before_import_only_tests(comparison):
    repository, commit = comparison
    base = commit(SOURCES)
    head = commit({"pkg/service.py": SOURCES["pkg/service.py"].replace("return 2", "return 3")})

    report = git_analyzer.analyze_change(repository, base, head)
    suggestions = report["test_suggestions"]

    assert {key: value for key, value in suggestions[0].items() if key != "links"} == {
        "path": "tests/test_calls.py", "reason": "call", "distance": 2, "tests": ["test_endpoint"], "source": "target"}
    assert [(item["path"], item["reason"], item["distance"]) for item in suggestions[1:]] == [
        ("tests/test_objects.py", "import", 1),
        ("tests/deep/test_star.py", "import", 2),
        ("tests/test_fixture.py", "import", 2),
    ]
    assert "tests/test_unrelated.py" not in {item["path"] for item in suggestions}
    assert suggestions[1]["via"] == ["pkg/service.py", "tests/test_objects.py"]
    assert suggestions[3]["via"] == ["pkg/service.py", "tests/conftest.py", "tests/test_fixture.py"]
    assert "tests/test_unrelated.py" not in {item["path"] for item in suggestions}


def test_an_edited_test_file_is_suggested_first(comparison):
    repository, commit = comparison
    base = commit(SOURCES)
    head = commit({"tests/test_unrelated.py": SOURCES["tests/test_unrelated.py"].replace("os.sep", "os.sep or True")})

    suggestions = git_analyzer.analyze_change(repository, base, head)["test_suggestions"]

    assert suggestions[0]["path"] == "tests/test_unrelated.py"
    assert suggestions[0]["reason"] == "edited"


def order_after_changing_trustedhost(comparison, tests):
    repository, commit = comparison
    source = "def check():\n    return 1\n"
    base = commit({"pkg/__init__.py": "", "pkg/trustedhost.py": source,
                   "pkg/api.py": "from pkg.trustedhost import check\n\ndef call():\n    return check()\n", **tests})
    head = commit({"pkg/trustedhost.py": source.replace("1", "2")})
    return [item["path"] for item in git_analyzer.analyze_change(repository, base, head)["test_suggestions"]]


@pytest.mark.parametrize("body", ["assert check", "assert check()"], ids=["import", "call"])
def test_a_matching_file_name_breaks_a_tie(comparison, body):
    test = f"from pkg.trustedhost import check\n\ndef test_it():\n    {body}\n"

    assert order_after_changing_trustedhost(comparison, {
        "tests/test_app.py": test, "tests/test_trusted_host.py": test, "tests/test_zone.py": test,
    }) == ["tests/test_trusted_host.py", "tests/test_app.py", "tests/test_zone.py"]


def test_a_matching_file_name_does_not_outrank_a_closer_link(comparison):
    assert order_after_changing_trustedhost(comparison, {
        "tests/test_app.py": "from pkg.trustedhost import check\n\ndef test_it():\n    assert check()\n",
        "tests/test_near.py": "import pkg.trustedhost\n\ndef test_it():\n    assert pkg\n",
        "tests/test_trusted_host.py": "import pkg.api\n\ndef test_it():\n    assert pkg\n",
        "other/test_trustedhost.py": "def test_it():\n    assert True\n",
    }) == ["tests/test_app.py", "tests/test_near.py", "tests/test_trusted_host.py"]


def test_autouse_and_renamed_fixtures_link_tests_to_their_conftest():
    sources = {
        "app.py": "def setting():\n    return 1\n",
        "a/conftest.py": "import pytest\nimport app\n\n@pytest.fixture(autouse=True)\ndef always():\n    app.setting()\n",
        "a/test_one.py": "def test_one():\n    assert True\n",
        "b/conftest.py": "import pytest\nimport app\n\n@pytest.fixture(name='db')\ndef make_db():\n    return app.setting()\n",
        "b/test_two.py": "def test_two(db):\n    assert db\n",
        "b/test_three.py": "def test_three(make_db):\n    assert True\n",
    }
    graph = build_import_graph(analyze_sources({path: source.encode() for path, source in sources.items()})["files"])

    assert "a/conftest.py" in graph["a/test_one.py"]
    assert "b/conftest.py" in graph["b/test_two.py"]
    assert "b/conftest.py" not in graph["b/test_three.py"]


def test_deleted_test_files_are_not_suggested_to_run(comparison):
    repository, commit = comparison
    base = commit({
        "service.py": "def old():\n    return 1\n\ndef keep():\n    return 2\n",
        "tests/test_old.py": "from service import old\n\ndef test_old():\n    assert old()\n",
        "tests/test_keep.py": "from service import keep\n\ndef test_keep():\n    assert keep()\n",
    })
    (repository / "tests" / "test_old.py").unlink()
    head = commit({"service.py": "def keep():\n    return 2\n"})

    report = git_analyzer.analyze_change(repository, base, head)

    assert "tests/test_old.py" not in {item["path"] for item in report["test_suggestions"]}
    assert "tests/test_keep.py" in {item["path"] for item in report["test_suggestions"]}
    assert "tests/test_old.py::test_old" in report["historical_impact"]["related_tests"]


def test_a_conftest_fixture_that_requests_a_parent_conftest_fixture_links_the_chain():
    sources = {
        "app.py": "def connect():\n    return 1\n",
        "tests/conftest.py": "import pytest\nimport app\n\n@pytest.fixture\ndef db():\n    return app.connect()\n",
        "tests/api/conftest.py": "import pytest\n\n@pytest.fixture\ndef client(db):\n    return db\n",
        "tests/api/test_api.py": "def test_api(client):\n    assert client\n",
    }
    graph = build_import_graph(analyze_sources({path: source.encode() for path, source in sources.items()})["files"])

    assert "tests/api/conftest.py" in graph["tests/api/test_api.py"]
    assert "tests/conftest.py" in graph["tests/api/conftest.py"]
    assert "tests/api/conftest.py" not in graph["tests/api/conftest.py"]
    assert import_dependents({"app.py"}, graph)["tests/api/test_api.py"] == [
        "app.py", "tests/conftest.py", "tests/api/conftest.py", "tests/api/test_api.py"]


def test_links_explain_each_connection_for_the_map(comparison):
    repository, commit = comparison
    base = commit(SOURCES)
    head = commit({"pkg/service.py": SOURCES["pkg/service.py"].replace("return 2", "return 3")})

    report = git_analyzer.analyze_change(repository, base, head)
    by_path = {item["path"]: item["links"] for item in report["test_suggestions"]}

    call = [link for link in by_path["tests/test_calls.py"] if link["kind"] == "call"]
    assert call == [{"kind": "call", "changed": "pkg/service.py::helper", "distance": 2, "source": "target",
                     "chain": ["pkg/service.py::helper", "pkg/api.py::endpoint", "tests/test_calls.py::test_endpoint"]}]
    assert by_path["tests/test_fixture.py"] == [{"kind": "import", "changed": "pkg/service.py", "distance": 2,
                                                  "source": "target", "chain": ["pkg/service.py", "tests/conftest.py",
                                                                                "tests/test_fixture.py"]}]
    edges = {(site["caller_id"], site["callee_id"]) for site in report["call_sites"]}
    assert {("pkg/api.py::endpoint", "pkg/service.py::helper"),
            ("tests/test_calls.py::test_endpoint", "pkg/api.py::endpoint")} <= edges
    assert report["changed_python_files"] == ["pkg/service.py"]


def test_edited_link_and_import_links_per_changed_file(comparison):
    repository, commit = comparison
    base = commit(SOURCES)
    head = commit({
        "tests/test_objects.py": SOURCES["tests/test_objects.py"] + "\n\ndef test_more():\n    assert True\n",
        "pkg/api.py": SOURCES["pkg/api.py"] + "\n\ndef extra():\n    return 0\n",
    })

    links = {item["path"]: item["links"] for item in git_analyzer.analyze_change(repository, base, head)["test_suggestions"]}

    assert links["tests/test_objects.py"][0]["kind"] == "edited"
    assert [(link["kind"], link["changed"]) for link in links["tests/test_calls.py"]] == [("import", "pkg/api.py")]


def test_former_connections_to_deleted_code_are_labeled(comparison):
    repository, commit = comparison
    base = commit(SOURCES)
    head = commit({
        "pkg/api.py": "def endpoint():\n    return 2\n",
    })

    report = git_analyzer.analyze_change(repository, base, head)
    links = {item["path"]: item["links"] for item in report["test_suggestions"]}
    former = [link for link in links.get("tests/test_calls.py", []) if link["source"] == "base"]
    assert former == []  # helper was not deleted; only its caller changed

    head = commit({"pkg/service.py": "class Client:\n    def fetch(self):\n        return 1\n"})
    report = git_analyzer.analyze_change(repository, base, head)
    links = {item["path"]: item["links"] for item in report["test_suggestions"]}
    former = [link for link in links["tests/test_calls.py"] if link["source"] == "base"]
    assert former[0]["kind"] == "call" and former[0]["changed"] == "pkg/service.py::helper"
    sites = [site for site in report["call_sites"] if site["source"] == "base"]
    assert ("pkg/api.py::endpoint", "pkg/service.py::helper") in {(s["caller_id"], s["callee_id"]) for s in sites}


def test_link_limit_keeps_call_links_first(comparison, monkeypatch):
    repository, commit = comparison
    base = commit(SOURCES)
    head = commit({"pkg/service.py": SOURCES["pkg/service.py"].replace("return 2", "return 3")})
    monkeypatch.setattr("impactlens.suggestions.MAX_TEST_LINKS", 1)

    report = git_analyzer.analyze_change(repository, base, head)

    assert report["test_links_limit"] > 1
    kept = [link for item in report["test_suggestions"] for link in item["links"]]
    assert [link["kind"] for link in kept] == ["call"]


def test_link_evidence_survives_the_path_limit(comparison, monkeypatch):
    from impactlens.request_budget import AnalysisLimitExceeded
    repository, commit = comparison
    base = commit(SOURCES)
    head = commit({"pkg/service.py": SOURCES["pkg/service.py"].replace("return 2", "return 3")})

    def stop(*args):
        raise AnalysisLimitExceeded("connection paths", 0)

    monkeypatch.setattr(git_analyzer, "find_impact_paths", stop)
    report = git_analyzer.analyze_change(repository, base, head)

    assert report["evidence_paths"] == []
    edges = {(site["caller_id"], site["callee_id"]) for site in report["call_sites"]}
    assert ("tests/test_calls.py::test_endpoint", "pkg/api.py::endpoint") in edges


def test_import_root_hint_names_the_folder_imports_start_in():
    sources = {
        "backend/app/__init__.py": "",
        "backend/app/crud.py": "def create():\n    return 1\n",
        "backend/app/api.py": "from app.crud import create\nfrom app import crud\n\ndef route():\n    return create()\n",
        "backend/tests/test_api.py": "from app.api import route\nimport app.crud\n\ndef test_route():\n    assert route()\n",
        "scripts/tool.py": "import os\n",
    }
    files = analyze_sources({path: text.encode() for path, text in sources.items()})["files"]
    assert git_analyzer.import_root_hint(files) == {"folder": "backend", "imports": 4, "example": "app.crud"}

    rooted = analyze_sources({path: text.encode() for path, text in sources.items()}, import_root="backend")["files"]
    assert git_analyzer.import_root_hint(rooted) is None


def test_no_import_root_hint_when_imports_already_resolve():
    assert git_analyzer.import_root_hint(files()) is None


def test_import_links_to_a_deleted_file_come_from_the_older_version(comparison):
    repository, commit = comparison
    base = commit({
        "pkg/__init__.py": "",
        "pkg/legacy.py": "def helper():\n    return 1\n",
        "tests/test_legacy.py": "import pkg.legacy\n\ndef test_it():\n    assert pkg\n",
    })
    subprocess.run(["git", "-C", str(repository), "rm", "-q", "pkg/legacy.py"], check=True)
    head = commit({})

    report = git_analyzer.analyze_change(repository, base, head)
    links = {item["path"]: item["links"] for item in report["test_suggestions"]}

    assert links["tests/test_legacy.py"] == [{"kind": "import", "changed": "pkg/legacy.py", "distance": 1,
                                             "source": "base", "chain": ["pkg/legacy.py", "tests/test_legacy.py"]}]


CONSTANTS_TEST = "from constants import LIMIT\n\ndef test_limit():\n    assert LIMIT\n"


def test_deleting_a_file_without_functions_still_suggests_its_importers(comparison):
    repository, commit = comparison
    base = commit({"constants.py": "LIMIT = 1\n", "test_constants.py": CONSTANTS_TEST})
    (repository / "constants.py").unlink()
    target = commit({})

    report = git_analyzer.analyze_change(repository, base, target)

    assert report["changed_symbols"] == []
    (suggestion,) = report["test_suggestions"]
    assert (suggestion["path"], suggestion["reason"], suggestion["source"]) == ("test_constants.py", "import", "base")
    assert suggestion["links"] == [{
        "kind": "import", "changed": "constants.py", "distance": 1, "source": "base",
        "chain": ["constants.py", "test_constants.py"],
    }]


def test_a_file_that_stops_parsing_is_not_treated_as_deleted(comparison):
    repository, commit = comparison
    base = commit({
        "constants.py": "LIMIT = 1\n", "test_constants.py": CONSTANTS_TEST,
        "service.py": "def keep():\n    return 1\n\ndef old():\n    return 2\n",
    })
    target = commit({"constants.py": "LIMIT = (\n", "service.py": "def keep():\n    return 1\n"})

    report = git_analyzer.analyze_change(repository, base, target)

    assert [error["path"] for error in report["analysis_errors"]] == ["constants.py"]
    # The map draws links, so a suggestion without one would appear only in the list.
    assert report["test_suggestions"] == []


def test_changing_a_constant_does_not_analyze_the_older_version(comparison):
    repository, commit = comparison
    base = commit({"constants.py": "LIMIT = 1\n", "test_constants.py": CONSTANTS_TEST})
    target = commit({"constants.py": "LIMIT = 2\n"})

    report = git_analyzer.analyze_change(repository, base, target)

    assert [(item["path"], item["source"]) for item in report["test_suggestions"]] == [("test_constants.py", "target")]


def test_changes_in_paths_with_spaces_are_analyzed(comparison):
    repository, commit = comparison
    base = commit({"my scripts/run.py": "def work():\n    return 1\n", "plain.py": "def other():\n    return 1\n"})
    target = commit({"my scripts/run.py": "def work():\n    return 2\n", "plain.py": "def other():\n    return 2\n"})

    report = git_analyzer.analyze_change(repository, base, target)

    assert [symbol["id"] for symbol in report["changed_symbols"]] == ["my scripts/run.py::work", "plain.py::other"]
    assert report["changed_python_files"] == ["my scripts/run.py", "plain.py"]


def test_changes_in_non_english_file_names_are_analyzed(comparison):
    repository, commit = comparison
    base = commit({"café.py": "def work():\n    return 1\n"})
    target = commit({"café.py": "def work():\n    return 2\n"})

    report = git_analyzer.analyze_change(repository, base, target)

    assert [symbol["id"] for symbol in report["changed_symbols"]] == ["café.py::work"]


def test_a_test_importing_a_moved_file_by_its_old_name_is_suggested(comparison):
    repository, commit = comparison
    base = commit({"constants.py": "LIMIT = 1\nOTHER = 2\n", "test_constants.py": CONSTANTS_TEST})
    (repository / "constants.py").unlink()
    target = commit({"settings.py": "LIMIT = 1\nOTHER = 2\n"})

    report = git_analyzer.analyze_change(repository, base, target)

    assert [(item["path"], item["source"]) for item in report["test_suggestions"]] == [("test_constants.py", "base")]


@pytest.mark.parametrize("setting", [("diff.noprefix", "true"), ("diff.mnemonicPrefix", "true"), ("color.diff", "always")])
def test_personal_git_diff_settings_do_not_hide_changes(comparison, setting):
    repository, commit = comparison
    base = commit({"service.py": "def work():\n    return 1\n"})
    target = commit({"service.py": "def work():\n    return 2\n"})
    subprocess.run(["git", "-C", str(repository), "config", *setting], check=True)

    committed = git_analyzer.analyze_change(repository, base, target)
    (repository / "service.py").write_text("def work():\n    return 3\n", encoding="utf-8")
    working_tree = git_analyzer.analyze_working_tree(repository)

    for report in (committed, working_tree):
        assert [symbol["id"] for symbol in report["changed_symbols"]] == ["service.py::work"]


def test_a_file_name_that_is_not_utf8_is_reported_instead_of_failing(comparison):
    repository, commit = comparison
    commit({"readme.txt": "fixture"})

    def git(*arguments, data=None):
        return subprocess.run(["git", "-C", str(repository), *arguments], input=data,
                              check=True, capture_output=True).stdout.strip()

    def snapshot(number, *parents):
        source = f"def work():\n    return {number}\n".encode()
        blob = git("hash-object", "-w", "--stdin", data=source)
        entries = b"100644 blob " + blob + b"\tcaf\xe9.py\0" + b"100644 blob " + blob + b"\tplain.py\0"
        tree = git("mktree", "-z", data=entries).decode()
        return git("commit-tree", tree, *parents, "-m", "fixture").decode()

    base = snapshot(1)
    target = snapshot(2, "-p", base)

    report = git_analyzer.analyze_change(repository, base, target)

    json.dumps(report, ensure_ascii=False).encode("utf-8")
    assert [symbol["id"] for symbol in report["changed_symbols"]] == ["plain.py::work"]
    assert report["analysis_errors"] == [
        {"source": "target", "path": "caf\\xe9.py", "error": "The file name is not valid UTF-8."}]


def test_a_removed_file_does_not_repeat_unrelated_parse_errors(comparison):
    repository, commit = comparison
    base = commit({"constants.py": "LIMIT = 1\n", "broken.py": "x = (\n", "test_constants.py": CONSTANTS_TEST})
    (repository / "constants.py").unlink()
    target = commit({})

    report = git_analyzer.analyze_change(repository, base, target)

    assert [(error["source"], error["path"]) for error in report["analysis_errors"]] == [("target", "broken.py")]


@pytest.mark.parametrize("old_name, new_name, change_type", [
    (b"caf\xe9.py", "café.py".encode(), "added"),
    ("café.py".encode(), b"caf\xe9.py", "deleted"),
])
def test_a_rename_between_utf8_and_other_names_is_an_addition_or_deletion(comparison, old_name, new_name, change_type):
    repository, commit = comparison
    commit({"readme.txt": "fixture"})

    def git(*arguments, data=None):
        return subprocess.run(["git", "-C", str(repository), *arguments], input=data,
                              check=True, capture_output=True).stdout.strip()

    def snapshot(name, number, *parents):
        source = f"def work():\n    a = 1\n    b = 2\n    c = 3\n    return {number}\n".encode()
        blob = git("hash-object", "-w", "--stdin", data=source)
        tree = git("mktree", "-z", data=b"100644 blob " + blob + b"\t" + name + b"\0").decode()
        return git("commit-tree", tree, *parents, "-m", "fixture").decode()

    base = snapshot(old_name, 1)
    report = git_analyzer.analyze_change(repository, base, snapshot(new_name, 2, "-p", base))

    json.dumps(report, ensure_ascii=False).encode("utf-8")
    assert [(symbol["id"], symbol["change_type"]) for symbol in report["changed_symbols"]] == [("café.py::work", change_type)]
