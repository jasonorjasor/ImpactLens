"""The demo site's saved reports must use the current report format."""

import json
from pathlib import Path

from impactlens.api import AnalyzeResponse

DEMO = Path(__file__).resolve().parents[1] / "frontend" / "demo"


def test_saved_demo_reports_match_the_current_report_format():
    examples = json.loads((DEMO / "examples.json").read_text(encoding="utf-8"))
    assert {path.stem for path in (DEMO / "public" / "reports").glob("*.json")} == {item["id"] for item in examples}
    for example in examples:
        report = json.loads((DEMO / "public" / "reports" / f"{example['id']}.json").read_text(encoding="utf-8"))
        AnalyzeResponse.model_validate(report)
        assert example["url"] == f"{report['pull_request']['repository_url']}/pull/{report['pull_request']['number']}"
