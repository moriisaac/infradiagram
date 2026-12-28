from __future__ import annotations

from pathlib import Path, PurePosixPath

from infragraph.grouping import apply_style, group_graph
from infragraph.model import Graph
from infragraph.parsers.cloudformation import looks_like_cloudformation, parse_cloudformation
from infragraph.parsers.kustomize import parse_kustomize
from infragraph.parsers.terraform import parse_terraform
from infragraph.style import Style

SKIP_DIRS = {".git", ".terraform", ".venv", "node_modules", "__pycache__", "dist", "build"}
TEXT_SUFFIXES = {".tf", ".yaml", ".yml", ".json", ".template"}


class ProjectError(Exception):
    pass


def read_path(root: Path) -> dict[str, str]:
    root = root.resolve()
    if not root.exists():
        raise ProjectError(f"{root} does not exist")
    files: dict[str, str] = {}
    if root.is_file():
        files[root.name] = root.read_text(encoding="utf-8")
        return files

    for path in sorted(root.rglob("*")):
        if not path.is_file():
            continue
        if any(part in SKIP_DIRS for part in path.parts):
            continue
        if path.suffix.lower() not in TEXT_SUFFIXES and path.name not in {
            "kustomization.yaml",
            "kustomization.yml",
            "Kustomization",
        }:
            continue
        rel = path.relative_to(root).as_posix()
        try:
            files[rel] = path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            continue
    return files


def normalize_files(files: dict[str, str]) -> dict[str, str]:
    clean = {}
    for raw, content in files.items():
        path = PurePosixPath(str(raw).replace("\\", "/"))
        parts = [p for p in path.parts if p not in ("", ".", "..")]
        if not parts:
            continue
        clean["/".join(parts)] = content
    return clean


def build_graph(files: dict[str, str], style: Style | None = None, group_by: str | None = None) -> Graph:
    files = normalize_files(files)
    if not files:
        raise ProjectError("no files to read")

    graph = Graph()
    tf_files = {p: c for p, c in files.items() if p.endswith(".tf")}
    if tf_files:
        parse_terraform(tf_files, graph)

    consumed = parse_kustomize(files, graph)

    cfn_files = {}
    for path, text in files.items():
        if path in consumed or path.endswith(".tf"):
            continue
        if looks_like_cloudformation(path, text):
            cfn_files[path] = text
    if cfn_files:
        parse_cloudformation(cfn_files, graph)

    if not graph.nodes:
        raise ProjectError("no Terraform, CloudFormation, or Kubernetes resources found")

    style = style or Style()
    apply_style(graph, style.hide, style.title)
    chosen = group_by or style.group_by
    if chosen:
        group_graph(graph, chosen)
    if not graph.nodes:
        raise ProjectError("every resource was hidden by the style file")
    return graph
