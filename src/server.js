'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { route, DEFAULT_MODELS, HealthTracker } = require('./router');

/**
 * OpenAI-compatible front door.
 *  POST /v1/route             dry-run decision, nothing is sent anywhere
 *  POST /v1/chat/completions  route, then forward to the model's upstream
 *  GET  /v1/models            the catalog
 *  GET  /health, GET /        health + web studio
 * Upstreams come from config.upstreams[modelId] = { baseUrl, apiKeyEnv, model? }.
 * Keys are read from the environment at request time, never stored in config.
 */
function createServer(config = {}, fetchImpl = globalThis.fetch) {
  const health = new HealthTracker(config.health || {});
  const models = config.models || DEFAULT_MODELS;

  async function forward(decision, body) {
    const chain = [decision.model, ...decision.fallbacks];
    let lastErr;
    for (const modelId of chain) {
      const up = (config.upstreams || {})[modelId];
      if (!up || !up.baseUrl) { lastErr = new Error(`no upstream configured for ${modelId}`); continue; }
      try {
        const headers = { 'content-type': 'application/json' };
        const key = up.apiKeyEnv ? process.env[up.apiKeyEnv] : null;
        if (key) headers.authorization = `Bearer ${key}`;
        const res = await fetchImpl(up.baseUrl.replace(/\/$/, '') + '/chat/completions', {
          method: 'POST', headers,
          body: JSON.stringify({ ...body, model: up.model || modelId }),
        });
        if (res.status >= 500) { health.recordFailure(modelId); lastErr = new Error(`upstream ${modelId} returned ${res.status}`); continue; }
        health.recordSuccess(modelId);
        return { res, usedModel: modelId };
      } catch (e) { health.recordFailure(modelId); lastErr = e; }
    }
    throw lastErr || new Error('all upstreams failed');
  }

  const server = http.createServer(async (req, res) => {
    const send = (code, obj, type = 'application/json') => {
      res.writeHead(code, { 'content-type': type, 'x-mr7': '1' });
      res.end(type === 'application/json' ? JSON.stringify(obj) : obj);
    };
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && url.pathname === '/health') return send(200, { ok: true, models: models.length });
      if (req.method === 'GET' && url.pathname === '/v1/models')
        return send(200, { object: 'list', data: models.map(m => ({ id: m.id, object: 'model', owned_by: 'mr-7', tier: m.tier })) });
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        const file = path.join(__dirname, '..', 'web', 'index.html');
        return send(200, fs.readFileSync(file, 'utf8'), 'text/html; charset=utf-8');
      }
      if (req.method !== 'POST') return send(404, { error: 'not found' });

      let raw = '';
      for await (const chunk of req) { raw += chunk; if (raw.length > 2_000_000) return send(413, { error: 'body too large' }); }
      const body = raw ? JSON.parse(raw) : {};
      const cfg = { ...config, cooldown: health.cooldownMap() };

      if (url.pathname === '/v1/route') return send(200, route(body, cfg));

      if (url.pathname === '/v1/chat/completions') {
        const pinned = body.model && body.model !== 'auto' && models.some(m => m.id === body.model);
        const decision = pinned
          ? { model: body.model, fallbacks: models.filter(m => m.id !== body.model).map(m => m.id).slice(0, 3) }
          : route(body, cfg);
        const { res: up, usedModel } = await forward(decision, body);
        res.writeHead(up.status, {
          'content-type': up.headers.get('content-type') || 'application/json',
          'x-mr7-model': usedModel,
          'x-mr7-decision': JSON.stringify({ model: decision.model, category: decision.category, complexity: decision.complexity }),
        });
        if (up.body) { for await (const chunk of up.body) res.write(chunk); }
        return res.end();
      }
      return send(404, { error: 'not found' });
    } catch (e) {
      return send(502, { error: String(e.message || e) });
    }
  });
  server.health = health;
  return server;
}

module.exports = { createServer };
