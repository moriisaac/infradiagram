import json

import pytest
from typer.testing import CliRunner

from infragraph.cli import app
from infragraph.project import build_graph
from infragraph.query import find_node, related, subgraph

TF = '''
resource "aws_vpc" "main" {}
resource "aws_subnet" "a" { vpc_id = aws_vpc.main.id }
resource "aws_instance" "web" { subnet_id = aws_subnet.a.id }
resource "aws_s3_bucket" "other" {}
'''


def test_dependencies_and_dependents():
    graph = build_graph({"main.tf": TF})
    assert related(graph, "aws_instance.web", "dependencies") == {"aws_subnet.a": 1, "aws_vpc.main": 2}
    assert related(graph, "aws_vpc.main", "dependents", depth=1) == {"aws_subnet.a": 1}
    assert subgraph(graph, "aws_subnet.a").node_ids() == {"aws_vpc.main", "aws_subnet.a", "aws_instance.web"}


def test_find_node():
    graph = build_graph({"main.tf": TF})
    assert find_node(graph, "web").id == "aws_instance.web"
    with pytest.raises(ValueError):
        find_node(graph, "missing")


def test_cli_focus(tmp_path):
    (tmp_path / "main.tf").write_text(TF)
    result = CliRunner().invoke(app, ["draw", str(tmp_path), "-f", "json", "--focus", "main", "--scope", "dependents"])
    assert result.exit_code == 0, result.output
    assert {n["name"] for n in json.loads(result.stdout)["nodes"]} == {"main", "a", "web"}
