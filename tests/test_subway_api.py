"""The subway endpoint is off by default, and never runs the AI unless this computer turned it on."""

import subprocess

import pytest
from fastapi.testclient import TestClient

from impactlens import api, subway_ai
from impactlens.subway_ai import SubwayError, ask_claude, draw_subway

REQUEST = {"repository": "https://github.com/a/b", "base_commit": "1", "target_commit": "2"}
client = TestClient(api.app)


def test_the_subway_map_is_off_by_default(monkeypatch):
    monkeypatch.delenv("IMPACTLENS_AI", raising=False)
    monkeypatch.setattr(api, "draw_subway", lambda *_, **__: pytest.fail("the AI was asked"))
    assert client.post("/analyze-subway", json=REQUEST).status_code == 404


def test_only_public_github_addresses_are_accepted(monkeypatch):
    monkeypatch.setattr(api, "ai_available", lambda: True)
    assert client.post("/analyze-subway", json={**REQUEST, "repository": "C:/private"}).status_code == 400


def test_a_failed_ai_answer_is_explained(monkeypatch, tmp_path):
    monkeypatch.setattr(subway_ai.shutil, "which", lambda _: "claude")

    def slow(*_, **__):
        raise subprocess.TimeoutExpired("claude", 1)
    for run, message in ((slow, "too long"), (lambda *_, **__: "not json", "did not answer"), (lambda *_, **__: '{"is_error": true}', "usage left")):
        monkeypatch.setattr(subway_ai, "run_in_folder", run)
        with pytest.raises(SubwayError, match=message):
            ask_claude("prompt", tmp_path, {})


def test_a_change_is_drawn_from_a_repository(tmp_path):
    def git(*arguments):
        return subprocess.run(["git", "-C", str(tmp_path), "-c", "user.name=t", "-c", "user.email=t@example.com", *arguments],
                              check=True, capture_output=True, text=True).stdout.strip()
    git("init", "-q")
    code = "def price(x):\n    return x\n\n\ndef total(x):\n    return price(x)\n"
    (tmp_path / "shop.py").write_text(code, encoding="utf-8")
    git("add", ".")
    git("commit", "-qm", "one")
    (tmp_path / "shop.py").write_text(code.replace("return x\n", "return x + 1\n", 1), encoding="utf-8")
    git("commit", "-qam", "two")
    seen = []

    def ask(prompt, folder, schema):
        seen.append(((folder and [path.name for path in subway_ai.Path(folder).rglob("*") if path.is_file()]), prompt))
        return {"title": "Charge one more", "starts": [{"id": "c1", "name": "Set the price", "say": "One more is added."}],
                "stops": [{"id": "s", "from": "c1", "name": "Add it all up", "say": "It needs the price.", "file": "shop.py",
                           "line": 6, "function": "total", "icon": "list"}]}
    result = draw_subway(tmp_path, "HEAD^", "HEAD", ask=ask)
    assert [stop["name"] for stop in result["stops"]] == ["Set the price", "Add it all up"]
    assert seen[0][0] == ["shop.py"]
    assert "c1: price in shop.py, line 1" in seen[0][1]
    api.SubwayMap.model_validate(result)


def test_a_change_with_nothing_to_draw_says_so(monkeypatch):
    monkeypatch.setattr(subway_ai, "analyze_change", lambda *_, **__: {"changed_symbols": []})
    with pytest.raises(SubwayError, match="nothing to draw"):
        draw_subway("anywhere", "1", "2")
