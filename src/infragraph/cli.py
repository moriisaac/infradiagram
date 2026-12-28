from __future__ import annotations

from pathlib import Path

import typer

from infragraph.project import ProjectError, build_graph, read_path
from infragraph.render import render
from infragraph.style import load_style

app = typer.Typer(add_completion=False, no_args_is_help=True, help="Draw diagrams from infrastructure code.")


@app.command("render")
def render_cmd(
    path: Path = typer.Argument(..., exists=True, help="File or directory to read"),
    fmt: str = typer.Option("mermaid", "--format", "-f", help="mermaid, dot, or json"),
    group_by: str | None = typer.Option(None, "--group-by", help="folder, type, provider, scope, or tag:KEY"),
    style: Path | None = typer.Option(None, "--style", help="YAML style file"),
    output: Path | None = typer.Option(None, "--output", "-o", help="Write to this file"),
) -> None:
    try:
        files = read_path(path)
        parsed_style = load_style(style.read_text(encoding="utf-8")) if style else None
        graph = build_graph(files, style=parsed_style, group_by=group_by)
        text = render(graph, fmt)
    except (ProjectError, ValueError) as exc:
        typer.echo(str(exc), err=True)
        raise typer.Exit(code=1) from exc

    for warning in graph.warnings:
        typer.echo(f"warning: {warning}", err=True)

    if output:
        output.write_text(text, encoding="utf-8")
    else:
        typer.echo(text, nl=False)


@app.command("serve")
def serve_cmd(
    host: str = typer.Option("127.0.0.1", "--host"),
    port: int = typer.Option(43147, "--port"),
) -> None:
    import uvicorn

    uvicorn.run("infragraph.web:app", host=host, port=port, reload=False)
