from infragraph.diff import ADDED, MODIFIED, REMOVED, diff_graphs, focus
from infragraph.project import build_graph


def tf(body):
    return build_graph({"main.tf": body})


BASE = '''
resource "aws_vpc" "main" { cidr_block = "10.0.0.0/16" }
resource "aws_subnet" "a" { vpc_id = aws_vpc.main.id }
resource "aws_s3_bucket" "old" {}
'''
HEAD = '''
resource "aws_vpc" "main" { cidr_block = "10.1.0.0/16" }
resource "aws_subnet" "a" { vpc_id = aws_vpc.main.id }
resource "aws_instance" "web" { subnet_id = aws_subnet.a.id }
'''


def test_diff_marks_added_removed_and_modified():
    diff = diff_graphs(tf(BASE), tf(HEAD))
    status = {n.id: n.status for n in diff.nodes}
    assert status == {"aws_vpc.main": MODIFIED, "aws_instance.web": ADDED, "aws_s3_bucket.old": REMOVED}
    change = next(n for n in diff.nodes if n.id == "aws_vpc.main").changes[0]
    assert (change.path, change.before, change.after) == ("cidr_block", "10.0.0.0/16", "10.1.0.0/16")
    assert [(e.source, e.target, e.status) for e in diff.edges] == [("aws_instance.web", "aws_subnet.a", ADDED)]


def test_unchanged_graphs_have_no_diff():
    assert diff_graphs(tf(BASE), tf(BASE)).empty


def test_secret_values_are_hidden():
    def secret(value):
        return build_graph({"s.yaml": f"apiVersion: v1\nkind: Secret\nmetadata:\n  name: s\ndata:\n  pw: {value}\n"})
    change = diff_graphs(secret("aaa"), secret("bbb")).nodes[0].changes[0]
    assert change.before == change.after == "[hidden]"


def test_focus_keeps_changes_and_neighbors():
    extra = 'resource "aws_sqs_queue" "q" {}\n'
    diff = diff_graphs(tf(BASE + extra), tf(HEAD + extra))
    ids = focus(diff).node_ids()
    assert "aws_subnet.a" in ids and "aws_sqs_queue.q" not in ids


def test_cli_diff_against_a_git_ref(tmp_path):
    import json
    import subprocess

    from typer.testing import CliRunner

    from infragraph.cli import app

    def git(*args):
        subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", *args], cwd=tmp_path, check=True, capture_output=True)

    infra = tmp_path / "infra"
    infra.mkdir()
    (infra / "main.tf").write_text(BASE)
    (tmp_path / ".infradiagram.yml").write_text("redact:\n  patterns: [ip]\n")
    git("init", "-q")
    git("add", ".")
    git("commit", "-qm", "base")
    (infra / "main.tf").write_text(HEAD)

    runner = CliRunner()
    result = runner.invoke(app, ["diff", str(infra), "--base", "HEAD"])
    assert result.exit_code == 0, result.output
    assert "1 added, 1 modified, 1 removed" in result.stdout
    assert "Adds `aws_instance.web`" in result.stdout
    assert "10.1.0.0" not in result.stdout

    svg, summary = tmp_path / "out" / "diff.svg", tmp_path / "out" / "summary.md"
    assert runner.invoke(app, ["diff", str(infra), "-b", "HEAD", "-o", str(svg), "--summary", str(summary)]).exit_code == 0
    assert "#4f7a52" in svg.read_text() and "```mermaid" in summary.read_text()

    data = json.loads(runner.invoke(app, ["diff", str(infra), "-b", "HEAD", "-f", "json"]).stdout)
    assert len(data["nodes"]) == 3
    assert runner.invoke(app, ["diff", str(infra)]).exit_code == 1
    assert runner.invoke(app, ["diff", str(infra), "-b", "missing"]).exit_code == 1
