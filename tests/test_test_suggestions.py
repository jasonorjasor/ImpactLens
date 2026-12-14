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

    assert suggestions[0] == {"path": "tests/test_calls.py", "reason": "call", "distance": 2,
                              "tests": ["test_endpoint"], "source": "target"}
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
