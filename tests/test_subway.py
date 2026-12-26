"""The subway map draws an AI's answer, so every connection in it must be found in the code first."""

import pytest

from impactlens.subway import build_subway, changed_parts
from impactlens.subway_ai import HARD_WORDS, _environment, _write_files, answer_shape, simplify_words

SOURCES = {
    "app/tokens.py": "def sign(data):\n    return data\n",
    "app/users.py": (
        "from .tokens import sign as make\n\n\n"
        "def reset(user):\n    return make(user)\n\n\n"
        "def unrelated():\n    return 1\n"
    ),
    "app/routes.py": (
        "from fastapi import APIRouter, Depends\nfrom . import users\n\nrouter = APIRouter()\n\n\n"
        "@router.post('/reset')\ndef reset_password(user):\n    return users.reset(user)\n\n\n"
        "def signed_in():\n    return 1\n\n\n"
        "CurrentUser = Depends(signed_in)\n\n\n"
        "@router.get('/me')\ndef me(user: CurrentUser):\n    return user\n"
    ),
    "app/other.py": "def sign(data):\n    return 0\n\n\ndef lookalike():\n    return sign(1)\n",
    "tests/test_users.py": "from app.users import reset\n\n\ndef test_reset():\n    assert reset(1)\n",
}
SIGN = {"id": "app/tokens.py::sign", "path": "app/tokens.py", "qualname": "sign", "line_start": 1}


def stop(identifier, uses, path, function, line=1, **extra):
    return {"id": identifier, "from": uses, "name": f"Name {identifier}", "say": "Why.", "file": path,
            "line": line, "function": function, "icon": "key", **extra}


def build(*stops, parts=(SIGN,), starts=None):
    if starts is None:
        starts = [{"id": f"c{number}", "name": f"Part {number}", "say": "It changed."} for number in range(1, len(parts) + 1)]
    return build_subway({"title": "A title", "starts": starts, "stops": list(stops)}, list(parts), SOURCES)


def names(result):
    return [item["name"] for item in result["stops"]]


def test_a_connection_is_kept_with_the_line_that_proves_it():
    result = build(stop("a", "c1", "app/users.py", "reset", 1), stop("b", "a", "app/routes.py", "reset_password", 9))
    assert names(result) == ["Part 1", "Name a", "Name b"]
    first = result["stops"][1]
    assert (first["line"], first["code"]) == (5, "return make(user)")
    assert [item["end"] for item in result["stops"]] == [False, False, True]
    assert result["dropped"] == 0


@pytest.mark.parametrize("wrong", [
    stop("a", "c1", "app/users.py", "unrelated"),
    stop("a", "c1", "app/missing.py", "reset"),
    stop("a", "c1", "app/users.py", "missing"),
    stop("a", "nothing", "app/users.py", "reset"),
])
def test_a_connection_that_is_not_in_the_code_is_dropped(wrong):
    result = build(wrong, stop("b", "a", "app/routes.py", "reset_password"))
    assert result["dropped"] == 2
    assert result["stops"] == []


def test_another_function_with_the_same_name_is_not_a_connection():
    assert build(stop("a", "c1", "app/other.py", "lookalike"))["dropped"] == 1


def test_tests_are_not_stops():
    result = build(stop("a", "c1", "app/users.py", "reset"), stop("t", "a", "tests/test_users.py", "test_reset"))
    assert names(result) == ["Part 1", "Name a"]


def test_a_fastapi_dependency_with_its_own_name_is_followed():
    part = {"id": "app/routes.py::signed_in", "path": "app/routes.py", "qualname": "signed_in", "line_start": 12}
    result = build(stop("d", "c1", "app/routes.py", "<module>"), stop("m", "d", "app/routes.py", "me"), parts=[part])
    assert names(result) == ["Part 1", "Name d", "Name m"]


def test_changed_code_with_no_way_to_an_ending_is_listed():
    lost = {"id": "app/users.py::unrelated", "path": "app/users.py", "qualname": "unrelated", "line_start": 8}
    result = build(stop("a", "c1", "app/users.py", "reset"), parts=[SIGN, lost])
    assert [(part["name"], part["reached"]) for part in result["parts"]] == [("Part 1", True), ("Part 2", False)]


def test_a_changed_function_the_ai_skipped_keeps_its_own_name():
    result = build(starts=[])
    assert result["parts"][0]["name"] == "sign"


def test_a_changed_function_on_the_way_is_drawn_once():
    users = {"id": "app/users.py::reset", "path": "app/users.py", "qualname": "reset", "line_start": 4}
    result = build(
        stop("a", "c1", "app/users.py", "reset"), stop("b", "a", "app/routes.py", "reset_password"),
        stop("c", "c2", "app/routes.py", "reset_password"), parts=[SIGN, users])
    assert names(result)[:2] == ["Part 1", "Part 2"]
    assert [item["changed"] for item in result["stops"]] == [True, True, False]


