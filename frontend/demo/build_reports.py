"""Analyze the demo's pull requests again and save their reports.

python frontend/demo/build_reports.py

With IMPACTLENS_AI=claude, the subway maps are drawn again too. Otherwise the saved ones are kept.
"""
import json
import sys
from pathlib import Path

DEMO = Path(__file__).resolve().parent
sys.path.insert(0, str(DEMO.parents[1]))

from impactlens.api import (  # noqa: E402
    AnalyzeRequest, AnalyzeResponse, PullRequestAnalyzeRequest, analyze_pull_request_link, draw_subway_map,
)
from impactlens.subway_ai import ai_available  # noqa: E402


def main():
    for example in json.loads((DEMO / "examples.json").read_text(encoding="utf-8")):
        report = analyze_pull_request_link(PullRequestAnalyzeRequest(pull_request_url=example["url"]))
        report.pop("subway_available", None)
        path = DEMO / "public" / "reports" / f"{example['id']}.json"
        saved = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
        commits = report["resolved_commits"]
        if ai_available():
            report["subway"] = draw_subway_map(AnalyzeRequest(
                repository=report["repository_url"], base_commit=commits["base"], target_commit=commits["target"]))
        elif saved.get("resolved_commits") == commits and "subway" in saved:
            report["subway"] = saved["subway"]
        text = AnalyzeResponse.model_validate(report).model_dump_json(exclude_none=True, by_alias=True)
        path.write_text(text + "\n", encoding="utf-8")
        print(f"{example['id']}: {len(text) // 1024} KB")


if __name__ == "__main__":
    main()
