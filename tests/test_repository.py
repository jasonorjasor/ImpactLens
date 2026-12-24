"""Tests for repository-level analysis."""

import pytest

from impactlens.analyzer import analyze_repository, analyze_sources


def test_reports_invalid_source_encoding_without_guessing(tmp_path):
    (tmp_path / "invalid.py").write_bytes(b"def broken():\n    return '\xff'\n")

    report = analyze_repository(tmp_path)

    assert report["files"] == []
    assert len(report["errors"]) == 1
    assert report["errors"][0]["path"] == "invalid.py"


def test_rebound_receivers_and_reassigned_class_names_stay_unresolved():
    report = analyze_sources({
        "pkg/__init__.py": "",
        "pkg/tools.py": "class Tool:\n    def send(self):\n        return 1\n",
        "pkg/uses.py": "from .tools import Tool\n"
        "def replaced(item: Tool):\n    item = object()\n    item.send()\n"
        "def plain(item: Tool):\n    item.send()\n",
        "rebound.py": "from pkg.tools import Tool\nTool = str\n"
        "def run(item: Tool):\n    item.send()\n",
        "pkg/shadow/__init__.py": "from ..tools import Tool\nTool = str\n",
        "through_shadow.py": "from pkg.shadow import Tool\ndef run(item: Tool):\n    item.send()\n",
    })
    calls = {c["caller_id"]: c["callee_id"] for f in report["files"] for c in f["calls"] if c["expression"] == "item.send"}
    assert calls == {
        "pkg/uses.py::replaced": None,
        "pkg/uses.py::plain": "pkg/tools.py::Tool.send",
        "rebound.py::run": None,
        "through_shadow.py::run": None,
    }


def test_analyzes_nested_python_files_and_keeps_paths(tmp_path):
    source_root = tmp_path / "repo"
    package = source_root / "package"
    ignored = source_root / "__pycache__"
    package.mkdir(parents=True)
    ignored.mkdir()

    (source_root / "main.py").write_text(
        "def main():\n    return True\n", encoding="utf-8"
    )
    (package / "auth.py").write_text(
        "def verify_user():\n    return True\n", encoding="utf-8"
    )
    (ignored / "generated.py").write_text(
        "def should_not_be_seen():\n    return False\n", encoding="utf-8"
    )

    report = analyze_repository(source_root)

    assert [file["path"] for file in report["files"]] == ["main.py", "package/auth.py"]
    assert report["files"][1]["functions"][0]["path"] == "package/auth.py"
    assert report["errors"] == []


@pytest.mark.parametrize("parent", ["venv", ".venv"])
def test_analyzes_a_project_stored_under_an_excluded_folder_name(tmp_path, parent):
    source_root = tmp_path / parent / "shop"
    source_root.mkdir(parents=True)
    (source_root / "cart.py").write_text("def total():\n    return 1\n", encoding="utf-8")

    report = analyze_repository(source_root)

    assert [file["path"] for file in report["files"]] == ["cart.py"]


@pytest.mark.parametrize("folder", ["venv", ".venv"])
def test_skips_an_excluded_folder_inside_the_project(tmp_path, folder):
    installed = tmp_path / "shop" / folder / "Lib"
    installed.mkdir(parents=True)
    (installed / "package.py").write_text("def installed():\n    return 1\n", encoding="utf-8")
    (tmp_path / "shop" / "cart.py").write_text("def total():\n    return 1\n", encoding="utf-8")

    report = analyze_repository(tmp_path / "shop")

    assert [file["path"] for file in report["files"]] == ["cart.py"]


def test_assigns_stable_ids_and_resolves_unique_cross_file_calls(tmp_path):
    source_root = tmp_path / "repo"
    source_root.mkdir()
    (source_root / "auth.py").write_text(
        "def verify_user():\n    return True\n", encoding="utf-8"
    )
    (source_root / "services.py").write_text(
        "from auth import verify_user\n\n"
        "def login():\n    return verify_user()\n",
        encoding="utf-8",
    )

    report = analyze_repository(source_root)
    files = {file["path"]: file for file in report["files"]}
    login_call = files["services.py"]["calls"][0]

    assert files["auth.py"]["functions"][0]["id"] == "auth.py::verify_user"
    assert login_call["caller_id"] == "services.py::login"
    assert login_call["callee_id"] == "auth.py::verify_user"
    assert login_call["resolution"] == "import"


