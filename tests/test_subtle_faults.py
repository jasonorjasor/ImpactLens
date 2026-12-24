import ast
import re

from benchmarks.mutation.subtle import KINDS, choose, edits

SOURCE = '''def check(self, age, items: list[1] = None, strict=True):
    """Return 1 when age < 5 and items == 2."""
    if age >= 18:
        self.count += 1
        self.log(age)
    if items == age and strict:
        return False
    return not items
'''


def changed(source):
    """Every fault as (kind, the changed line, or None when a line was removed)."""
    data = source.encode()
    found = []
    for kind, start, end, new in edits(data, ast.parse(source).body[0]):
        faulty = (data[:start] + new + data[end:]).decode()
        ast.parse(faulty)
        before, after = source.splitlines(), faulty.splitlines()
        found.append((kind, None if len(after) < len(before) else
                      next(new.strip() for old, new in zip(before, after, strict=True) if old != new)))
    return found


def test_each_kind_of_slip_changes_one_line():
    assert sorted(changed(SOURCE), key=str) == sorted([
        ("boundary", "if age > 18:"),
        ("off_by_one", "if age >= 19:"),
        ("off_by_one", "self.count += 2"),
        ("dropped_line", None),
        ("dropped_line", None),
        ("comparison", "if items != age and strict:"),
        ("and_or", "if items == age or strict:"),
        ("flag", "return True"),
        ("flag", "return items"),
    ], key=str)


def test_version_checks_annotations_and_lone_statements_are_left_alone():
    assert changed('''def run(value):
    import sys
    if sys.version_info >= (3, 11):
        return value + 1
    size: Literal[1] = value
    name = f"{value + 1:>10}"
    for item in value:
        item.close()
    return size, name
''') == []


def project(tmp_path):
    for folder in ("pkg", "pkg/test"):
        (tmp_path / folder).mkdir()
        (tmp_path / folder / "code.py").write_text(
            "\n".join(SOURCE.replace("check", f"check_{index}") for index in range(9)), encoding="utf-8", newline="\n")
    return {"id": "demo", "source": "pkg", "exclude": ["pkg/test"]}


def test_the_list_is_repeatable_and_uses_each_function_once(tmp_path):
    faults = choose(tmp_path, project(tmp_path), seed=1, count=8)

    assert faults == choose(tmp_path, {"id": "demo", "source": "pkg", "exclude": ["pkg/test"]}, seed=1, count=8)
    assert [fault["id"] for fault in faults] == [f"demo-{index:02d}" for index in range(1, 9)]
    assert {fault["path"] for fault in faults} == {"pkg/code.py"}
    assert len({fault["qualname"] for fault in faults}) == 8
    assert {fault["kind"] for fault in faults[:6]} == set(KINDS)


def test_nothing_in_a_fault_says_it_was_planted(tmp_path):
    for fault in choose(tmp_path, project(tmp_path), seed=1, count=8):
        assert not re.search("impactlens|mutation|fault", fault["patch"], re.IGNORECASE)
        assert len(re.findall(r"^[-+](?![-+])", fault["patch"], re.MULTILINE)) in (1, 2)
