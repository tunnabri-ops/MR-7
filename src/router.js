'use strict';
/**
 * MR-7 core: deterministic, explainable model routing.
 * No network, no dependencies, no keys. Prices in the default catalog are
 * illustrative placeholders — replace them with your providers' real prices.
 */

const DEFAULT_MODELS = [
  { id: 'nano-1',     tier: 'nano',     context: 128000,  inputPer1M: 0.05, outputPer1M: 0.20, latencyMs: 350,  quality: 62, caps: ['chat', 'extract', 'writing'] },
  { id: 'mini-1',     tier: 'mini',     context: 128000,  inputPer1M: 0.15, outputPer1M: 0.60, latencyMs: 550,  quality: 74, caps: ['chat', 'extract', 'writing', 'code'] },
  { id: 'standard-1', tier: 'standard', context: 200000,  inputPer1M: 0.80, outputPer1M: 3.20, latencyMs: 900,  quality: 86, caps: ['chat', 'extract', 'writing', 'code', 'tools'] },
  { id: 'vision-1',   tier: 'standard', context: 128000,  inputPer1M: 0.90, outputPer1M: 3.60, latencyMs: 1100, quality: 85, caps: ['chat', 'vision', 'extract', 'tools'] },
  { id: 'pro-1',      tier: 'pro',      context: 400000,  inputPer1M: 2.50, outputPer1M: 10.0, latencyMs: 1600, quality: 93, caps: ['chat', 'extract', 'writing', 'code', 'tools', 'vision', 'reasoning'] },
  { id: 'max-1',      tier: 'max',      context: 1000000, inputPer1M: 6.00, outputPer1M: 24.0, latencyMs: 3200, quality: 98, caps: ['chat', 'extract', 'writing', 'code', 'tools', 'vision', 'reasoning'] },
];

const POLICIES = {
  cheapest: { quality: 0.15, cost: 0.75, latency: 0.10 },
  balanced: { quality: 0.50, cost: 0.35, latency: 0.15 },
  fastest:  { quality: 0.25, cost: 0.15, latency: 0.60 },
  best:     { quality: 0.85, cost: 0.05, latency: 0.10 },
};

