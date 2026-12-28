# Contributing

infradiagram is a small parser plus a diagram renderer. The useful place to add support is a new parser.

1. Put the parser in `src/infragraph/parsers/`.
2. Return nodes and edges through `infragraph.model.Graph`.
3. Add a fixture under `examples/` or `tests/` and a pytest case.
4. Keep sample files free of real credentials.

Run `pytest` before opening a change.

Please keep comments for things the code does not already say.
