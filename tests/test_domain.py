from pathlib import Path

import impactlens
from impactlens.domain import Link, split_symbol_id, symbol_id


def test_a_symbol_id_splits_back_into_its_file_and_name():
    assert split_symbol_id(symbol_id("pkg/app.py", "App.run")) == ("pkg/app.py", "App.run")
    assert split_symbol_id("pkg/app.py") == ("pkg/app.py", "")


def test_only_the_domain_module_knows_how_a_symbol_id_is_written():
    package = Path(impactlens.__file__).parent
    assert [path.name for path in package.glob("*.py") if '"::"' in (text := path.read_text(encoding="utf-8")) or "}::{" in text] == ["domain.py"]


def test_links_are_ordered_by_kind_before_distance():
    edited = Link("edited", "tests/test_app.py", "target", ["tests/test_app.py"])
    far_call = Link("call", "app.py::run", "target", ["app.py::run", "app.py::main", "tests/test_app.py::test_main"])
    near_import = Link("import", "app.py", "target", ["app.py", "tests/test_app.py"])
    assert sorted([near_import, far_call, edited], key=lambda link: link.rank) == [edited, far_call, near_import]
    assert far_call.distance == 2
