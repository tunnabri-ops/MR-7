'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { estimateTokens, classify, estimateCost, validateConfig, route, batchRoute, summarize, HealthTracker, DEFAULT_MODELS } = require('../src/router');
const { createServer } = require('../src/server');
const { handle, callTool, explain } = require('../src/mcp');

test('token estimate scales with length and counts CJK', () => {
  assert.equal(estimateTokens(''), 0);
  assert.ok(estimateTokens('hello world, this is a test') >= 5);
  assert.ok(estimateTokens('你好世界你好世界') >= 8);
});

test('classifies code, reasoning, extract, writing, chat', () => {
  assert.equal(classify('debug this python function, stack trace attached').category, 'code');
  assert.equal(classify('prove this theorem step by step').category, 'reasoning');
  assert.equal(classify('extract all dates and convert to json').category, 'extract');
  assert.equal(classify('write a cover letter for a designer').category, 'writing');
  assert.equal(classify('hello, how are you today?').category, 'chat');
});

test('image part forces vision capability', () => {
  const c = classify({ messages: [{ role: 'user', content: [{ type: 'text', text: 'what is this' }, { type: 'image_url', image_url: { url: 'x' } }] }] });
  assert.equal(c.category, 'vision');
  assert.ok(c.requiredCaps.includes('vision'));
});

test('tools array adds tools capability', () => {
  const c = classify({ messages: [{ role: 'user', content: 'hi' }], tools: [{ type: 'function' }] });
  assert.ok(c.requiredCaps.includes('tools'));
});

test('trivial chat routes to a cheap tier, not premium', () => {
  const d = route('hi there');
  assert.ok(['nano', 'mini'].includes(d.tier), d.model);
  assert.ok(d.savingsPct > 80);
});

test('hard reasoning routes to pro or max under balanced', () => {
  const d = route('Design a system architecture and prove the algorithm complexity trade-off step by step for the entire production codebase migration. Why does it fail? Analyse the root cause.');
  assert.ok(['pro', 'max'].includes(d.tier), d.model);
});

test('cheapest policy costs no more than best policy', () => {
  const p = 'refactor this typescript api endpoint and write unit tests for the exception handling';
  assert.ok(route({ prompt: p, policy: 'cheapest' }).estCostUsd <= route({ prompt: p, policy: 'best' }).estCostUsd);
});

test('decision carries fallbacks, reasons and budget flag', () => {
  const d = route({ prompt: 'summarize this', budgetUsd: 1 });
  assert.ok(d.fallbacks.length >= 1 && !d.fallbacks.includes(d.model));
  assert.ok(d.reasons.length >= 3);
  assert.equal(d.withinBudget, true);
});

test('tiny budget is flagged, still returns a model', () => {
  const d = route({ prompt: 'write an essay', budgetUsd: 0.0000001 });
  assert.equal(d.withinBudget, false);
});

test('custom rule wins over scoring', () => {
  const d = route('please process this invoice', { rules: [{ pattern: 'invoice', model: 'standard-1' }] });
  assert.equal(d.model, 'standard-1');
  assert.ok(d.reasons.some(r => r.includes('custom rule')));
});

test('rule by tier works; unavailable rule target falls through', () => {
  assert.equal(route('hello receipt', { rules: [{ pattern: 'receipt', tier: 'mini' }] }).tier, 'mini');
  const d = route('hello receipt', { rules: [{ pattern: 'receipt', model: 'nope-9' }] });
  assert.ok(d.model);
});

test('cooldown excludes a model', () => {
  const first = route('hi there');
  const d = route('hi there', { cooldown: { [first.model]: Date.now() + 60000 } });
  assert.notEqual(d.model, first.model);
});

test('long prompt needs a big-context model', () => {
  const d = route('summarize: ' + 'word '.repeat(60000), {});
  const m = DEFAULT_MODELS.find(x => x.id === d.model);
  assert.ok(m.context >= d.estInputTokens, `${m.id} ctx ${m.context} < ${d.estInputTokens}`);
});

test('estimateCost is linear in tokens', () => {
  const m = DEFAULT_MODELS[0];
  assert.ok(Math.abs(estimateCost(m, 1e6, 0) - m.inputPer1M) < 1e-9);
  assert.ok(Math.abs(estimateCost(m, 0, 2e6) - 2 * m.outputPer1M) < 1e-9);
});

