# MR-7 skill

Route a prompt to the right model before spending money on it.

## When to use
- An agent or app sends varied prompts (chat, code, extraction, reasoning)
  and should not pay premium-model prices for trivial ones.
- You want a cost estimate and a plain-English reason for a model choice.
- You want an OpenAI-compatible endpoint that picks the model per request.

## How
- CLI: `node bin/mr7.js route "<prompt>" [--policy cheapest|balanced|fastest|best] [--json]`
- Batch: `node bin/mr7.js batch prompts.json` — per-prompt decisions + savings summary.
- Proxy: `node bin/mr7.js serve --config mr7.config.json`, then POST
  `/v1/chat/completions` with `"model": "auto"` (or `/v1/route` for a dry run).
- MCP: `node bin/mr7.js mcp` — tools `mr7_route`, `mr7_batch`, `mr7_models`, `mr7_explain`.
- Library: `const { route } = require('./src/router')`.

## Notes
- Routing itself is local and free; prompts only leave the machine when the
  proxy forwards them to an upstream you configured.
- Default catalog prices are illustrative placeholders — set real models,
  prices and quality scores in the config (`mr7 init`) before trusting costs.
- Classification is heuristic; add regex rules in config for prompts it
  would misjudge.