const SIGNALS = {
  code: /\b(function|class|bug|debug|refactor|compile|stack trace|typescript|javascript|python|rust|golang|sql|regex|api endpoint|unit test|segfault|exception)\b|```/i,
  reasoning: /\b(prove|derive|step by step|optimi[sz]e|trade-?off|architecture|design a system|algorithm|complexity|probability|equation|theorem|root cause|why does|analyse|analyze)\b/i,
  extract: /\b(extract|parse|classify|categorize|categorise|summari[sz]e|translate|convert|reformat|list all|json|csv|table)\b/i,
  writing: /\b(write|draft|essay|blog|email|story|poem|cover letter|rewrite|proofread|headline)\b/i,
  vision: /\b(image|screenshot|photo|picture|diagram|chart in|ocr|what is in this)\b/i,
  tools: /\b(search the web|browse|run the|execute|call the|tool|database query|fetch)\b/i,
};

function estimateTokens(text) {
  if (!text) return 0;
  // ~4 chars/token for English; CJK chars are closer to 1 token each.
  const cjk = (text.match(/[　-鿿가-힯]/g) || []).length;
  return Math.max(1, Math.ceil((text.length - cjk) / 4) + cjk);
}

function textOf(input) {
  if (typeof input === 'string') return input;
  if (input && Array.isArray(input.messages)) {
    return input.messages.map(m => {
      if (typeof m.content === 'string') return m.content;
      if (Array.isArray(m.content)) return m.content.map(p => p.text || '').join(' ');
      return '';
    }).join('\n');
  }
  if (input && typeof input.prompt === 'string') return input.prompt;
  return '';
}

function hasImagePart(input) {
  if (!input || !Array.isArray(input.messages)) return false;
  return input.messages.some(m => Array.isArray(m.content) &&
    m.content.some(p => p.type === 'image_url' || p.type === 'image' || p.image_url));
}

function classify(input) {
  const text = textOf(input);
  const tokens = estimateTokens(text);
  const hits = {};
  for (const [k, re] of Object.entries(SIGNALS)) hits[k] = re.test(text);
  if (hasImagePart(input)) hits.vision = true;
  if (input && Array.isArray(input.tools) && input.tools.length) hits.tools = true;

  let category = 'chat';
  if (hits.vision) category = 'vision';
  else if (hits.code) category = 'code';
  else if (hits.reasoning) category = 'reasoning';
  else if (hits.extract) category = 'extract';
  else if (hits.writing) category = 'writing';

  let complexity = 10;
  complexity += Math.min(30, Math.floor(tokens / 400));            // length
  if (hits.code) complexity += 18;
  if (hits.reasoning) complexity += 28;
  if (hits.vision) complexity += 12;
  if (hits.tools) complexity += 10;
  const questions = (text.match(/\?/g) || []).length;
  complexity += Math.min(10, questions * 2);                        // multi-part asks
  if (/\b(entire|whole|all files|codebase|repository|migration|production)\b/i.test(text)) complexity += 12;
  if (tokens < 40 && !hits.code && !hits.reasoning) complexity = Math.min(complexity, 22);
  complexity = Math.max(0, Math.min(100, complexity));

  const requiredCaps = [category === 'chat' ? 'chat' : category];
  if (hits.tools && !requiredCaps.includes('tools')) requiredCaps.push('tools');
  if (hits.vision && !requiredCaps.includes('vision')) requiredCaps.push('vision');

  return { category, complexity, estInputTokens: tokens, requiredCaps, signals: hits };
}

function estimateCost(model, inTok, outTok) {
  return (inTok / 1e6) * model.inputPer1M + (outTok / 1e6) * model.outputPer1M;
}

function validateConfig(config = {}) {
  const errors = [];
  const models = config.models || DEFAULT_MODELS;
  if (!Array.isArray(models) || models.length === 0) errors.push('models must be a non-empty array');
  const seen = new Set();
  for (const m of models || []) {
    if (!m.id) errors.push('every model needs an id');
    if (seen.has(m.id)) errors.push(`duplicate model id: ${m.id}`);
    seen.add(m.id);
    for (const f of ['context', 'inputPer1M', 'outputPer1M', 'latencyMs', 'quality']) {
      if (typeof m[f] !== 'number' || m[f] < 0) errors.push(`${m.id}: ${f} must be a non-negative number`);
    }
    if (m.quality > 100) errors.push(`${m.id}: quality must be 0-100`);
    if (!Array.isArray(m.caps)) errors.push(`${m.id}: caps must be an array`);
  }
  if (config.policy && !POLICIES[config.policy]) errors.push(`unknown policy: ${config.policy}`);
  for (const r of config.rules || []) {
    if (!r.pattern) errors.push('every rule needs a pattern');
    else { try { new RegExp(r.pattern, 'i'); } catch { errors.push(`bad rule regex: ${r.pattern}`); } }
    if (!r.model && !r.tier) errors.push('every rule needs a model or tier');
  }
  return { ok: errors.length === 0, errors };
}

function qualityFloor(complexity, policy) {
  // Harder prompts need stronger models; cheapest still keeps a floor.
  const base = 45 + complexity * 0.5;               // 45..95
  const adj = { cheapest: -12, balanced: 0, fastest: -6, best: 8 }[policy] ?? 0;
  return Math.max(40, Math.min(99, base + adj));
}

function route(input, config = {}) {
  const v = validateConfig(config);
  if (!v.ok) throw new Error('invalid config: ' + v.errors.join('; '));
  const models = (config.models || DEFAULT_MODELS).filter(m => m.enabled !== false);
  const policy = (input && input.policy) || config.policy || 'balanced';
  if (!POLICIES[policy]) throw new Error(`unknown policy: ${policy}`);
  const c = classify(input);
  const outTok = (input && input.maxTokens) || config.defaultOutputTokens || 800;
  const budget = (input && input.budgetUsd) ?? config.budgetUsd ?? Infinity;
  const cooldown = config.cooldown || {};           // modelId -> until epoch ms
  const now = config.now ?? Date.now();
  const reasons = [`category=${c.category}`, `complexity=${c.complexity}/100`, `policy=${policy}`];

  const eligible = models.filter(m =>
    c.requiredCaps.every(cap => m.caps.includes(cap)) &&
    m.context >= c.estInputTokens + outTok &&
    !(cooldown[m.id] > now));
  const pool = eligible.length ? eligible : models.filter(m => !(cooldown[m.id] > now));
  if (!pool.length) throw new Error('no model available (all in cooldown?)');
  if (!eligible.length) reasons.push('no model met every capability/context need — relaxed to available models');

  // Custom rules win over scoring.
  const text = textOf(input);
  for (const r of config.rules || []) {
    if (new RegExp(r.pattern, 'i').test(text)) {
      const target = pool.find(m => m.id === r.model) || pool.find(m => m.tier === r.tier);
      if (target) {
        reasons.push(`matched custom rule /${r.pattern}/ -> ${target.id}`);
        return decision(target, pool, c, outTok, policy, reasons, budget);
      }
      reasons.push(`rule /${r.pattern}/ matched but its target is unavailable`);
    }
  }

  const floor = qualityFloor(c.complexity, policy);
  reasons.push(`quality floor=${Math.round(floor)}`);
  let candidates = pool.filter(m => m.quality >= floor);
  if (!candidates.length) { candidates = pool; reasons.push('no model reached the quality floor — using best available'); }

  const costs = candidates.map(m => estimateCost(m, c.estInputTokens, outTok));
  const minCost = Math.min(...costs), maxCost = Math.max(...costs, 1e-9);
  const maxLat = Math.max(...candidates.map(m => m.latencyMs), 1);
  const w = POLICIES[policy];
  const scored = candidates.map((m, i) => {
    // Log-scale cost: 10x cheaper should matter far more than 10% cheaper.
    const costScore = maxCost > minCost
      ? 1 - Math.log(costs[i] / minCost) / Math.log(maxCost / minCost) : 1;
    const latScore = 1 - m.latencyMs / maxLat;
    // Quality far above what this prompt needs earns little extra credit.
    const qScore = Math.min(m.quality, floor + (policy === 'best' ? 30 : 12)) / 100;
    let score = w.quality * qScore + w.cost * costScore + w.latency * latScore;
    if (costs[i] > budget) score -= 10;             // over budget: last resort only
    return { model: m, score, cost: costs[i] };
  }).sort((a, b) => b.score - a.score);

  const winner = scored[0].model;
  if (scored[0].cost > budget) reasons.push('warning: cheapest eligible option still exceeds the budget');
  reasons.push(`${winner.id} scored highest (${scored[0].score.toFixed(3)})`);
  return decision(winner, pool, c, outTok, policy, reasons, budget, scored);
}

function decision(winner, pool, c, outTok, policy, reasons, budget, scored) {
  const cost = estimateCost(winner, c.estInputTokens, outTok);
  const premium = [...pool].sort((a, b) => b.quality - a.quality)[0];
  const baseline = estimateCost(premium, c.estInputTokens, outTok);
  const ordered = scored ? scored.map(s => s.model)
    : [winner, ...pool.filter(m => m.id !== winner.id).sort((a, b) => b.quality - a.quality)];
  return {
    model: winner.id,
    tier: winner.tier,
    category: c.category,
    complexity: c.complexity,
    policy,
    estInputTokens: c.estInputTokens,
    estOutputTokens: outTok,
    estCostUsd: +cost.toFixed(6),
    baselineModel: premium.id,
    baselineCostUsd: +baseline.toFixed(6),
    savingsPct: baseline > 0 ? Math.round((1 - cost / baseline) * 100) : 0,
    withinBudget: cost <= budget,
    fallbacks: ordered.filter(m => m.id !== winner.id).slice(0, 3).map(m => m.id),
    requiredCaps: c.requiredCaps,
    reasons,
  };
}

function batchRoute(inputs, config = {}) {
  return inputs.map(i => route(i, config));
}

function summarize(decisions) {
  const byModel = {}, byCategory = {};
  let cost = 0, baseline = 0;
  for (const d of decisions) {
    byModel[d.model] = (byModel[d.model] || 0) + 1;
    byCategory[d.category] = (byCategory[d.category] || 0) + 1;
    cost += d.estCostUsd; baseline += d.baselineCostUsd;
  }
  return {
    count: decisions.length, byModel, byCategory,
    estCostUsd: +cost.toFixed(6), baselineCostUsd: +baseline.toFixed(6),
    savingsPct: baseline > 0 ? Math.round((1 - cost / baseline) * 100) : 0,
    avgComplexity: decisions.length ? Math.round(decisions.reduce((s, d) => s + d.complexity, 0) / decisions.length) : 0,
  };
}

/** Tracks provider failures so routing can cool a model down and fall back. */
class HealthTracker {
  constructor({ cooldownMs = 60000, failureThreshold = 3 } = {}) {
    this.cooldownMs = cooldownMs; this.failureThreshold = failureThreshold;
    this.failures = {}; this.cooldown = {};
  }
  recordFailure(modelId, now = Date.now()) {
    this.failures[modelId] = (this.failures[modelId] || 0) + 1;
    if (this.failures[modelId] >= this.failureThreshold) {
      this.cooldown[modelId] = now + this.cooldownMs;
      this.failures[modelId] = 0;
      return true;
    }
    return false;
  }
  recordSuccess(modelId) { this.failures[modelId] = 0; delete this.cooldown[modelId]; }
  cooldownMap(now = Date.now()) {
    const out = {};
    for (const [k, until] of Object.entries(this.cooldown)) if (until > now) out[k] = until;
    return out;
  }
}

module.exports = { DEFAULT_MODELS, POLICIES, estimateTokens, classify, estimateCost, validateConfig, route, batchRoute, summarize, HealthTracker };
