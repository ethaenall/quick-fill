#!/usr/bin/env node
// Local helper for the Safari autofill extension. Listens on 127.0.0.1 only, requires a token,
// and never logs codes or message contents.
import http from 'node:http';
import { localChannel } from './lib/channel.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createTelemetry, cleanEvent } from './lib/telemetry.mjs';
import { createLocalModel, modelDescriptors } from './lib/llm.mjs';

const HOME = process.env.AUTOFILL_HOME || path.join(os.homedir(), '.safari-autofill');
const CONFIG_PATH = path.join(HOME, 'config.json');

const DEFAULTS = {
  port: 47632,
  sources: { messages: true, mail: false, browser: false, gmail: true },
  gmail: { account: '', autoCheck: true, mode: 'direct' },
  windowMinutes: 10,
  ollama: { enabled: false, allowMessages: false, api: 'ollama', url: '', certificateFile: '', model: 'qwen3.5:9b', keepAlive: '30s' },
};

export function loadConfig() {
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
  let cfg = {};
  try {
    cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch (error) { if (error.code !== 'ENOENT') throw new Error('Invalid helper config. Repair ~/.safari-autofill/config.json; existing credentials were preserved.'); }
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) throw new Error('Helper config must be a JSON object.');
  const merged = {
    ...DEFAULTS,
    ...cfg,
    sources: { ...DEFAULTS.sources, ...cfg.sources },
    gmail: { ...DEFAULTS.gmail, ...cfg.gmail },
    ollama: { ...DEFAULTS.ollama, ...cfg.ollama },
  };
  if (!Number.isInteger(merged.port) || merged.port < 1024 || merged.port > 65535) throw new Error('Invalid helper port.');
  fs.chmodSync(HOME, 0o700);
  if (merged.channelVersion !== 1) {
    // Retire credentials previously transmitted as HTTP bearer tokens.
    merged.channelVersion = 1;
    delete merged.token;
    merged.channelKey = crypto.randomBytes(32).toString('base64url');
    const fresh = CONFIG_PATH + '.' + crypto.randomUUID();
    fs.writeFileSync(fresh, JSON.stringify(merged, null, 2), { flag: 'wx', mode: 0o600 });
    fs.renameSync(fresh, CONFIG_PATH);
  }
  if (typeof merged.channelKey !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(merged.channelKey)) throw new Error('Invalid helper key.');
  fs.chmodSync(CONFIG_PATH, 0o600);
  return merged;
}


const normalizeAccount = (value) => typeof value === 'string' ? value.trim().toLowerCase() : '';
const gmailSettings = (cfg) => ({
  account: normalizeAccount(cfg.gmail?.account),
  autoCheck: cfg.gmail?.autoCheck !== false,
  mode: ['direct', 'browser'].includes(cfg.gmail?.mode) ? cfg.gmail.mode : 'off',
});
function sleepWhenIdle(server, busy, idleMs) {
  let connections = 0, timer;
  function arm() {
    if (connections || !server.listening) return;
    timer = setTimeout(() => {
      if (busy()) arm();
      else server.close();
    }, idleMs).unref();
  }
  server.on('listening', arm);
  server.on('connection', socket => {
    clearTimeout(timer);
    connections++;
    socket.once('close', () => { connections--; arm(); });
  });
  server.once('close', () => clearTimeout(timer));
}

