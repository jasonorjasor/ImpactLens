"""Analyze the demo's pull requests again and save their reports.

python frontend/demo/build_reports.py
"""
import json
import sys
from pathlib import Path

DEMO = Path(__file__).resolve().parent
sys.path.insert(0, str(DEMO.parents[1]))

from impactlens.api import AnalyzeResponse, PullRequestAnalyzeRequest, analyze_pull_request_link  # noqa: E402


def main():
    for example in json.loads((DEMO / "examples.json").read_text(encoding="utf-8")):
        report = analyze_pull_request_link(PullRequestAnalyzeRequest(pull_request_url=example["url"]))
        text = AnalyzeResponse.model_validate(report).model_dump_json(exclude_none=True)
        (DEMO / "public" / "reports" / f"{example['id']}.json").write_text(text + "\n", encoding="utf-8")
        print(f"{example['id']}: {len(text) // 1024} KB")


if __name__ == "__main__":
    main()
