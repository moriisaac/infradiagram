from __future__ import annotations

from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from infragraph.grouping import category_for, scopes_for
from infragraph.ingest import saw_git
from infragraph.project import ProjectError, build_graph, normalize_files, read_path, select_files
from infragraph.render import render
from infragraph.render.json_out import to_dict
from infragraph.style import Style, load_style

STATIC = Path(__file__).resolve().parent / "static"
MAX_FILES = 800
MAX_SCANNED_FILES = 30_000
MAX_FILE_BYTES = 200_000
MAX_TOTAL_BYTES = 8_000_000

app = FastAPI(title="infradiagram")
app.mount("/static", StaticFiles(directory=STATIC), name="static")


class FileIn(BaseModel):
    path: str
    content: str


class RenderIn(BaseModel):
    files: list[FileIn] = Field(default_factory=list)
    group_by: str | None = None
    style: str | None = None
    format: str = "mermaid"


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
def index() -> FileResponse:
    return FileResponse(STATIC / "index.html")


@app.get("/api/samples")
def list_samples() -> dict:
    return {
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
    files, skipped = select_files(incoming)
    if len(files) > MAX_FILES:
        raise HTTPException(status_code=413, detail=f"at most {MAX_FILES} infrastructure files")

    total = 0
    for path, content in files.items():
        raw = content.encode("utf-8")
        if len(raw) > MAX_FILE_BYTES:
            raise HTTPException(status_code=413, detail=f"{path} is too large")
        total += len(raw)
        if total > MAX_TOTAL_BYTES:
            raise HTTPException(status_code=413, detail="upload is too large")
    style = None
    if payload.style:
        try:
            style = load_style(payload.style)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"style file: {exc}") from exc

    try:
        graph = build_graph(files, style=style or Style(), group_by=payload.group_by or None)
        diagram = render(graph, payload.format if payload.format in {"mermaid", "dot", "json"} else "mermaid")
    except (ProjectError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    data = to_dict(graph)
    scopes = scopes_for(graph.nodes, files)
    for node in data["nodes"]:
        node["category"] = category_for(node["type"])
        node["scope"] = scopes[node["id"]]
    data["mermaid"] = render(graph, "mermaid")
    data["dot"] = render(graph, "dot")
    data["output"] = diagram
    data["scan"] = {
        "scanned": len(normalize_files(incoming)),
        "kept": len(files),
        "ignored": len(skipped),
        "git": saw_git(list(incoming)),
    }
    return data
