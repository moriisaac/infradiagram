from pathlib import Path

from infragraph.project import build_graph, read_path
from infragraph.render import render

ROOT = Path(__file__).resolve().parents[1]


def graph_for(name: str):
    return build_graph(read_path(ROOT / "examples" / name))


def test_terraform_finds_resources_and_references():
    graph = graph_for("terraform-web")
    ids = graph.node_ids()
    assert "aws_vpc.main" in ids
    assert "aws_instance.web" in ids
    edges = {(e.source, e.target) for e in graph.edges}
    assert ("aws_subnet.app", "aws_vpc.main") in edges
    assert ("aws_instance.web", "aws_subnet.app") in edges
    assert ("aws_instance.web", "aws_security_group.web") in edges
    vpc = next(n for n in graph.nodes if n.id == "aws_vpc.main")
    assert vpc.tags.get("Name") == "shop"


def test_cloudformation_follows_ref_getatt_and_dependson():
    graph = graph_for("cloudformation-api")
    ids = graph.node_ids()
    assert ids == {"ApiRole", "DataBucket", "ApiFunction"}
    edges = {(e.source, e.target, e.kind) for e in graph.edges}
    assert ("ApiFunction", "ApiRole", "reference") in edges
    assert ("ApiFunction", "DataBucket", "reference") in edges
    assert ("ApiFunction", "ApiRole", "depends_on") in edges


def test_kustomize_links_service_and_config():
    graph = graph_for("kustomize-shop")
    ids = graph.node_ids()
    assert "Deployment/shop" in ids
    assert "Service/shop" in ids
    assert "ConfigMap/shop-config" in ids
    assert "Secret/shop-secret" in ids
    edges = {(e.source, e.target, e.kind) for e in graph.edges}
    assert ("Service/shop", "Deployment/shop", "selector") in edges
    assert ("Deployment/shop", "ConfigMap/shop-config", "reference") in edges
    assert ("Deployment/shop", "Secret/shop-secret", "reference") in edges


def test_group_by_tag_and_mermaid_output():
    graph = build_graph(read_path(ROOT / "examples" / "terraform-web"), group_by="tag:Name")
    assert all(node.group == "shop" for node in graph.nodes)
    text = render(graph, "mermaid")
    assert "flowchart LR" in text
    assert "aws_instance.web" in text
    assert "subgraph" in text


def test_style_can_hide_a_type():
    from infragraph.style import Style

    graph = build_graph(
        read_path(ROOT / "examples" / "terraform-web"),
        style=Style(hide=["aws_s3_bucket"]),
    )
    assert "aws_s3_bucket.assets" not in graph.node_ids()


def test_terraform_modules_can_reuse_addresses():
    module = 'resource "aws_vpc" "main" {}\nresource "aws_subnet" "app" {\n  vpc_id = aws_vpc.main.id\n}\n'
    graph = build_graph({"a/main.tf": module, "b/main.tf": module})
    assert len(graph.nodes) == 4
    assert not graph.warnings
    edges = {(e.source, e.target) for e in graph.edges}
    assert edges == {("a:aws_subnet.app", "a:aws_vpc.main"), ("b:aws_subnet.app", "b:aws_vpc.main")}