test('validateConfig catches duplicates and bad rules', () => {
  assert.equal(validateConfig({}).ok, true);
  const bad = validateConfig({ models: [DEFAULT_MODELS[0], DEFAULT_MODELS[0]], rules: [{ pattern: '(', tier: 'mini' }] });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.length >= 2);
});

test('route rejects invalid config and unknown policy', () => {
  assert.throws(() => route('hi', { policy: 'wild' }), /unknown policy/);
  assert.throws(() => route('hi', { models: [] }), /invalid config/);
});

test('batch + summarize aggregates savings', () => {
  const ds = batchRoute(['hi', 'extract dates to json', 'prove this theorem step by step']);
  const s = summarize(ds);
  assert.equal(s.count, 3);
  assert.ok(s.estCostUsd <= s.baselineCostUsd);
  assert.ok(Object.keys(s.byCategory).length >= 2);
});

test('health tracker cools down after threshold and recovers', () => {
  const h = new HealthTracker({ cooldownMs: 1000, failureThreshold: 2 });
  assert.equal(h.recordFailure('mini-1', 0), false);
  assert.equal(h.recordFailure('mini-1', 0), true);
  assert.ok(h.cooldownMap(500)['mini-1']);
  assert.equal(h.cooldownMap(2000)['mini-1'], undefined);
  h.recordSuccess('mini-1');
  assert.deepEqual(h.cooldownMap(0), {});
});

test('messages input routes like prompt input', () => {
  const a = route('debug this python function');
  const b = route({ messages: [{ role: 'user', content: 'debug this python function' }] });
  assert.equal(a.category, b.category);
});

test('mcp tools list, call and explain', () => {
  assert.equal(handle({ method: 'tools/list' }).tools.length, 4);
  const out = handle({ method: 'tools/call', params: { name: 'mr7_route', arguments: { prompt: 'hi' } } });
  assert.ok(JSON.parse(out.content[0].text).model);
  assert.match(explain(route('hi')), /routes to/);
  assert.ok(callTool('mr7_models').models.length >= 5);
  assert.throws(() => callTool('nope'), /unknown tool/);
});

async function withServer(config, fetchImpl, fn) {
  const server = createServer(config, fetchImpl);
  await new Promise(r => server.listen(0, r));
  try { await fn(`http://127.0.0.1:${server.address().port}`); }
  finally { server.close(); }
}

test('server: health, models, dry-run route', async () => {
  await withServer({}, undefined, async base => {
    assert.equal((await (await fetch(base + '/health')).json()).ok, true);
    assert.ok((await (await fetch(base + '/v1/models')).json()).data.length >= 5);
    const d = await (await fetch(base + '/v1/route', { method: 'POST', body: JSON.stringify({ prompt: 'hi' }) })).json();
    assert.ok(d.model && d.reasons.length);
  });
});

test('server: chat completions forwards to upstream with routed model', async () => {
  const seen = [];
  const fakeFetch = async (url, opts) => {
    seen.push({ url, body: JSON.parse(opts.body) });
    return new Response(JSON.stringify({ choices: [{ message: { content: 'hello' } }] }),
      { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const config = { upstreams: Object.fromEntries(DEFAULT_MODELS.map(m => [m.id, { baseUrl: 'http://upstream.test/v1', model: 'real-' + m.id }])) };
  await withServer(config, fakeFetch, async base => {
    const res = await fetch(base + '/v1/chat/completions', {
      method: 'POST', body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(res.status, 200);
    assert.ok(res.headers.get('x-mr7-model'));
    assert.equal(seen[0].url, 'http://upstream.test/v1/chat/completions');
    assert.ok(seen[0].body.model.startsWith('real-'));
  });
});

test('server: upstream 500 falls back to the next model', async () => {
  let calls = 0;
  const fakeFetch = async () => {
    calls++;
    return calls === 1
      ? new Response('boom', { status: 500 })
      : new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const config = { upstreams: Object.fromEntries(DEFAULT_MODELS.map(m => [m.id, { baseUrl: 'http://u.test/v1' }])) };
  await withServer(config, fakeFetch, async base => {
    const res = await fetch(base + '/v1/chat/completions', {
      method: 'POST', body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(res.status, 200);
    assert.equal(calls, 2);
  });
});

test('server: no upstream configured is an honest 502', async () => {
  await withServer({}, undefined, async base => {
    const res = await fetch(base + '/v1/chat/completions', {
      method: 'POST', body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(res.status, 502);
    assert.match((await res.json()).error, /no upstream/);
  });
});
