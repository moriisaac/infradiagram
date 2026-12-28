from pathlib import Path

from fastapi.testclient import TestClient
from typer.testing import CliRunner

from infragraph.cli import app
from infragraph.web import app as web_app

ROOT = Path(__file__).resolve().parents[1]
runner = CliRunner()
client = TestClient(web_app)


def test_cli_renders_example():
    result = runner.invoke(app, ["render", str(ROOT / "examples" / "terraform-web")])
    assert result.exit_code == 0
    assert "aws_vpc.main" in result.stdout


def test_cli_fails_on_empty_dir(tmp_path):
    result = runner.invoke(app, ["render", str(tmp_path)])
    assert result.exit_code == 1


def test_api_renders_sample_files():
    sample = client.get("/api/samples/terraform-web")
    assert sample.status_code == 200
    payload = {"files": sample.json()["files"]}
    response = client.post("/api/render", json=payload)
    assert response.status_code == 200
    body = response.json()
    assert "aws_instance.web" in body["mermaid"]
    assert body["dot"].startswith("digraph")


def test_api_rejects_empty_and_cross_site():
    empty = client.post("/api/render", json={"files": []})
    assert empty.status_code == 400

    blocked = client.post(
        "/api/render",
        json={"files": [{"path": "main.tf", "content": 'resource "aws_vpc" "main" {}'}]},
        headers={"sec-fetch-site": "cross-site"},
    )
    assert blocked.status_code == 403


def test_home_page():
    response = client.get("/")
    assert response.status_code == 200
    assert "infradiagram" in response.text


def test_folder_read_skips_git_and_lockfiles(tmp_path):
    (tmp_path / ".git").mkdir()
    (tmp_path / ".git" / "HEAD").write_text("ref: refs/heads/main\n", encoding="utf-8")
    (tmp_path / "package-lock.json").write_text("{}", encoding="utf-8")
    (tmp_path / "main.tf").write_text('resource "aws_vpc" "main" {}\n', encoding="utf-8")
    result = runner.invoke(app, ["render", str(tmp_path)])
    assert result.exit_code == 0
    assert "aws_vpc.main" in result.stdout
    assert "HEAD" not in result.stdout


def test_api_ignores_git_metadata_instead_of_drawing_it():
    response = client.post(
        "/api/render",
        json={
            "files": [
                {"path": "repo/.git/HEAD", "content": "ref: refs/heads/main\n"},
                {"path": "repo/.git/index", "content": "DIRC"},
                {"path": "repo/main.tf", "content": 'resource "aws_vpc" "main" {}\n'},
                {"path": "repo/notes.yaml", "content": "title: notes\n"},
            ]
        },
    )
    assert response.status_code == 200
    body = response.json()
    labels = [node["label"] for node in body["nodes"]]
    assert labels == ["aws_vpc.main"]
    assert body["scan"]["kept"] == 2
    assert body["scan"]["ignored"] == 2
    assert body["scan"]["git"] is True
    assert all("HEAD" not in node["id"] for node in body["nodes"])


def test_api_groups_by_type_and_scope():
    sample = client.get("/api/samples/terraform-web").json()["files"]
    by_type = client.post("/api/render", json={"files": sample, "group_by": "type"}).json()
    groups = {node["id"]: node["group"] for node in by_type["nodes"]}
    assert groups["aws_vpc.main"] == "Network"
    assert groups["aws_instance.web"] == "Compute"

    files = sample + [{"path": "provider.tf", "content": 'provider "aws" {\n  region = "eu-west-1"\n}\n'}]
    by_scope = client.post("/api/render", json={"files": files, "group_by": "scope"}).json()
    assert {node["group"] for node in by_scope["nodes"]} == {"eu-west-1"}
