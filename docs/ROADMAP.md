# Roadmap

Ideas under consideration. Not commitments.

## Planned

- [ ] **Richer settings UX** — first-class skill/project settings for generator model, backend, and defaults beyond env + JSON files (e.g. discoverable config command, documented presets)

## Shipped

- [x] **MCP tool** — hosted at `https://prompt-improver.oweninnes.com/mcp` (`mcp/`). The server calls no model: `improve_prompt` hands the connected agent the generation instructions and `validate_prompt` checks the spec it writes. See [mcp/README.md](../mcp/README.md).
