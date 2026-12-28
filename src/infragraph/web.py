from __future__ import annotations

import hashlib
import re
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from infragraph.checks import run_checks
from infragraph.config import MASK, VIEWS, Config, load_config
from infragraph.grouping import category_for, scopes_for
from infragraph.ingest import normalize_path, saw_git
from infragraph.project import ProjectError, build_graph, normalize_files, read_path, select_files
from infragraph.render import render
from infragraph.render.json_out import to_dict
from infragraph.services import owner_of, service_view
from infragraph.style import Style, load_style

STATIC = Path(__file__).resolve().parent / "static"
MAX_FILES = 5_000
MAX_SCANNED_FILES = 30_000
MAX_FILE_BYTES = 1_000_000
MAX_TOTAL_BYTES = 32_000_000

API_VERSION = 5
ASSET = re.compile(r'"/static/([\w.-]+\.(?:css|js))"')

app = FastAPI(title="infradiagram")
app.mount("/static", StaticFiles(directory=STATIC), name="static")


@app.middleware("http")
async def revalidate(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("Cache-Control", "no-cache")
    return response


def _versioned(match: re.Match) -> str:
    name = match.group(1)
    digest = hashlib.sha256((STATIC / name).read_bytes()).hexdigest()[:12]
    return f'"/static/{name}?v={digest}"'


class FileIn(BaseModel):
    path: str
    content: str


class RenderIn(BaseModel):
    files: list[FileIn] = Field(default_factory=list)
    group_by: str | None = None
    style: str | None = None
    config: FileIn | None = None
    view: str | None = None
    format: str = "mermaid"


class ConfigIn(BaseModel):
    content: str


def _config(text: str) -> Config:
    if len(text) > 100_000:
        raise HTTPException(status_code=413, detail=".infradiagram.yml is too large")
    try:
        return load_config(text)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=f".infradiagram.yml: {exc}") from exc


@app.post("/api/config")
def api_config(payload: ConfigIn, request: Request) -> dict:
    _check_site(request)
    config = _config(payload.content)
    return {"title": config.title, "group_by": config.group_by, "direction": config.direction, "ignore": config.ignore, "view": config.view}


def _examples_dir() -> Path:
    here = Path(__file__).resolve()
    for candidate in (here.parent / "examples", here.parents[2] / "examples", Path.cwd() / "examples"):
        if candidate.is_dir():
            return candidate
    raise HTTPException(status_code=500, detail="examples directory is missing")


SAMPLES = {
    "terraform-web": {
        "label": "Terraform web app",
        "detail": "A VPC, subnet, security group, web instance, and asset bucket.",
        "tech": "TF",
    },
    "cloudformation-api": {
        "label": "CloudFormation API stack",
        "detail": "A function, the role it assumes, and the bucket it reads.",
        "tech": "CFN",
    },
    "kustomize-shop": {
        "label": "Kustomize shop overlay",
        "detail": "A deployment, service, config map, and secret.",
        "tech": "K8S",
    },
}


def _check_site(request: Request) -> None:
    site = request.headers.get("sec-fetch-site")
    if site and site not in {"same-origin", "none"}:
        raise HTTPException(status_code=403, detail="cross-site request blocked")


@app.get("/")
def index() -> HTMLResponse:
    html = (STATIC / "index.html").read_text(encoding="utf-8")
    return HTMLResponse(ASSET.sub(_versioned, html), headers={"Cache-Control": "no-store"})


@app.get("/api/samples")
def list_samples() -> dict:
    return {
        "api": API_VERSION,
        "samples": [
            {"id": key, "label": sample["label"], "detail": sample["detail"], "tech": sample["tech"]}
            for key, sample in SAMPLES.items()
        ]
    }


@app.get("/api/samples/{sample_id}")
def get_sample(sample_id: str) -> dict:
    if sample_id not in SAMPLES:
        raise HTTPException(status_code=404, detail="unknown sample")
    folder = _examples_dir() / sample_id
    if not folder.is_dir():
        raise HTTPException(status_code=404, detail="sample files are missing")
    files = read_path(folder)
    return {
        "id": sample_id,
        "label": SAMPLES[sample_id]["label"],
        "files": [{"path": path, "content": content} for path, content in files.items()],
    }


@app.post("/api/render")
def api_render(payload: RenderIn, request: Request) -> dict:
    _check_site(request)
    if not payload.files:
        raise HTTPException(status_code=400, detail="add at least one file")
    if len(payload.files) > MAX_SCANNED_FILES:
        raise HTTPException(status_code=413, detail=f"at most {MAX_SCANNED_FILES} files")

    incoming: dict[str, str] = {}
    for item in payload.files:
        incoming[item.path] = item.content
    config = Config()
    if payload.config:
        config = _config(payload.config.content)
        base = normalize_path(payload.config.path).rpartition("/")[0]
        prefix = f"{base}/" if base else ""
        for path in list(incoming):
            clean = normalize_path(path)
            if clean.startswith(prefix) and config.ignores(clean[len(prefix):]):
                del incoming[path]
    files, skipped = select_files(incoming)
    if len(files) > MAX_FILES:
        raise HTTPException(
            status_code=413,
            detail=f"This upload has {len(files):,} infrastructure files. The limit is {MAX_FILES:,}. Try a smaller folder.",
        )

    total = 0
    oversized = []
    for path, content in files.items():
        size = len(content.encode("utf-8"))
        if size > MAX_FILE_BYTES:
            oversized.append(path)
            continue
        total += size
        if total > MAX_TOTAL_BYTES:
            raise HTTPException(status_code=413, detail="This upload is larger than 32 MB. Try a smaller folder.")
    for path in oversized:
        del files[path]
    style = None
    if payload.style:
        try:
            style = load_style(payload.style)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"style file: {exc}") from exc

    fmt = payload.format if payload.format in {"mermaid", "dot", "json"} else "mermaid"
    try:
        if payload.group_by == "none":
            config.group_by = None
            payload.group_by = None
        graph = build_graph(files, style=style or Style(), group_by=payload.group_by or None, config=config)
        findings: dict[str, list[dict]] = {}
        for finding in run_checks(graph, config.disable_checks):
            message = finding.message
            for pattern in config.redact_patterns:
                message = pattern.sub(MASK, message)
            findings.setdefault(finding.node, []).append({"rule": finding.rule, "severity": finding.severity, "message": message})
        lens = payload.view or config.view
        if lens not in VIEWS:
            raise ValueError("view must be resources or services")
        if lens == "services":
            graph = service_view(graph)
    except (ProjectError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    for path in oversized:
        graph.warn(f"skipped {path}: larger than 1 MB")

    data = to_dict(graph)
    scopes = scopes_for(graph.nodes, files)
    for node, source in zip(data["nodes"], graph.nodes):
        node["category"] = category_for(node["type"])
        node["scope"] = scopes[node["id"]]
        if source.provider == "service":
            node["owner"] = owner_of(source)
            ids = source.body.get("ids", [])
        else:
            ids = [source.id]
        found = [f for i in ids for f in findings.get(i, [])]
        if found:
            node["findings"] = found
    data["api"] = API_VERSION
    data["direction"] = config.direction
    data["redacted"] = bool(config.redact_tags or config.redact_patterns)
    data["mermaid"] = render(graph, "mermaid", config.direction)
    data["dot"] = render(graph, "dot", config.direction)
    data["output"] = data[fmt] if fmt in data else render(graph, fmt, config.direction)
    data["scan"] = {
        "scanned": len(normalize_files(incoming)),
        "kept": len(files),
        "ignored": len(skipped),
        "git": saw_git(list(incoming)),
    }
    return data