def test_connections_in_a_circle_do_not_hang():
    circle = {"app/a.py": "def one():\n    return two()\n\n\ndef two():\n    return one()\n"}
    part = {"id": "app/a.py::one", "path": "app/a.py", "qualname": "one", "line_start": 1}
    answer = {"title": "T", "starts": [], "stops": [stop("a", "c1", "app/a.py", "two"), stop("b", "a", "app/a.py", "one")]}
    result = build_subway(answer, [part], circle)
    assert result["dropped"] == 0


def test_changed_parts_leave_out_tests_deleted_code_and_wrapping_functions():
    def symbol(path, qualname, **extra):
        return {"id": f"{path}::{qualname}", "path": path, "qualname": qualname, "line_start": 1, **extra}
    report = {"changed_symbols": [
        symbol("app/a.py", "make_router"), symbol("app/a.py", "make_router.login"),
        symbol("app/a.py", "old", change_type="deleted"), symbol("tests/test_a.py", "test_a")]}
    assert [part["qualname"] for part in changed_parts(report)] == ["make_router.login"]


def test_a_line_ends_at_the_page_a_person_uses_not_where_it_is_plugged_in():
    sources = {**SOURCES, "examples/app.py": "from app.routes import reset_password\n\n\ndef plug():\n    include(reset_password)\n"}
    answer = {"title": "T", "starts": [], "stops": [
        stop("a", "c1", "app/users.py", "reset"), stop("b", "a", "app/routes.py", "reset_password"),
        stop("e", "b", "examples/app.py", "plug")]}
    result = build_subway(answer, [SIGN], sources)
    assert [item["name"] for item in result["stops"] if item["end"]] == ["Name b"]
    assert result["others"] == []


@pytest.mark.parametrize("text, hard", [
    ("Make a pass to log in", False), ("Set token end time with UTC", True), ("Run get_user first", True),
    ("Change an item", False), ("Call getUser", True), ("Build the API answer", True)])
def test_programming_words_are_noticed(text, hard):
    assert bool(HARD_WORDS.search(text)) is hard


def test_only_texts_with_programming_words_are_asked_about_again():
    answer = {"title": "Keep logins safe", "starts": [{"id": "c1", "name": "Make a token", "say": "It ends on time."}], "stops": []}
    asked = []

    def ask(prompt, schema):
        asked.append(prompt)
        return {"texts": [{"number": 1, "text": "Make a pass"}, {"number": 9, "text": "Ignored"}]}
    assert simplify_words(answer, ask)["starts"][0]["name"] == "Make a pass"
    assert "Make a token" in asked[0] and "Keep logins safe" not in asked[0]
    simplify_words(answer, ask)
    assert len(asked) == 1


def test_the_ai_gets_only_python_files_inside_its_folder(tmp_path):
    folder = tmp_path / "work"
    folder.mkdir()
    _write_files(folder, {"app/a.py": b"x = 1\n", "../outside.py": b"bad\n", "c:evil.py": b"bad\n"})
    assert [path.relative_to(tmp_path).as_posix() for path in tmp_path.rglob("*.py")] == ["work/app/a.py"]


def test_the_ai_never_receives_keys(monkeypatch):
    for name in ("ANTHROPIC_API_KEY", "GITHUB_TOKEN", "CLAUDECODE"):
        monkeypatch.setenv(name, "secret")
    assert "secret" not in _environment().values()


STATS = {"app/cards.py": (
    "def weekly(rows):\n    return rows\n\n\n"
    "def weight(child):\n    return weekly(child)\n\n\n"
    "def height(child):\n    return weekly(child)\n\n\n"
    "def card(child):\n    return weight(child), height(child)\n"
)}


def stats(*stops, paths=()):
    """The shape of babybuddy #1160: a changed helper, two changed users of it, and one screen that shows both."""
    parts = [{"id": f"app/cards.py::{name}", "path": "app/cards.py", "qualname": name, "line_start": line, "impact_paths": [
        {"source": "target", "symbols": [f"app/cards.py::{step}" for step in path]} for path in paths if path[0] == name]}
        for name, line in [("weekly", 1), ("weight", 5), ("height", 9)]]
    starts = [{"id": f"c{number}", "name": f"Part {number}", "say": "It changed."} for number in (1, 2, 3)]
    return build_subway({"title": "A title", "starts": starts, "stops": list(stops)}, parts, STATS)