export function createServer(cfg, dependencies = {}) {
  const telemetry = dependencies.telemetry || createTelemetry({ home: dependencies.diagnosticsHome || HOME });
  const model = createLocalModel(cfg.ollama);
  const sourceSettings = Object.fromEntries(Object.keys(DEFAULTS.sources).map(key => [key, cfg.sources?.[key] === true]));
  const jsonBody = (req, maxBytes = 65_536) => {
    if (Buffer.byteLength(req.body) > maxBytes) throw Object.assign(new Error('too large'), { httpStatus: 413 });
    try { return JSON.parse(req.body || '{}'); }
    catch { throw Object.assign(new Error('bad JSON'), { httpStatus: 400 }); }
  };
  async function handle(req, res, send) {
    const url = new URL(req.url, 'http://127.0.0.1');
    try {
      if (url.pathname === '/ready' && req.method === 'GET') return send(200, { ok: true, mailboxProtocol: 3, onDemand: !!dependencies.idleMs });
      if (req.method === 'GET' && ['/health','/settings/health'].includes(url.pathname)) {
        const { sources, storageHealthy } = telemetry.snapshot();
        return send(200, { ok: true, version: '0.7.2', mailboxProtocol: 3, onDemand: !!dependencies.idleMs,
          sources: sourceSettings, gmail: gmailSettings(cfg), llm: model.name ?? null, localModel: { status: model.status },
          diagnostics: { sources, storageHealthy } });
      }
      if (url.pathname === '/stats' && req.method === 'GET') return send(200, telemetry.snapshot());
      if (url.pathname === '/events' && req.method === 'POST') {
        const body = await jsonBody(req, 16384);
        const batch = Array.isArray(body?.events) ? body.events : [body];
        if (!batch.length || batch.length > 64) return send(400, { error: 'invalid_event' });
        const events = batch.map(cleanEvent);
        if (events.some(event => !event || !['fill', 'confirmation', 'scan'].includes(event.event))) return send(400, { error: 'invalid_event' });
        for (const event of events) telemetry.record(event.event, event);
        return send(200, { ok: true });
      }
      if (['/classify-pinned', '/classify'].includes(url.pathname) && req.method === 'POST') {
        if (model.status !== 'configured' || url.searchParams.get('model') !== '1') return send(200, { labels: {}, disabled: true });
        const fields = modelDescriptors(jsonBody(req, 50_000)?.fields);
        if (!fields) return send(400, { error: 'bad fields' });
        if (!fields.length) return send(200, { labels: {} });
        const started = performance.now();
        try {
          const labels = await model.classify(fields);
          telemetry.record('classify', { source: 'model', outcome: 'ok', durationMs: performance.now() - started });
          return send(200, { labels });
        } catch {
          telemetry.record('classify', { source: 'model', outcome: 'error', reason: 'model_unavailable', durationMs: performance.now() - started });
          return send(200, { labels: {}, error: 'model unavailable' });
        }
      }
      return send(404, { error: 'not found' });
    } catch (e) {
      return send(e.httpStatus || 500, { error: e.httpStatus ? 'invalid input' : 'internal' });
    }
  }
  let active = 0;
  const receive = localChannel(cfg.channelKey, handle);
  const server = http.createServer({ requestTimeout: 15_000 }, (req, res) => {
    active++;
    receive(req, res).catch(() => res.destroy()).finally(() => { active--; });
  });
  server.maxConnections = 64;
  if (dependencies.idleMs) {
    sleepWhenIdle(server, () => active, dependencies.idleMs);
  }
  telemetry.record('service', { outcome: 'started' });
  server.telemetry = telemetry;
  server.once('close', () => {
    telemetry.close().catch(() => {});
  });
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cfg = loadConfig();

  const activated = process.argv.includes('--launchd');
  const server = createServer(cfg, { idleMs: activated ? 15_000 : 0 });
  if (activated) {
    const fd = createRequire(import.meta.url)(path.resolve(HOME, 'launch-socket.node'));
    if (!Number.isInteger(fd) || fd < 0) throw new Error('Missing login helper socket');
    server.listen({ fd });
  } else {
    server.listen(cfg.port, '127.0.0.1', () => {
      console.log(`autofill helper on 127.0.0.1:${cfg.port} (config: ${CONFIG_PATH})`);
    });
  }
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, async () => {
    server.closeAllConnections(); server.close();
    await server.telemetry.close();
    process.exit(0);
  });
}
