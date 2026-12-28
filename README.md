# infradiagram

infradiagram reads infrastructure code and draws the resources it finds, plus the references between them.

Its what I need, so I decided to have everyone be part of it and also use it where necessary!! Enjoy and contribute.

![infradiagram web UI showing a Terraform web app](docs/images/infradiagram-terraform.png)

It understands:

- Terraform `.tf` files
- CloudFormation YAML and JSON
- Kustomize (`kustomization.yaml` and the manifests it lists)

Output is Mermaid by default, so you can paste the diagram into Markdown. Graphviz DOT and JSON are also available.

## Install

The command is `infradiagram`. `infragraph` on PyPI is a different project.

Requires Python 3.10 or newer. Install 0.2.0 from [PyPI](https://pypi.org/project/infradiagram/):

```bash
pipx install infradiagram
# or
uv tool install infradiagram
```

To install the latest code from `main`:

```bash
pipx install git+https://github.com/moriisaac/infradiagram.git
# or
uv tool install git+https://github.com/moriisaac/infradiagram.git
```

From a checkout, for development:

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
```

## CLI

`draw` reads files on your machine and writes a diagram. The format follows the output extension.

```bash
infradiagram draw ./infra -o arch.svg
infradiagram draw ./infra -o arch.mmd --direction TB
infradiagram draw ./infra -o arch.json --group-by folder
```

`render` prints Mermaid unless you choose another format.

```bash
infradiagram render examples/terraform-web
infradiagram render examples/cloudformation-api --format dot
infradiagram render examples/kustomize-shop --format json
infradiagram render examples/terraform-web --group-by tag:Name
infradiagram render .
```

`--group-by` accepts `folder`, `type`, `provider`, `scope` (region or namespace), or `tag:KEY`.

Optional style file:

```yaml
title: Shop
hide:
  - aws_security_group
group_by: folder
```

```bash
infradiagram render examples/terraform-web --style style.yaml -o shop.mmd
```

## Diffs

`diff` compares two versions of your infrastructure and explains what changed.

```bash
infradiagram diff ./infra --base main
infradiagram diff ./infra --base origin/main -o diff.svg --summary diff.md
infradiagram diff ./prod --against ./staging
```

Added resources are green, modified ones amber, and removed ones red. The diagram shows the changed resources and their direct neighbors; pass `--full` to include everything. Secret values are never printed in the summary.

## GitHub Action

Add this workflow to comment on pull requests that change infrastructure. The comment explains the changes and includes a diagram, and the SVG is attached to the workflow run.

```yaml
name: infradiagram
on:
  pull_request:
    paths: ["**.tf", "**.yaml", "**.yml", "**.json", "**.template"]
permissions:
  contents: read
  pull-requests: write
jobs:
  diff:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: moriisaac/infradiagram@main
        with:
          path: infra
```

## Service view

The service view folds each Kubernetes workload and the resources around it into one card, hides boilerplate such as service accounts and IAM attachments, and links services that call each other through environment variables.

```bash
infradiagram draw ./infra --view services -o services.svg
```

Set `view: services` in `.infradiagram.yml` to make it the default, or pick Services in the web UI.

## Dependency queries

`--focus` draws one resource and what it connects to. `dependencies` follows what it relies on, and `dependents` follows what relies on it.

```bash
infradiagram draw ./infra --focus aws_db_instance.main --scope dependents -o impact.svg
infradiagram draw ./infra --focus web --scope dependencies --depth 2
```

In the web UI, select a resource and use Trace in the inspector.

## Checks

`check` looks for open network rules, public databases, wildcard IAM policies, privileged containers, missing limits and probes, unpinned images, and unused resources.

```bash
infradiagram check ./infra
infradiagram check ./infra --format sarif -o infradiagram.sarif --fail-on warning
```

It exits with code 1 when a finding reaches `--fail-on`, which defaults to `error`. Turn rules off in `.infradiagram.yml`:

```yaml
checks:
  disable: [orphan, missing-probe]
  fail_on: warning
```

The web UI marks resources with errors or warnings and lists the findings in the inspector.

## Repository settings

Commit a `.infradiagram.yml` at the root of your repository so everyone gets the same diagram. The CLI looks for it in the target folder and its parents, up to the repository root. The web UI uses it when the folder you load contains one.

```yaml
title: Payments platform
ignore:
  - tests
  - infra/legacy
  - "*.example.yaml"
hide:
  - ServiceAccount
group_by: folder
direction: LR
redact:
  tags:
    - owner
    - "*.internal/*"
  patterns:
    - ip
    - account_id
    - arn
    - email
    - "prod-[a-z0-9]+"
```

- `ignore` skips files or folders. Patterns are relative to the folder that holds `.infradiagram.yml`. A pattern without a slash matches any file or folder name.
- `hide` removes resources of those types.
- `group_by` takes the same values as `--group-by`.
- `direction` is `LR`, `RL`, `TB`, or `BT`.
- `redact.tags` masks the values of matching tags and labels. `redact.patterns` masks matches in names, sources, groups, and tag values. Use a built-in name (`ip`, `account_id`, `arn`, `email`) or a regular expression. When redaction is on, the web UI hides raw resource definitions.

Command-line flags override the file. Use `--config path` to pick another file or `--no-config` to skip it.

## Web UI

```bash
infradiagram serve
```

Open `http://127.0.0.1:43147`. Load a sample, drop files or a folder, or paste a manifest. The canvas can be panned and zoomed, and a resource can be clicked to see its definition and what it uses. Export SVG, PNG, JSON, Mermaid, or DOT from the header.

![infradiagram web UI showing a Kustomize shop overlay](docs/images/infradiagram-kustomize.png)

The face in the canvas corner is [visi](https://github.com/joshkim456/visi). It listens while you add files, works while the diagram is drawn, looks at a selected resource, and changes expression when the draw succeeds or fails. Rebuild it with `npm install --prefix face && npm run build --prefix face`.

## Tests

```bash
pytest
```

## Limits

infradiagram parses files. It does not run Terraform, CloudFormation, or `kustomize build`. A reference becomes an edge only when the target resource is in the same input. Unknown resource types still show up as nodes.

Folder reads skip `.git`, `.github`, `node_modules`, `.terraform`, `vendor`, lockfiles, and files that are not Terraform, CloudFormation, or Kubernetes. YAML and JSON files are kept only when their contents look like a CloudFormation template or a Kubernetes manifest. Those skipped files are not drawn as resources.
