# Contributing

infradiagram is a small parser plus a diagram renderer. The useful place to add support is a new parser.

1. Put the parser in `src/infragraph/parsers/`.
2. Return nodes and edges through `infragraph.model.Graph`.
3. Add a fixture under `examples/` or `tests/` and a pytest case.
4. Keep sample files free of real credentials.

Run `pytest` before opening a change.

Please keep comments for things the code does not already say.

## Releasing

Maintainers release by updating `version` in `pyproject.toml` and pushing that change to `main`. Then create a matching tag and push it, for example `git tag v0.1.1` and `git push origin v0.1.1`.

The `publish-pypi.yml` workflow checks that the tag matches the package version, runs the tests, builds the source distribution and wheel, and publishes them to PyPI using Trusted Publishing. Running the workflow manually from GitHub Actions also publishes, so only do that for a version that has not been released yet.
