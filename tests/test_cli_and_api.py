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
    assert "/static/workspace.js?v=" in response.text
    assert "/static/workspace.css?v=" in response.text
    assert response.headers["cache-control"] == "no-store"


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
    assert body["scan"]["kept"] == 1
    assert body["scan"]["ignored"] == 3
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


def test_api_keeps_only_real_infrastructure_in_a_large_repo():
    files = [{"path": f"repo/config/{i}.yaml", "content": "services:\n  web:\n    image: nginx\n"} for i in range(2000)]
    files += [{"path": f"repo/data/{i}.json", "content": '{"id": 1}'} for i in range(500)]
    files += [
        {"path": f"repo/k8s/{i}.yaml", "content": f"apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: app-{i}\n"}
        for i in range(1000)
    ]
    response = client.post("/api/render", json={"files": files, "group_by": "scope"})
    assert response.status_code == 200
    body = response.json()
    assert body["scan"]["kept"] == 1000
    assert len(body["nodes"]) == 1000


def test_api_keeps_kustomize_patches_without_api_version():
    files = [
        {"path": "kustomization.yaml", "content": "resources:\n  - cm.yaml\npatches:\n  - path: patch.yaml\n    target:\n      kind: ConfigMap\n      name: app\n"},
        {"path": "cm.yaml", "content": "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: app\n"},
        {"path": "patch.yaml", "content": "metadata:\n  labels:\n    team: core\n"},
    ]
    body = client.post("/api/render", json={"files": files}).json()
    assert body["scan"]["kept"] == 3
    assert body["nodes"][0]["tags"] == {"team": "core"}


def test_draw_writes_svg_and_follows_the_extension(tmp_path):
    source = str(ROOT / "examples" / "terraform-web")
    svg = tmp_path / "docs" / "arch.svg"
    assert runner.invoke(app, ["draw", source, "-o", str(svg)]).exit_code == 0
    assert svg.read_text().startswith("<svg")
    mmd = tmp_path / "arch.mmd"
    assert runner.invoke(app, ["draw", source, "-o", str(mmd), "-d", "tb"]).exit_code == 0
    assert mmd.read_text().startswith("flowchart TB")
    assert runner.invoke(app, ["draw", source, "-o", str(tmp_path / "arch.png")]).exit_code == 1


def test_draw_uses_repo_config(tmp_path):
    (tmp_path / "main.tf").write_text('resource "aws_vpc" "main" {}\n')
    (tmp_path / ".infradiagram.yml").write_text("direction: TB\ngroup_by: type\n")
    out = tmp_path / "arch.mmd"
    assert runner.invoke(app, ["draw", str(tmp_path), "-o", str(out)]).exit_code == 0
    assert out.read_text().startswith("flowchart TB") and "Network" in out.read_text()
    assert runner.invoke(app, ["draw", str(tmp_path), "-o", str(out), "--no-config"]).exit_code == 0
    assert out.read_text().startswith("flowchart LR")
    (tmp_path / ".infradiagram.yml").write_text("oops: 1\n")
    assert runner.invoke(app, ["draw", str(tmp_path)]).exit_code == 1
