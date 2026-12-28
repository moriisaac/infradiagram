from __future__ import annotations

from pathlib import Path

import typer

from infragraph.config import Config, find_config, read_config
from infragraph.project import ProjectError, build_graph, read_path
from infragraph.render import render
from infragraph.style import load_style

app = typer.Typer(add_completion=False, no_args_is_help=True, help="Draw diagrams from infrastructure code.")

SUFFIX_FORMATS = {".svg": "svg", ".mmd": "mermaid", ".mermaid": "mermaid", ".dot": "dot", ".gv": "dot", ".json": "json"}

PATH = typer.Argument(..., exists=True, help="File or directory to read")
GROUP_BY = typer.Option(None, "--group-by", help="folder, type, provider, scope, or tag:KEY")
STYLE = typer.Option(None, "--style", help="YAML style file")
OUTPUT = typer.Option(None, "--output", "-o", help="Write to this file")
CONFIG = typer.Option(None, "--config", "-c", help="Settings file; defaults to the nearest .infradiagram.yml")
NO_CONFIG = typer.Option(False, "--no-config", help="Ignore any .infradiagram.yml")
DIRECTION = typer.Option(None, "--direction", "-d", help="LR, RL, TB, or BT")


def _run(
    path: Path,
    fmt: str,
    group_by: str | None,
    style: Path | None,
    output: Path | None,
    config_path: Path | None,
    no_config: bool,
    direction: str | None,
) -> None:
    try:
        found = None if no_config else config_path or find_config(path)
        config = read_config(found) if found else Config()
        files = read_path(path, config)
        if output:
            target = output.resolve()
            root = path.resolve()
            if root.is_dir() and target.is_relative_to(root):
                files.pop(target.relative_to(root).as_posix(), None)
        parsed_style = load_style(style.read_text(encoding="utf-8")) if style else None
        graph = build_graph(files, style=parsed_style, group_by=group_by, config=config)
        text = render(graph, fmt, (direction or config.direction).upper())
    except (ProjectError, ValueError, OSError) as exc:
        typer.echo(str(exc), err=True)
        raise typer.Exit(code=1) from exc

    for warning in graph.warnings:
        typer.echo(f"warning: {warning}", err=True)

    if output:
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(text, encoding="utf-8")
    else:
        typer.echo(text, nl=False)


@app.command("draw")
def draw_cmd(
    path: Path = PATH,
    output: Path | None = OUTPUT,
    fmt: str | None = typer.Option(None, "--format", "-f", help="svg, mermaid, dot, or json; defaults to the output extension"),
    group_by: str | None = GROUP_BY,
    direction: str | None = DIRECTION,
    config: Path | None = CONFIG,
    no_config: bool = NO_CONFIG,
    style: Path | None = STYLE,
) -> None:
    """Draw a diagram locally. Writes SVG unless another format is chosen."""
    chosen = fmt or "svg"
    if not fmt and output:
        chosen = SUFFIX_FORMATS.get(output.suffix.lower())
        if not chosen:
            typer.echo(f"cannot tell the format of {output.name}; use .svg, .mmd, .dot, .json, or --format", err=True)
            raise typer.Exit(code=1)
    _run(path, chosen, group_by, style, output, config, no_config, direction)


@app.command("render")
def render_cmd(
    path: Path = PATH,
    fmt: str = typer.Option("mermaid", "--format", "-f", help="mermaid, dot, json, or svg"),
    group_by: str | None = GROUP_BY,
    style: Path | None = STYLE,
    output: Path | None = OUTPUT,
    direction: str | None = DIRECTION,
    config: Path | None = CONFIG,
    no_config: bool = NO_CONFIG,
) -> None:
    """Print a diagram as Mermaid, DOT, JSON, or SVG."""
    _run(path, fmt, group_by, style, output, config, no_config, direction)


@app.command("serve")
def serve_cmd(
    host: str = typer.Option("127.0.0.1", "--host"),
    port: int = typer.Option(43147, "--port"),
) -> None:
    import uvicorn

    uvicorn.run("infragraph.web:app", host=host, port=port, reload=False)