def test_every_changed_part_that_reaches_an_ending_has_a_line():
    result = stats(stop("w", "c2", "app/cards.py", "card", name="See weight"), stop("h", "c3", "app/cards.py", "card", name="See height"))
    assert names(result) == ["Part 2", "See weight", "Part 3", "See height"]
    assert [item["name"] for item in result["stops"] if item["end"]] == ["See weight", "See height"]


def test_an_ending_with_one_name_is_not_drawn_twice():
    result = stats(stop("w", "c2", "app/cards.py", "card", name="See the card"), stop("h", "c3", "app/cards.py", "card", name="See the card"))
    assert [item["name"] for item in result["stops"] if item["end"]] == ["See the card"]
    assert [part["leads_to"] for part in result["parts"]] == [None, None, "See the card"]


def test_a_link_impactlens_found_itself_joins_stops_on_the_map():
    screen = [stop("w", "c2", "app/cards.py", "card", name="See weight"), stop("h", "c3", "app/cards.py", "card", name="See height")]
    assert not stats(*screen)["parts"][0]["reached"]
    result = stats(*screen, paths=[("weekly", "weight", "card"), ("weekly", "height")])
    assert names(result) == ["Part 1", "Part 2", "See weight", "Part 3", "See height"]
    assert result["parts"][0]["reached"]
    assert result["stops"][1]["code"] == "return weekly(child)"


def test_a_link_impactlens_found_does_not_add_a_stop_the_ai_did_not_name():
    assert stats(paths=[("weekly", "card")])["stops"] == []


def test_a_marker_with_a_web_address_makes_a_page_and_other_markers_do_not():
    sources = {"app/pages.py": (
        "def sort(habits):\n    return habits\n\n\n"
        "@router.get('/export')\ndef export():\n    return sort([])\n\n\n"
        "@ui.page('/add')\ndef add_page():\n    return sort([])\n\n\n"
        "@cache.keep('habits')\ndef cached():\n    return sort([])\n\n\n"
        "def menu():\n    return export(), add_page(), cached()\n"
    )}
    part = {"id": "app/pages.py::sort", "path": "app/pages.py", "qualname": "sort", "line_start": 1}
    stops = [stop(name, "c1", "app/pages.py", name) for name in ("export", "add_page", "cached")]
    stops += [stop(f"menu {name}", name, "app/pages.py", "menu") for name in ("export", "add_page", "cached")]
    answer = {"title": "A title", "starts": [{"id": "c1", "name": "Sort", "say": "It changed."}], "stops": stops}
    result = build_subway(answer, [part], sources)
    assert [item["name"] for item in result["stops"] if item["end"]] == ["Name export", "Name add_page", "Name menu cached"]


def test_the_ai_can_only_use_the_names_it_was_given_for_changed_functions():
    starts = answer_shape(["c1", "c2"])["properties"]["starts"]["items"]["properties"]
    assert starts["id"]["enum"] == ["c1", "c2"]


@pytest.mark.parametrize(("marker", "found"), [("    @property\n", 1), ("    @cached_property\n", 1), ("", 0)])
def test_a_property_is_used_without_a_call_and_a_method_is_not(marker, found):
    sources = {"app/event.py": f"class Event:\n{marker}    def slug(self):\n        return 1\n\n\ndef export(event):\n    return event.slug\n"}
    part = {"id": "app/event.py::Event.slug", "path": "app/event.py", "qualname": "Event.slug", "line_start": 2}
    answer = {"title": "A title", "starts": [{"id": "c1", "name": "Shorten", "say": "It changed."}],
              "stops": [stop("a", "c1", "app/event.py", "export")]}
    result = build_subway(answer, [part], sources)
    assert (result["dropped"], sum(item["end"] for item in result["stops"])) == (1 - found, found)


def used_in(source, function, qualname="send", line=1):
    """Whether a use of ``qualname`` in app/mail.py is found in ``function`` of app/shop.py."""
    part = {"id": f"app/mail.py::{qualname}", "path": "app/mail.py", "qualname": qualname, "line_start": 1}
    mail = (
        "def send(user):\n    return user\n\n\n"
        "def guard(limit):\n    def wrap(function):\n        def check():\n            return function()\n        return check\n    return wrap\n\n\n"
        "class Button:\n    def __init__(self):\n        pass\n\n    def press(self):\n        pass\n"
    )
    answer = {"title": "A title", "starts": [], "stops": [stop("a", "c1", "app/shop.py", function, line)]}
    return build_subway(answer, [part], {"app/mail.py": mail.encode(), "app/shop.py": source.encode()})


