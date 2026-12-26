import logging
import threading
from typing import Literal

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from .git_analyzer import analyze_change
from .git_reader import AnalysisGitError, AnalysisTimeoutError
from .github_pr import (
    PullRequestError, analyze_pull_request, fetch_pull_request, parse_pull_request_url, pull_request_ref,
)
from .repository_loader import (
    RepositoryLoadError,
    RepositoryTimeoutError,
    is_github_url,
    normalize_github_url,
    open_repository,
)
from .request_budget import AnalysisLimitExceeded, RequestDeadlineExceeded, check_deadline, request_deadline
from .resolution import ImportRootError, normalize_import_root
from .subway_ai import SubwayError, ai_available, draw_subway


app = FastAPI(title="ImpactLens API")
logger = logging.getLogger(__name__)
MAX_CONCURRENT_ANALYSES = 2
MAX_REQUEST_SECONDS = 120
MAX_SUBWAY_SECONDS = 360
analysis_slots = threading.BoundedSemaphore(MAX_CONCURRENT_ANALYSES)


class APIModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class AnalyzeRequest(BaseModel):
    repository: str = Field(min_length=1)
    base_commit: str = Field(min_length=1)
    target_commit: str = Field(min_length=1)
    import_root: str | None = Field(default=None, max_length=300)


class PullRequestAnalyzeRequest(BaseModel):
    pull_request_url: str = Field(min_length=1, max_length=500)
    import_root: str | None = Field(default=None, max_length=300)


class ImpactPath(APIModel):
    source: Literal["base", "target"]
    symbols: list[str]


class DiffLine(APIModel):
    kind: Literal["same", "added", "removed", "skipped"]
    old: int | None = None
    new: int | None = None
    text: str


class FunctionDiff(APIModel):
    added: int
    removed: int
    lines: list[DiffLine]
    truncated: bool = False


class ChangedSymbol(APIModel):
    id: str
    path: str
    qualname: str
    line_start: int
    line_end: int
    changed_lines: list[int]
    removed_lines: list[int] = Field(default_factory=list)
    change_type: Literal["added", "deleted", "renamed"] | None = None
    previous_id: str | None = None
    diff: FunctionDiff | None = None
    impact_paths: list[ImpactPath]


class AffectedRoute(APIModel):
    symbol_id: str
    method: str
    path: str
    registration: Literal["registered", "declared"]


class ImpactSummary(APIModel):
    affected_symbols: list[str]
    affected_routes: list[AffectedRoute]
    related_tests: list[str]


class AnalysisError(APIModel):
    source: Literal["base", "target"]
    path: str
    error: str


class AnalysisWarning(APIModel):
    source: Literal["base", "target"]
    path: str
    line: int = Field(ge=1)
    message: str


class ResolvedCommits(APIModel):
    base: str
    target: str | None


class SymbolLocation(APIModel):
    source: Literal["base", "target"]
    id: str
    path: str
    qualname: str
    line_start: int = Field(ge=1)
    line_end: int = Field(ge=1)
    signature: str | None = None
    description: str | None = None


class CallSite(APIModel):
    source: Literal["base", "target"]
    caller_id: str
    callee_id: str
    path: str
    line: int = Field(ge=1)
    line_end: int = Field(ge=1)
    column: int = Field(ge=0)
    expression: str
    resolution: Literal["local", "import"]
    code: str
    code_truncated: bool
    relationship: Literal["call", "fastapi_dependency"]
    receiver_annotation: str | None = None
    receiver_constructor: str | None = None
    receiver_line: int | None = Field(default=None, ge=1)


class TestLink(APIModel):
    kind: Literal["edited", "call", "import"]
    changed: str
    distance: int
    source: Literal["base", "target"]
    chain: list[str]


class TestSuggestion(APIModel):
    path: str
    reason: Literal["edited", "call", "import"]
    distance: int
    source: Literal["base", "target"]
    tests: list[str] | None = None
    via: list[str] | None = None
    links: list[TestLink] = []


class PullRequestInfo(APIModel):
    number: int
    title: str
    html_url: str
    state: Literal["open", "closed"]
    merged: bool
    draft: bool
    repository: str
    repository_url: str
    base_ref: str | None
    base_sha: str
    head_ref: str | None
    head_sha: str
    head_repository: str | None
    is_fork: bool
    github_changed_files: int | None
    merge_base: str
    compared_files: int


class ImportRootHint(APIModel):
    folder: str
    imports: int
    example: str


class EvidenceLimit(APIModel):
    resource: str
    limit: int


class SubwayPart(APIModel):
    name: str
    did: str
    path: str
    line: int = Field(ge=1)
    reached: bool
    leads_to: str | None = None


class SubwayStop(APIModel):
    id: str
    from_: str | None = Field(default=None, alias="from")
    name: str
    changed: bool
    did: str | None = None
    say: str
    path: str
    line: int = Field(ge=1)
    code: str | None = None
    icon: str | None = None
    end: bool