def test_does_not_guess_an_unimported_function(tmp_path):
    source_root = tmp_path / "repo"
    source_root.mkdir()
    (source_root / "auth.py").write_text(
        "def verify_user():\n    return True\n", encoding="utf-8"
    )
    (source_root / "services.py").write_text(
        "def login():\n    return verify_user()\n", encoding="utf-8"
    )

    report = analyze_repository(source_root)
    services = next(file for file in report["files"] if file["path"] == "services.py")
    call = services["calls"][0]

    assert call["callee_id"] is None
    assert call["resolution"] == "unresolved"


def test_assigns_class_qualified_ids(tmp_path):
    source_root = tmp_path / "repo"
    source_root.mkdir()
    (source_root / "users.py").write_text(
        "class User:\n"
        "    def login(self):\n"
        "        return self.verify_user()\n"
        "\n"
        "    def verify_user(self):\n"
        "        return True\n",
        encoding="utf-8",
    )

    report = analyze_repository(source_root)
    users = report["files"][0]

    assert [symbol["id"] for symbol in users["symbols"]] == [
        "users.py::User",
        "users.py::User.login",
        "users.py::User.verify_user",
    ]
    assert users["calls"][0]["caller_id"] == "users.py::User.login"
    assert users["calls"][0]["callee_id"] == "users.py::User.verify_user"


def test_resolves_relative_package_imports(tmp_path):
    source_root = tmp_path / "repo"
    package = source_root / "package"
    package.mkdir(parents=True)
    (package / "__init__.py").write_text("", encoding="utf-8")
    (package / "auth.py").write_text(
        "def verify_user():\n    return True\n", encoding="utf-8"
    )
    (package / "services.py").write_text(
        "from .auth import verify_user\n\n"
        "def login():\n    return verify_user()\n",
        encoding="utf-8",
    )

    report = analyze_repository(source_root)
    services = next(file for file in report["files"] if file["path"] == "package/services.py")
    imported = services["imports"][0]
    call = services["calls"][0]

    assert imported["module"] == ".auth"
    assert imported["resolved_module"] == "package.auth"
    assert call["callee_id"] == "package/auth.py::verify_user"
    assert call["resolution"] == "import"


def _write_package(source_root, files):
    for relative_path, source in files.items():
        path = source_root / relative_path
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(source, encoding="utf-8")


def _call(report, path):
    file = next(file for file in report["files"] if file["path"] == path)
    return file["calls"][0]


def test_resolves_calls_through_imported_submodules(tmp_path):
    _write_package(tmp_path, {
        "pkg/__init__.py": "",
        "pkg/services.py": "def create_user():\n    return 1\n",
        "routes.py": "from pkg import services\n\ndef a():\n    return services.create_user()\n",
        "aliased.py": "from pkg import services as svc\n\ndef b():\n    return svc.create_user()\n",
        "pkg/relative.py": "from . import services\n\ndef c():\n    return services.create_user()\n",
    })

    report = analyze_repository(tmp_path)

    for path in ("routes.py", "aliased.py", "pkg/relative.py"):
        call = _call(report, path)
        assert call["callee_id"] == "pkg/services.py::create_user"
        assert call["resolution"] == "import"


def test_does_not_treat_an_imported_class_as_a_submodule(tmp_path):
    _write_package(tmp_path, {
        "pkg/__init__.py": "class Service:\n    @staticmethod\n    def create():\n        return 1\n",
        "routes.py": "from pkg import Service\n\ndef a():\n    return Service.create()\n",
    })

    call = _call(analyze_repository(tmp_path), "routes.py")

    assert call["callee_id"] is None
    assert call["resolution"] == "unresolved"


def test_package_export_takes_precedence_over_same_named_submodule(tmp_path):
    _write_package(tmp_path, {
        "pkg/__init__.py": "class Service:\n    @staticmethod\n    def create():\n        return 1\n",
        "pkg/Service.py": "def create():\n    return 2\n",
        "routes.py": "from pkg import Service\n\ndef a():\n    return Service.create()\n",
    })

    call = _call(analyze_repository(tmp_path), "routes.py")

    assert call["callee_id"] is None


