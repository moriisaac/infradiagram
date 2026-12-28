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
