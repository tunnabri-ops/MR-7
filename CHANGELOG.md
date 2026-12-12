# Changelog

## 1.0.0 — 2026-12-12
- First release: deterministic prompt classification (category, complexity,
  capabilities, token estimate), policy scoring (cheapest/balanced/fastest/
  best) with complexity quality floor and log-scale cost comparison.
- Custom regex routing rules, budget flag, ordered fallbacks, batch routing
  with savings summary, failure cooldown health tracker.
- OpenAI-compatible proxy (`/v1/route`, `/v1/chat/completions`, `/v1/models`)
  with upstream fallback; keys read from environment variables only.
- CLI, web studio, MCP stdio server (4 tools), SKILL.md. 24 tests.