def test_package_reexport_of_its_own_submodule_still_resolves(tmp_path):
    _write_package(tmp_path, {
        "pkg/__init__.py": "from . import services\n",
        "pkg/services.py": "def create_user():\n    return 1\n",
        "routes.py": "from pkg import services\n\ndef a():\n    return services.create_user()\n",
    })

    call = _call(analyze_repository(tmp_path), "routes.py")

    assert call["callee_id"] == "pkg/services.py::create_user"


def test_relative_imports_in_package_initializer_stay_inside_the_package(tmp_path):
    _write_package(tmp_path, {
        "services.py": "def create_user():\n    return 0\n",
        "pkg/services.py": "def create_user():\n    return 1\n",
        "pkg/__init__.py": (
            "from . import services\nfrom .services import create_user\n\n"
            "def a():\n    return services.create_user()\n\n"
            "def b():\n    return create_user()\n"
        ),
    })

    report = analyze_repository(tmp_path)
    initializer = next(file for file in report["files"] if file["path"] == "pkg/__init__.py")

    assert [item["resolved_module"] for item in initializer["imports"]] == ["pkg", "pkg.services"]
    assert [call["callee_id"] for call in initializer["calls"]] == [
        "pkg/services.py::create_user",
        "pkg/services.py::create_user",
    ]


def test_package_reassignment_after_submodule_import_is_not_followed(tmp_path):
    _write_package(tmp_path, {
        "pkg/__init__.py": "from . import services\nservices = object()\n",
        "pkg/services.py": "def create_user():\n    return 1\n",
        "routes.py": "from pkg import services\n\ndef a():\n    return services.create_user()\n",
    })

    assert _call(analyze_repository(tmp_path), "routes.py")["callee_id"] is None


def test_function_level_import_does_not_count_as_package_reexport(tmp_path):
    _write_package(tmp_path, {
        "pkg/__init__.py": "services = object()\n\ndef load():\n    from . import services\n    return services\n",
        "pkg/services.py": "def create_user():\n    return 1\n",
        "routes.py": "from pkg import services\n\ndef a():\n    return services.create_user()\n",
    })

    assert _call(analyze_repository(tmp_path), "routes.py")["callee_id"] is None


def test_wildcard_package_import_makes_submodule_link_uncertain(tmp_path):
    _write_package(tmp_path, {
        "pkg/__init__.py": "from .exports import *\n",
        "pkg/exports.py": "services = object()\n",
        "pkg/services.py": "def create_user():\n    return 1\n",
        "routes.py": "from pkg import services\n\ndef a():\n    return services.create_user()\n",
    })

    assert _call(analyze_repository(tmp_path), "routes.py")["callee_id"] is None


REEXPORT = {
    "pkg/__init__.py": "from .api import get\nfrom .api import send as post\nfrom .inner import deep\n",
    "pkg/api.py": "def get():\n    return 1\n\ndef send():\n    return 2\n",
    "pkg/inner/__init__.py": "from .core import deep\n",
    "pkg/inner/core.py": "def deep():\n    return 3\n",
}


@pytest.mark.parametrize("source, callee", [
    ("import pkg\n\ndef a():\n    return pkg.get()\n", "pkg/api.py::get"),
    ("from pkg import get\n\ndef a():\n    return get()\n", "pkg/api.py::get"),
    ("import pkg\n\ndef a():\n    return pkg.post()\n", "pkg/api.py::send"),
    ("import pkg\n\ndef a():\n    return pkg.deep()\n", "pkg/inner/core.py::deep"),
])
def test_follows_a_function_that_a_package_reexports(tmp_path, source, callee):
    _write_package(tmp_path, {**REEXPORT, "routes.py": source})
    call = _call(analyze_repository(tmp_path), "routes.py")
    assert (call["callee_id"], call["resolution"]) == (callee, "import")


