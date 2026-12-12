#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const { route, batchRoute, summarize, validateConfig, DEFAULT_MODELS } = require('../src/router');
const { explain } = require('../src/mcp');

const HELP = `MR-7 — route every prompt to the right model

Usage:
  mr7 route "<prompt>" [--policy cheapest|balanced|fastest|best] [--budget 0.01] [--json]
  mr7 explain "<prompt>" [--policy ...]
  mr7 batch <prompts.json|prompts.txt> [--policy ...] [--json]
  mr7 models [--json]
  mr7 init [mr7.config.json]     write a starter config you can edit
  mr7 validate <config.json>
  mr7 serve [--port 8787] [--config mr7.config.json]
  mr7 mcp                        MCP stdio server (4 tools)

Routing is local and deterministic. No prompt leaves your machine unless
you run "serve" with upstreams configured.`;

function flag(args, name, fallback) {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
}
function loadConfig(args) {
  const p = flag(args, 'config', fs.existsSync('mr7.config.json') ? 'mr7.config.json' : null);
  return p ? JSON.parse(fs.readFileSync(p, 'utf8')) : {};
}
function show(d) {
  console.log(`${d.model}  (${d.tier})  category=${d.category} complexity=${d.complexity}/100 policy=${d.policy}`);
  console.log(`  est. $${d.estCostUsd} vs $${d.baselineCostUsd} on ${d.baselineModel}  (${d.savingsPct}% cheaper)`);
  console.log(`  fallbacks: ${d.fallbacks.join(', ') || 'none'}`);
  console.log(`  why: ${d.reasons.join('; ')}`);
}

async function main(argv) {
  const [cmd, ...args] = argv;
  const json = args.includes('--json');
  const policy = flag(args, 'policy', undefined);
  if (!cmd || cmd === '--help' || cmd === '-h') { console.log(HELP); return; }

  if (cmd === 'route' || cmd === 'explain') {
    const prompt = args.find(a => !a.startsWith('--') && a !== policy);
    if (!prompt) throw new Error('give a prompt: mr7 route "your prompt"');
    const d = route({ prompt, policy, budgetUsd: flag(args, 'budget') ? +flag(args, 'budget') : undefined }, loadConfig(args));
    if (cmd === 'explain') console.log(explain(d));
    else if (json) console.log(JSON.stringify(d, null, 2));
    else show(d);
    return;
  }
  if (cmd === 'batch') {
    const file = args.find(a => !a.startsWith('--') && a !== policy);
    if (!file) throw new Error('give a prompts file (.json array or one prompt per line)');
    const raw = fs.readFileSync(file, 'utf8');
    const prompts = file.endsWith('.json') ? JSON.parse(raw) : raw.split('\n').map(s => s.trim()).filter(Boolean);
    const decisions = batchRoute(prompts.map(p => typeof p === 'string' ? { prompt: p, policy } : { ...p, policy: p.policy || policy }), loadConfig(args));
    if (json) console.log(JSON.stringify({ decisions, summary: summarize(decisions) }, null, 2));
    else {
      decisions.forEach((d, i) => console.log(`${i + 1}. ${d.model.padEnd(12)} ${d.category.padEnd(10)} $${d.estCostUsd}`));
      const s = summarize(decisions);
      console.log(`\n${s.count} prompts · est. $${s.estCostUsd} vs $${s.baselineCostUsd} always-premium (${s.savingsPct}% cheaper)`);
      console.log('by model:', Object.entries(s.byModel).map(([k, v]) => `${k}×${v}`).join('  '));
    }
    return;
  }
  if (cmd === 'models') {
    const models = loadConfig(args).models || DEFAULT_MODELS;
    if (json) console.log(JSON.stringify(models, null, 2));
    else for (const m of models)
      console.log(`${m.id.padEnd(12)} ${m.tier.padEnd(9)} ctx=${m.context}  $${m.inputPer1M}/$${m.outputPer1M} per 1M  ~${m.latencyMs}ms  quality=${m.quality}  ${m.caps.join(',')}`);
    return;
  }
  if (cmd === 'init') {
    const out = args.find(a => !a.startsWith('--')) || 'mr7.config.json';
    if (fs.existsSync(out)) throw new Error(`${out} already exists — not overwriting`);
    fs.writeFileSync(out, JSON.stringify({
      policy: 'balanced', defaultOutputTokens: 800,
      models: DEFAULT_MODELS,
      rules: [{ pattern: 'invoice|receipt', tier: 'mini' }],
      upstreams: { 'mini-1': { baseUrl: 'http://localhost:11434/v1', model: 'llama3.1' } },
    }, null, 2) + '\n');
    console.log(`wrote ${out} — edit prices/models, then: mr7 route "..." --config ${out}`);
    return;
  }
  if (cmd === 'validate') {
    const file = args.find(a => !a.startsWith('--'));
    const v = validateConfig(JSON.parse(fs.readFileSync(file, 'utf8')));
    console.log(v.ok ? 'config OK' : 'config problems:\n- ' + v.errors.join('\n- '));
    if (!v.ok) process.exitCode = 1;
    return;
  }
  if (cmd === 'serve') {
    const port = +(flag(args, 'port', 8787));
    const { createServer } = require('../src/server');
    createServer(loadConfig(args)).listen(port, () =>
      console.log(`MR-7 studio + API on http://localhost:${port}  (POST /v1/route, POST /v1/chat/completions)`));
    return;
  }
  if (cmd === 'mcp') { require('../src/mcp').serve(loadConfig(args)); return; }
  throw new Error(`unknown command: ${cmd}\n\n${HELP}`);
}

main(process.argv.slice(2)).catch(e => { console.error('mr7:', e.message); process.exit(1); });
