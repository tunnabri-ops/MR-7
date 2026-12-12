'use strict';
/** Minimal MCP stdio server (JSON-RPC 2.0, newline-delimited). 4 tools. */
const readline = require('node:readline');
const { route, batchRoute, summarize, DEFAULT_MODELS } = require('./router');

const TOOLS = [
  { name: 'mr7_route', description: 'Route one prompt to the best model for a policy (cheapest/balanced/fastest/best). Returns model, cost estimate, savings vs always-premium, fallbacks and reasons.',
    inputSchema: { type: 'object', properties: { prompt: { type: 'string' }, policy: { type: 'string' }, budgetUsd: { type: 'number' }, maxTokens: { type: 'number' } }, required: ['prompt'] } },
  { name: 'mr7_batch', description: 'Route many prompts at once and summarise cost/savings by model and category.',
    inputSchema: { type: 'object', properties: { prompts: { type: 'array', items: { type: 'string' } }, policy: { type: 'string' } }, required: ['prompts'] } },
  { name: 'mr7_models', description: 'List the model catalog with tiers, context, prices, latency, quality and capabilities.',
    inputSchema: { type: 'object', properties: {} } },
  { name: 'mr7_explain', description: 'Explain a routing decision in plain sentences.',
    inputSchema: { type: 'object', properties: { prompt: { type: 'string' }, policy: { type: 'string' } }, required: ['prompt'] } },
];

function explain(d) {
  return `This looks like a ${d.category} task (complexity ${d.complexity}/100, ~${d.estInputTokens} input tokens). ` +
    `Under the ${d.policy} policy it routes to ${d.model} (${d.tier} tier), estimated at $${d.estCostUsd} ` +
    `versus $${d.baselineCostUsd} on ${d.baselineModel} — about ${d.savingsPct}% cheaper. ` +
    `Fallbacks if it fails: ${d.fallbacks.join(', ') || 'none'}. Reasons: ${d.reasons.join('; ')}.`;
}

function callTool(name, args = {}, config = {}) {
  if (name === 'mr7_route') return route({ prompt: args.prompt, policy: args.policy, budgetUsd: args.budgetUsd, maxTokens: args.maxTokens }, config);
  if (name === 'mr7_batch') {
    const decisions = batchRoute((args.prompts || []).map(p => ({ prompt: p, policy: args.policy })), config);
    return { decisions, summary: summarize(decisions) };
  }
  if (name === 'mr7_models') return { models: config.models || DEFAULT_MODELS };
  if (name === 'mr7_explain') return { explanation: explain(route({ prompt: args.prompt, policy: args.policy }, config)) };
  throw new Error(`unknown tool: ${name}`);
}

function handle(msg, config = {}) {
  if (msg.method === 'initialize') return { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'mr-7', version: '1.0.0' } };
  if (msg.method === 'tools/list') return { tools: TOOLS };
  if (msg.method === 'tools/call') {
    const out = callTool(msg.params.name, msg.params.arguments || {}, config);
    return { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] };
  }
  if (msg.method === 'ping') return {};
  throw new Error(`unknown method: ${msg.method}`);
}

function serve(config = {}) {
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', line => {
    if (!line.trim()) return;
    let msg; try { msg = JSON.parse(line); } catch { return; }
    if (msg.id === undefined) return; // notification
    try { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: handle(msg, config) }) + '\n'); }
    catch (e) { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: String(e.message || e) } }) + '\n'); }
  });
}

module.exports = { TOOLS, callTool, handle, explain, serve };
if (require.main === module) serve();
