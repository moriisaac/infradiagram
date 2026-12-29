import xml.etree.ElementTree as ET
from pathlib import Path

import pytest

from infragraph.project import build_graph, read_path
from infragraph.render import render
from infragraph.render.layout import layout

ROOT = Path(__file__).resolve().parents[1]


def graph_for(name, group_by=None):
    return build_graph(read_path(ROOT / "examples" / name), group_by=group_by)


@pytest.mark.parametrize("name", ["terraform-web", "cloudformation-api", "kustomize-shop"])
@pytest.mark.parametrize("direction", ["LR", "RL", "TB", "BT"])
def test_svg_is_valid_and_repeatable(name, direction):
    graph = graph_for(name)
    first = render(graph, "svg", direction)
    assert first == render(graph_for(name), "svg", direction)
    ET.fromstring(first)


def test_svg_escapes_names():
    graph = graph_for("terraform-web")
    graph.nodes[0].name = "<script>&"
    graph.title = "A & B"
    ET.fromstring(render(graph, "svg"))


def test_layout_cards_do_not_overlap():
    for group_by in (None, "type"):
        boxes = list(layout(graph_for("kustomize-shop", group_by), "BT").nodes.values())
        for i, a in enumerate(boxes):
            for b in boxes[i + 1:]:
                assert a.x + a.w <= b.x or b.x + b.w <= a.x or a.y + a.h <= b.y or b.y + b.h <= a.y


def test_direction_reaches_text_formats():
    graph = graph_for("terraform-web")
    assert render(graph, "mermaid", "TB").startswith("flowchart TB")
    assert "rankdir=RL" in render(graph, "dot", "RL")
    with pytest.raises(ValueError):
        render(graph, "svg", "up")