@pytest.mark.parametrize("initializer", [
    "from .api import get\nget = object()\n",
    "from .api import get\nfrom .other import *\n",
    "try:\n    from .api import get\nexcept ImportError:\n    from .other import get\n",
    "from .api import Client as get\n",
    "from outside import get\n",
    "from pkg import get\n",
    "def load():\n    from .api import get\n    return get\n",
])
def test_an_uncertain_reexport_is_not_followed(tmp_path, initializer):
    _write_package(tmp_path, {
        "pkg/__init__.py": initializer,
        "pkg/api.py": "def get():\n    return 1\n\nclass Client:\n    pass\n",
        "pkg/other.py": "def get():\n    return 2\n",
        "routes.py": "import pkg\n\ndef a():\n    return pkg.get()\n",
    })
    assert _call(analyze_repository(tmp_path), "routes.py")["callee_id"] is None


OBJECTS = {
    "pkg/__init__.py": "from .app import App\n",
    "pkg/app.py": (
        "class App:\n    def __init__(self, name):\n        self.name = name\n\n"
        "    def run(self):\n        return 1\n\n"
        "class Child(App):\n    pass\n\n"
        "def make():\n    return App('x')\n"
    ),
}


def _calls_to(report, path, expression):
    file = next(file for file in report["files"] if file["path"] == path)
    return [call["callee_id"] for call in file["calls"] if call["expression"] == expression]


@pytest.mark.parametrize("source, expression, callee", [
    ("from pkg import App\n\ndef test_a():\n    App('x')\n", "App", "pkg/app.py::App.__init__"),
    ("import pkg\n\ndef test_a():\n    pkg.App('x')\n", "pkg.App", "pkg/app.py::App.__init__"),
    ("class Local:\n    def __init__(self):\n        pass\n\ndef test_a():\n    Local()\n",
     "Local", "test_a.py::Local.__init__"),
    ("from pkg import App\n\ndef test_a():\n    app = App('x')\n    app.run()\n",
     "app.run", "pkg/app.py::App.run"),
    ("import pkg\n\ndef test_a():\n    app = pkg.App('x')\n    if app:\n        app.run()\n",
     "app.run", "pkg/app.py::App.run"),
    ("from pkg import App\n\nclass TestApp:\n    def test_a(self):\n        app = App('x')\n        app.run()\n",
     "app.run", "pkg/app.py::App.run"),
])
def test_follows_a_created_object_to_its_class(tmp_path, source, expression, callee):
    _write_package(tmp_path, {**OBJECTS, "test_a.py": source})
    assert _calls_to(analyze_repository(tmp_path), "test_a.py", expression) == [callee]


@pytest.mark.parametrize("body", [
    "    app = App('x')\n    app = make()\n    app.run()\n",
    "    app = App('x')\n    del app\n    app = make()\n    app.run()\n",
    "    global app\n    app = App('x')\n    app.run()\n",
    "    app = App('x')\n    def swap():\n        nonlocal app\n        app = make()\n    swap()\n    app.run()\n",
    "    app = App('x')\n    app.run = make\n    app.run()\n",
    "    app = App('x')\n    setattr(app, 'run', make)\n    app.run()\n",
    "    setattr(App, 'run', make)\n    app = App('x')\n    app.run()\n",
    "    app = make()\n    app.run()\n",
    "    with App('x') as app:\n        app.run()\n",
    "    app = App('x')\n    check = lambda app: app.run()\n",
])
def test_an_uncertain_object_is_not_followed(tmp_path, body):
    _write_package(tmp_path, {**OBJECTS, "test_a.py": "from pkg import App, Child, make\n\ndef test_a():\n" + body})
    assert _calls_to(analyze_repository(tmp_path), "test_a.py", "app.run") == [None]


def test_an_object_named_by_a_parameter_is_not_followed(tmp_path):
    _write_package(tmp_path, {**OBJECTS, "test_a.py": (
        "from pkg import App\n\n"
        "def test_a(app):\n    app.run()\n\n"
        "def test_b(App):\n    app = App('x')\n    app.run()\n"
    )})
    assert _calls_to(analyze_repository(tmp_path), "test_a.py", "app.run") == [None, None]


def test_a_decorated_class_is_not_followed(tmp_path):
    _write_package(tmp_path, {"data.py": (
        "import dataclasses\n\n@dataclasses.dataclass\nclass Point:\n    def __init__(self):\n        pass\n"
    ), "test_a.py": "from data import Point\n\ndef test_a():\n    Point()\n"})
    assert _calls_to(analyze_repository(tmp_path), "test_a.py", "Point") == [None]