class SubwayOther(APIModel):
    name: str
    path: str
    line: int = Field(ge=1)


class SubwayMap(APIModel):
    title: str
    parts: list[SubwayPart]
    stops: list[SubwayStop]
    others: list[SubwayOther] = []
    dropped: int = 0


class AnalyzeResponse(ImpactSummary):
    schema_version: Literal[3]
    import_root: str | None = None
    resolved_commits: ResolvedCommits
    symbol_locations: list[SymbolLocation]
    call_sites: list[CallSite]
    repository_url: str | None = None
    base_commit: str
    target_commit: str
    changed_symbols: list[ChangedSymbol]
    evidence_paths: list[ImpactPath]
    evidence_limit: EvidenceLimit | None = None
    test_suggestions: list[TestSuggestion] = []
    test_links_limit: int | None = None
    changed_python_files: list[str] = []
    import_root_hint: ImportRootHint | None = None
    import_root_detected: ImportRootHint | None = None
    pull_request: PullRequestInfo | None = None
    subway: SubwayMap | None = None
    subway_available: bool | None = None
    historical_impact: ImpactSummary
    analysis_errors: list[AnalysisError]
    analysis_warnings: list[AnalysisWarning]


@app.get("/health")
def health():
    return {"status": "ok"}


def _clean_import_root(value):
    try:
        return normalize_import_root((value or "").strip() or None)
    except ImportRootError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


def _import_root_options(value):
    # An explicit "." keeps the repository root; only an empty field lets ImpactLens choose.
    import_root = _clean_import_root(value)
    return {"import_root": import_root} if (value or "").strip() else {"detect_import_root": True}


def _run_analysis(work, seconds=None):
    if not analysis_slots.acquire(blocking=False):
        raise HTTPException(status_code=503, detail="Analysis is busy. Try again shortly.")
    try:
        with request_deadline(seconds or MAX_REQUEST_SECONDS):
            report = work()
            check_deadline()
            if seconds is None and ai_available():
                report["subway_available"] = True
            return report
    except PullRequestError as error:
        raise HTTPException(status_code=error.status_code, detail=str(error)) from error
    except ImportRootError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    except SubwayError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error
    except AnalysisLimitExceeded as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except (RepositoryTimeoutError, AnalysisTimeoutError, RequestDeadlineExceeded) as error:
        raise HTTPException(status_code=504, detail=str(error)) from error
    except AnalysisGitError as error:
        logger.error(
            "Git failed during analysis: operation=%s exit_code=%s stderr=%s",
            error.operation, error.returncode, error.diagnostic_stderr or "(empty)",
        )
        raise HTTPException(status_code=500, detail=str(error)) from error
    except RepositoryLoadError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    finally:
        analysis_slots.release()


@app.post("/analyze", response_model=AnalyzeResponse, response_model_exclude_none=True)
def analyze_repository_change(request: AnalyzeRequest):
    if not is_github_url(request.repository):
        raise HTTPException(
            status_code=400,
            detail="repository must be a public HTTPS GitHub URL",
        )
    import_root_options = _import_root_options(request.import_root)

    def work():
        with open_repository(
            request.repository,
            request.base_commit,
            request.target_commit,
        ) as repository:
            report = analyze_change(
                repository,
                request.base_commit,
                request.target_commit,
                **import_root_options,
            )
            report["repository_url"] = normalize_github_url(request.repository).removesuffix(".git")
        return report

    return _run_analysis(work)


@app.post("/analyze-subway", response_model=SubwayMap, response_model_exclude_none=True)
def draw_subway_map(request: AnalyzeRequest):
    if not ai_available():
        raise HTTPException(status_code=404, detail="The subway map is turned off on this server.")
    if not is_github_url(request.repository):
        raise HTTPException(status_code=400, detail="repository must be a public HTTPS GitHub URL")
    import_root_options = _import_root_options(request.import_root)

    def work():
        with open_repository(request.repository, request.base_commit, request.target_commit) as repository:
            return draw_subway(repository, request.base_commit, request.target_commit, **import_root_options)

    return _run_analysis(work, MAX_SUBWAY_SECONDS)


@app.post("/analyze-pull-request", response_model=AnalyzeResponse, response_model_exclude_none=True)
def analyze_pull_request_link(request: PullRequestAnalyzeRequest):
    try:
        owner, repository_name, number = parse_pull_request_url(request.pull_request_url)
    except PullRequestError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    import_root_options = _import_root_options(request.import_root)

    def work():
        facts = fetch_pull_request(owner, repository_name, number)
        with open_repository(
            facts["repository_url"],
            facts["base_sha"],
            facts["head_sha"],
            fetch_refs=[pull_request_ref(number)],
        ) as repository:
            report = analyze_pull_request(repository, facts, **import_root_options)
        report["repository_url"] = facts["repository_url"]
        return report

    return _run_analysis(work)
