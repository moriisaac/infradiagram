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