INHERITED = {
    "pkg/__init__.py": "from .app import App\n",
    "pkg/base.py": (
        "class Base:\n    def __init__(self):\n        pass\n\n    def run(self):\n        return 1\n\n"
        "class Mixin:\n    def run(self):\n        return 2\n"
    ),
    "pkg/app.py": "from .base import Base\n\nclass App(Base):\n    def start(self):\n        return self.run()\n",
}


@pytest.mark.parametrize("source, expression, callee", [
    ("from pkg import App\n\ndef test_a():\n    app = App()\n    app.run()\n", "app.run", "Base.run"),
    ("from pkg import App\n\ndef test_a():\n    App()\n", "App", "Base.__init__"),
    ("from pkg import App\n\ndef test_a(app: App):\n    app.run()\n", "app.run", "Base.run"),
    ("from pkg import App\n\nclass Child(App):\n    def go(self):\n        self.run()\n", "self.run", "Base.run"),
    ("from pkg import App\n\nclass Child(App):\n    def run(self):\n        super().run()\n", "super().run", "Base.run"),
    ("from pkg.base import Base, Mixin\n\nclass Child(Mixin, Base):\n    pass\n\ndef test_a():\n    child = Child()\n    child.run()\n",
     "child.run", "Mixin.run"),
    ("import pkg.base as b\n\nclass Left(b.Base):\n    pass\n\nclass Right(b.Base):\n    def run(self):\n        return 3\n\n"
     "class Child(Left, Right):\n    pass\n\ndef test_a():\n    child = Child()\n    child.run()\n", "child.run", "Right.run"),
])
def test_follows_a_method_to_the_parent_class_that_defines_it(tmp_path, source, expression, callee):
    _write_package(tmp_path, {**INHERITED, "test_a.py": source})
    path = "test_a.py" if callee.startswith("Right") else "pkg/base.py"
    assert _calls_to(analyze_repository(tmp_path), "test_a.py", expression) == [f"{path}::{callee}"]


@pytest.mark.parametrize("child", [
    "class Child(App):\n    run = print\n",
    "class Child(App):\n    @property\n    def run(self):\n        return print\n",
    "class Child(App):\n    def __init__(self):\n        self.run = print\n",
    "class Child(TestCase, App):\n    pass\n",
    "class Child(make(), App):\n    pass\n",
    "class Child(Child):\n    pass\n",
    "class Middle(App):\n    run = print\n\nclass Child(Middle):\n    pass\n",
    "@make\nclass Middle(App):\n    pass\n\nclass Child(Middle):\n    pass\n",
])
def test_an_uncertain_inherited_method_is_not_followed(tmp_path, child):
    _write_package(tmp_path, {**INHERITED, "test_a.py": (
        "from unittest import TestCase\nfrom pkg import App\n\ndef make(*names):\n    return App\n\n" + child
        + "\ndef test_a():\n    child = Child()\n    child.run()\n"
    )})
    assert _calls_to(analyze_repository(tmp_path), "test_a.py", "child.run") == [None]


def test_pytest_fixtures_named_like_tests_are_not_tests(tmp_path):
    _write_package(tmp_path, {
        "tests/test_app.py": (
            "import pytest\nimport pytest as pt\nimport pytest_asyncio\nfrom pytest import fixture\n"
            "from pytest_asyncio import fixture as async_fixture\n\n"
            "@pt.fixture\ndef test_aliased():\n    return 0\n\n"
            "@async_fixture\nasync def test_async_alias():\n    return 0\n\n"
            "@pytest.fixture\ndef test_app():\n    return 1\n\n"
            "@pytest.fixture(scope='module')\ndef test_client():\n    return 2\n\n"
            "@fixture\ndef test_user():\n    return 3\n\n"
            "@pytest_asyncio.fixture\nasync def test_db():\n    return 4\n\n"
            "def test_real(test_app):\n    assert test_app\n\n"
            "class TestGroup:\n    @pytest.fixture\n    def test_value(self):\n        return 5\n\n"
            "    def test_method(self, test_value):\n        assert test_value\n"
        ),
    })

    tests = next(file for file in analyze_repository(tmp_path)["files"] if file["path"] == "tests/test_app.py")["tests"]

    assert [test["qualname"] for test in tests] == ["test_real", "TestGroup", "TestGroup.test_method"]


