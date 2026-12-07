import { fixtureRequest as fetch } from './fixture-request.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createServer } from '../helper/server.mjs';
import { agentPlist } from '../scripts/launch-agent.mjs';

test('launch agent binds loopback on the configured port and preserves the Node executable', () => {
  const args = { label: 'fixture', node: '/a&b/node', script: '/src/server.mjs', home: '/sandbox', port: 50003 };
  const plist = agentPlist(args);
  assert.match(plist, /<string>127\.0\.0\.1<\/string>/);
  assert.match(plist, /<string>50003<\/string>/);
  assert.match(plist, /<array><string>\/a&amp;b\/node<\/string>/);
  assert.doesNotMatch(plist, /RunAtLoad|KeepAlive/);
  assert.throws(() => agentPlist({ ...args, port: 0 }));
});

async function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-idle-'));
  const cfg = { channelKey: 'synthetic', sources: { messages: false, mail: false, gmail: false, browser: true },
    gmail: { account: 'test@example.org', mode: 'browser' }, ollama: { enabled: false }, windowMinutes: 10 };
  const auth = { pending: false, isAuthorizing: () => auth.pending, close() {} };
  const server = createServer(cfg, { diagnosticsHome: home, idleMs: 150, gmailAuth: auth }).listen(0, '127.0.0.1');
  server.keepAliveTimeout = 50;
  server.keepAliveTimeoutBuffer = 0;
  await once(server, 'listening');
  const closed = once(server, 'close');
  t.after(async () => {
    server.closeAllConnections();
    if (server.listening) server.close();
    await closed;
    await server.telemetry.close();
    fs.rmSync(home, { recursive: true, force: true });
  });
  const request = (name, body) => fetch('http://127.0.0.1:' + server.address().port + name, {
    headers: { 'x-autofill-token': cfg.channelKey, connection: 'close' },
    method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
  }).then(r => r.json());
  return { home, cfg, server, closed, auth, request };
}

test('the settings helper sleeps after recording aggregate diagnostics', { timeout: 5000 }, async t => {
  const f = await fixture(t);
  assert.equal((await f.request('/events', {event:'fill',source:'mail',outcome:'filled'})).ok, true);
  await f.closed;
  await f.server.telemetry.close();
  const stats = JSON.parse(fs.readFileSync(path.join(f.home, 'diagnostics/stats.json')));
  assert.equal(stats.counts['fill.mail.filled'], 1);
});
