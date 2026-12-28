import pytest

from infragraph.config import MASK, find_config, load_config, read_config
from infragraph.project import build_graph, read_path


def test_ignore_patterns():
    config = load_config("ignore:\n  - tests\n  - infra/legacy\n  - '*.bak.yaml'\n")
    assert config.ignores("tests/main.tf")
    assert config.ignores("modules/a/tests/main.tf")
    assert config.ignores("infra/legacy/main.tf")
    assert config.ignores("app.bak.yaml")
    assert not config.ignores("infra/prod/main.tf")


def test_config_is_found_up_to_the_repo_root(tmp_path):
    (tmp_path / ".infradiagram.yml").write_text("title: outside\n")
    repo = tmp_path / "repo"
    (repo / ".git").mkdir(parents=True)
    (repo / "infra").mkdir()
    assert find_config(repo / "infra") is None
    (repo / ".infradiagram.yml").write_text("title: inside\n")
    assert find_config(repo / "infra") == repo / ".infradiagram.yml"


def test_config_shapes_the_graph(tmp_path):
    (tmp_path / "main.tf").write_text(
        'resource "aws_vpc" "main" {\n  tags = { owner = "me@example.com", team = "core" }\n}\n'
        'resource "aws_subnet" "a" {\n  vpc_id = aws_vpc.main.id\n}\n'
    )
    (tmp_path / "skip").mkdir()
    (tmp_path / "skip" / "x.tf").write_text('resource "aws_s3_bucket" "skipped" {}\n')
    (tmp_path / ".infradiagram.yml").write_text(
        "title: Net\nignore: [skip]\ngroup_by: type\nredact:\n  tags: [team]\n  patterns: [email]\n"
    )
    config = read_config(tmp_path / ".infradiagram.yml")
    graph = build_graph(read_path(tmp_path, config), config=config)
    assert graph.title == "Net"
    assert {n.name for n in graph.nodes} == {"main", "a"}
    vpc = next(n for n in graph.nodes if n.name == "main")
    assert vpc.group == "Network"
    assert vpc.tags == {"owner": MASK, "team": MASK}


def test_redacted_ids_stay_unique_and_connected():
    files = {
        "a.yaml": "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: cfg-111111111111\n",
        "b.yaml": "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: cfg-222222222222\n",
    }
    graph = build_graph(files, config=load_config("redact:\n  patterns: [account_id]\n"))
    assert len({n.id for n in graph.nodes}) == 2
    assert all("1111" not in n.id + n.name for n in graph.nodes)


@pytest.mark.parametrize("text", ["unknown: 1", "direction: up", "group_by: nope", "redact: {patterns: ['(']}", "- a"])
def test_invalid_config_is_rejected(text):
    with pytest.raises(ValueError):
        load_config(text)


def test_api_applies_uploaded_config():
    from fastapi.testclient import TestClient

    from infragraph.web import app

    client = TestClient(app)
    config = "ignore: [old]\ngroup_by: type\ndirection: TB\nredact:\n  tags: [team]\n"
    assert client.post("/api/config", json={"content": config}).json()["direction"] == "TB"
    assert client.post("/api/config", json={"content": "nope: 1"}).status_code == 400
    files = [
        {"path": "repo/main.tf", "content": 'resource "aws_vpc" "main" {\n  tags = { team = "core" }\n}\n'},
        {"path": "repo/old/main.tf", "content": 'resource "aws_vpc" "old" {}\n'},
    ]
    body = client.post("/api/render", json={"files": files, "config": {"path": "repo/.infradiagram.yml", "content": config}}).json()
    assert [n["name"] for n in body["nodes"]] == ["main"]
    assert body["nodes"][0]["group"] == "Network"
    assert body["nodes"][0]["tags"]["team"] == MASK
    assert body["redacted"] and body["mermaid"].startswith("flowchart TB")
    body = client.post("/api/render", json={"files": files, "group_by": "none", "config": {"path": "repo/.infradiagram.yml", "content": config}}).json()
    assert body["nodes"][0]["group"] is None