def test_decorators_named_fixture_from_other_libraries_keep_tests(tmp_path):
    _write_package(tmp_path, {
        "mylib.py": "def fixture(function):\n    return function\n",
        "tests/test_custom.py": (
            "import mylib\nfrom mylib import fixture\n\n"
            "@fixture\ndef test_named_decorator():\n    assert True\n\n"
            "@mylib.fixture\ndef test_module_decorator():\n    assert True\n"
        ),
    })

    tests = next(file for file in analyze_repository(tmp_path)["files"] if file["path"] == "tests/test_custom.py")["tests"]

    assert [test["qualname"] for test in tests] == ["test_named_decorator", "test_module_decorator"]


def test_fixture_detection_uses_the_binding_visible_at_the_decorator(tmp_path):
    _write_package(tmp_path, {
        "mylib.py": "def fixture(function):\n    return function\n",
        "tests/test_reassigned.py": (
            "from pytest import fixture\nfrom mylib import fixture\n\n"
            "@fixture\ndef test_reassigned():\n    assert True\n"
        ),
        "tests/test_function_import.py": (
            "import mylib as pytest\n\n"
            "def helper():\n    import pytest\n    return pytest\n\n"
            "@pytest.fixture\ndef test_other_import():\n    assert True\n"
        ),
        "tests/test_shadowed.py": (
            "import pytest\nfrom pytest import fixture\n\n"
            "class TestGroup:\n    fixture = staticmethod(lambda function: function)\n\n"
            "    @fixture\n    def test_class_binding(self):\n        assert True\n\n"
            "def outer(pytest):\n    @pytest.fixture\n    def test_parameter_binding():\n        assert True\n"
            "    return test_parameter_binding\n\n"
            "@pytest.fixture\ndef test_still_a_fixture():\n    return 1\n"
        ),
    })

    report = analyze_repository(tmp_path)
    tests = {test["qualname"] for file in report["files"] for test in file["tests"]}

    assert {"test_reassigned", "test_other_import", "TestGroup.test_class_binding",
            "outer.test_parameter_binding"} <= tests
    assert "test_still_a_fixture" not in tests


def test_relative_pytest_helper_is_not_the_pytest_package(tmp_path):
    _write_package(tmp_path, {
        "tests/__init__.py": "",
        "tests/pytest.py": "def fixture(function):\n    return function\n",
        "tests/test_local.py": (
            "from .pytest import fixture\nfrom . import pytest\n\n"
            "@fixture\ndef test_local_name():\n    assert True\n\n"
            "@pytest.fixture\ndef test_local_module():\n    assert True\n"
        ),
    })

    tests = next(file for file in analyze_repository(tmp_path)["files"] if file["path"] == "tests/test_local.py")["tests"]

    assert [test["qualname"] for test in tests] == ["test_local_name", "test_local_module"]


def test_nested_relative_import_does_not_hide_module_fixture_binding(tmp_path):
    _write_package(tmp_path, {
        "tests/__init__.py": "",
        "tests/pytest.py": "def fixture(function):\n    return function\n",
        "tests/test_app.py": (
            "import pytest as pt\nfrom pytest import fixture\n\n"
            "def helper():\n    from .pytest import fixture\n    from . import pytest as pt\n"
            "    return fixture, pt\n\n"
            "@fixture\ndef test_setup():\n    return True\n\n"
            "@pt.fixture\ndef test_other_setup():\n    return True\n\n"
            "def test_app(test_setup, test_other_setup):\n    assert test_setup and test_other_setup\n"
        ),
    })

    tests = next(file for file in analyze_repository(tmp_path)["files"] if file["path"] == "tests/test_app.py")["tests"]

    assert [test["qualname"] for test in tests] == ["test_app"]


def test_attribute_assignment_does_not_hide_a_parameter_annotation(tmp_path):
    _write_package(tmp_path, {
        "service.py": "class Service:\n    def run(self):\n        return 1\n",
        "caller.py": (
            "from service import Service\n\n"
            "def use(service: Service):\n    service.ready = True\n    return service.run()\n"
        ),
    })

    file = next(file for file in analyze_repository(tmp_path)["files"] if file["path"] == "caller.py")

    assert [call["callee_id"] for call in file["calls"]] == ["service.py::Service.run"]