@pytest.mark.parametrize("line", [
    "writer = send if user else print\n    writer(user)",
    "steps = [send, print]\n    return steps",
    "steps = {'mail': send}\n    return steps",
    "return send",
    "return run(user, [send])",
])
def test_a_function_handed_on_by_name_is_a_use(line):
    result = used_in(f"from .mail import send\n\n\ndef buy(user):\n    {line}\n", "buy")
    assert result["dropped"] == 0
    assert "send" in result["stops"][1]["code"]


@pytest.mark.parametrize("line", ["total = user.send", "send = 1", "return user.send", "return [user.send]"])
def test_a_value_that_only_shares_the_name_is_not_a_use(line):
    assert used_in(f"def buy(user):\n    {line}\n", "buy")["dropped"] == 1


def test_a_function_sent_to_a_worker_is_a_use():
    assert used_in("from .mail import send\n\n\ndef buy(user):\n    send.delay(user)\n", "buy")["dropped"] == 0


def test_calling_something_on_a_class_does_not_use_how_it_is_made():
    source = "from .mail import Button\n\n\ndef buy():\n    return Button.press(None)\n"
    assert used_in(source, "buy", "Button.__init__")["dropped"] == 1


def test_a_class_that_extends_the_changed_one_uses_how_it_is_made():
    source = "from .mail import Button as Plain\n\n\nclass Button(Plain):\n    {}\n\n\ndef show():\n    return Button()\n"
    assert used_in(source.format("pass"), "show", "Button.__init__")["dropped"] == 0
    assert used_in(source.format("def __init__(self):\n        pass"), "show", "Button.__init__")["dropped"] == 1


def test_a_marker_made_by_a_wrapper_leads_to_the_page_it_marks():
    source = "from .mail import guard\n\n\n@app.route('/files')\n@guard(\n    limit=3,\n)\ndef files():\n    return 1\n"
    result = used_in(source, "<module>", "guard.wrap.check", line=5)
    assert result["dropped"] == 0
    assert (result["stops"][1]["code"], result["stops"][1]["end"]) == ("@guard(", True)
    assert result["others"] == []


def test_code_outside_functions_is_not_confirmed_by_a_line_inside_one():
    source = "from .mail import send\n\n\ndef buy(user):\n    return send(user)\n"
    assert used_in(source, "<module>")["dropped"] == 1
    assert used_in(source + "\n\nsend(1)\n", "<module>")["stops"][1]["code"] == "send(1)"


def test_a_line_ends_at_every_function_even_when_only_one_is_a_known_page():
    source = "from .mail import send\n\n\n@app.get('/a')\ndef page():\n    send(1)\n\n\ndef sync():\n    send(2)\n\n\nJOBS = [send]\n"
    answer = {"title": "A title", "starts": [], "stops": [
        stop(name, "c1", "app/shop.py", name) for name in ("page", "sync", "<module>")]}
    part = {"id": "app/mail.py::send", "path": "app/mail.py", "qualname": "send", "line_start": 1}
    result = build_subway(answer, [part], {"app/mail.py": b"def send(user):\n    return user\n", "app/shop.py": source.encode()})
    assert [item["name"] for item in result["stops"] if item["end"]] == ["Name page", "Name sync"]
    assert [item["name"] for item in result["others"]] == ["Name <module>"]


@pytest.mark.parametrize("body", [
    "send = 0\n    return send",
    "send, other = 1, 2\n    return other",
    "for send in user:\n        jobs = [send]",
])
def test_a_variable_with_the_same_name_is_not_a_use(body):
    assert used_in(f"from .mail import send\n\n\ndef buy(user):\n    {body}\n", "buy")["dropped"] == 1
    assert used_in("from .mail import send\n\n\ndef buy(send):\n    return send\n", "buy")["dropped"] == 1


@pytest.mark.parametrize("line, found", [
    ("return self.press", True),
    ("self.action = Button.press", True),
    ("return self.other.press", False),
    ("return other.press", False),
])
def test_a_method_handed_on_by_its_own_class_is_a_use(line, found):
    source = f"class Button:\n    def press(self):\n        pass\n\n    def pick(self, other):\n        {line}\n"
    part = {"id": "app/ui.py::Button.press", "path": "app/ui.py", "qualname": "Button.press", "line_start": 2}
    answer = {"title": "A title", "starts": [], "stops": [stop("a", "c1", "app/ui.py", "Button.pick", 6)]}
    assert (build_subway(answer, [part], {"app/ui.py": source.encode()})["dropped"] == 0) is found


def test_a_value_on_another_class_is_not_a_method():
    source = "from .mail import Button\n\n\nclass Shop:\n    def buy(self):\n        return self.press\n"
    assert used_in(source, "Shop.buy", "Button.press")["dropped"] == 1
    assert used_in(source.replace("self.press", "Button.press"), "Shop.buy", "Button.press")["dropped"] == 0
