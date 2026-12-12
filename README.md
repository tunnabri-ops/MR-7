# MR-7

**Route every prompt to the right model — locally, deterministically, with the reasons shown.**

Most agent traffic is easy: greetings, extraction, reformatting, small edits.
Sending all of it to your most expensive model is the default, and it is
wasteful. MR-7 classifies each prompt on your own machine (no network, no
keys, no telemetry), scores your model catalog against a policy, and picks
the cheapest model that is actually good enough for that prompt — then
tells you why, what it should cost, and what to fall back to.

Zero dependencies. Node ≥ 18. MIT.

![tests](https://img.shields.io/badge/tests-24%2F24-brightgreen) ![deps](https://img.shields.io/badge/dependencies-0-blue) ![license](https://img.shields.io/badge/license-MIT-green)

## Quick start

```bash
git clone https://github.com/tunnabri-ops/MR-7.git
cd MR-7
node bin/mr7.js route "hi there"
node bin/mr7.js route "Design a system architecture and prove the complexity trade-off step by step"
node bin/mr7.js explain "debug this Python function, stack trace attached"
node bin/mr7.js batch examples/prompts.json
node bin/mr7.js serve            # web studio + API on http://localhost:8787
npm test                          # 24 tests
```

```text
$ mr7 route "hi there"
nano-1  (nano)  category=chat complexity=10/100 policy=balanced
  est. $0.00016 vs $0.019212 on max-1  (99% cheaper)
  fallbacks: mini-1, standard-1, vision-1
  why: category=chat; complexity=10/100; policy=balanced; quality floor=50; nano-1 scored highest (…)
```

## How routing works

1. **Classify** — category (`chat` / `code` / `reasoning` / `extract` /
   `writing` / `vision`), a 0–100 complexity score, required capabilities
   (image parts and tool definitions are detected from the request itself),
   and an input-token estimate.
2. **Filter** — models must have the capabilities, enough context window,
   and not be in failure cooldown.
3. **Custom rules first** — your regex → model/tier rules win over scoring.
4. **Score** — a quality floor rises with complexity, so hard prompts cannot
   land on weak models; above the floor, extra quality earns diminishing
   credit. Cost is compared on a log scale, because 10× cheaper matters
   far more than 10% cheaper.
5. **Explain** — every decision returns the model, tier, estimated cost,
   cost versus always-premium, savings %, budget flag, ordered fallbacks,
   and human-readable reasons.

Policies: `cheapest`, `balanced` (default), `fastest`, `best`.

## Use it as a proxy (OpenAI-compatible)

Point any OpenAI-compatible client at MR-7 and send `"model": "auto"`:

```bash
node bin/mr7.js init            # writes mr7.config.json — edit models/prices/upstreams
node bin/mr7.js serve --config mr7.config.json --port 8787
curl http://localhost:8787/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{"model":"auto","messages":[{"role":"user","content":"hi"}]}'
```

| Endpoint | What it does |
|---|---|
| `POST /v1/route` | Dry-run decision. Nothing is sent to any provider. |
| `POST /v1/chat/completions` | Route, then forward to that model's upstream; on upstream 5xx, cool it down and try the next fallback. Response carries `x-mr7-model` and `x-mr7-decision` headers. Pin a real model id instead of `auto` to bypass routing. |
| `GET /v1/models` | The catalog, OpenAI-style. |
| `GET /health`, `GET /` | Health check and the web studio. |

Upstreams are configured per model — any OpenAI-compatible endpoint works,
including a local Ollama/LM Studio server with no key at all:

```json
{
  "policy": "balanced",
  "upstreams": {
    "mini-1": { "baseUrl": "http://localhost:11434/v1", "model": "llama3.1" },
    "pro-1":  { "baseUrl": "https://api.example.com/v1", "model": "their-pro-model", "apiKeyEnv": "EXAMPLE_API_KEY" }
  }
}
```

API keys are read from the named environment variable at request time and
are never stored in the config file.

## Use it as a library

```js
const { route, batchRoute, summarize } = require('./src/router');

route('extract every date and return JSON');
// { model: 'nano-1', tier: 'nano', category: 'extract', complexity: 10,
//   estCostUsd: …, savingsPct: …, fallbacks: […], reasons: […] }

const summary = summarize(batchRoute(['hi', 'prove this theorem step by step']));
```

## Use it from an AI agent (MCP)

```bash
node bin/mr7.js mcp   # stdio MCP server
```

Tools: `mr7_route`, `mr7_batch`, `mr7_models`, `mr7_explain` — so an agent
can ask "which model should handle this, and what will it cost?" before it
spends anything. See [SKILL.md](SKILL.md).

## CLI

```text
mr7 route "<prompt>" [--policy cheapest|balanced|fastest|best] [--budget 0.01] [--json]
mr7 explain "<prompt>"
mr7 batch <prompts.json|prompts.txt> [--json]
mr7 models [--json]
mr7 init [mr7.config.json]
mr7 validate <config.json>
mr7 serve [--port 8787] [--config mr7.config.json]
mr7 mcp
```

## Configuration

`mr7 init` writes a starter config: the model catalog (id, tier, context,
input/output price per 1M tokens, typical latency, 0–100 quality score,
capabilities), custom rules, policy, and upstreams. **The default catalog
uses illustrative placeholder models and prices** (`nano-1`, `mini-1`, …) —
replace them with your real providers and prices; routing quality is only
as honest as the numbers you give it.

## Honest limits

- Classification is transparent heuristics (signals + length + structure),
  not a trained model. It is fast, free, private and explainable — and it
  will occasionally misjudge a prompt. Custom rules exist for exactly that.
- Token and cost figures are estimates (chars÷4 heuristic; your configured
  prices; assumed output length). They are for routing decisions and
  budgeting, not billing.
- The proxy forwards OpenAI-style chat completions (including streaming
  pass-through). It does not translate between provider dialects
  (Anthropic/Gemini native formats), manage provider accounts, or store
  usage history.
- Quality scores are yours to set. MR-7 cannot know how good a model is;
  it can only enforce the trade-offs you describe.

## Project layout

```text
src/router.js    classification, scoring, rules, batch, health/cooldown
src/server.js    OpenAI-compatible proxy + studio server
src/mcp.js       MCP stdio server (4 tools)
bin/mr7.js       CLI
web/index.html   web studio (served by `mr7 serve`)
test/            24 tests, node:test, no dependencies
examples/        sample prompts + config
```

## License

MIT. Inspired by [weave-os/router](https://github.com/weave-os/router) —
an original implementation of the model-routing idea; no code, name, or
assets copied.
