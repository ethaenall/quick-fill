import { fixtureRequest as fetch } from './fixture-request.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../helper/server.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const account = 'main@gmail.com';

async function fixture(t, mode = 'direct') {
  const cfg = { channelKey: 'synthetic-test-token', sources: { messages: false, mail: 'PRIVATE_LOCAL_SETTING', browser: true, gmail: true, extra: 'PRIVATE_LOCAL_SETTING' }, gmail: { account, mode, autoCheck: true }, windowMinutes: 10, ollama: { enabled: false } };
  const diagnosticsHome = fs.mkdtempSync(path.join(os.tmpdir(), 'quickfill-routes-'));
  const server = createServer(cfg, { diagnosticsHome }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await server.telemetry.close(); fs.rmSync(diagnosticsHome, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'x-autofill-token': cfg.channelKey, 'content-type': 'application/json' };
  const get = (route) => fetch(base + route, { headers }).then((r) => r.json());
  const post = (route, body = {}) => fetch(base + route, { method: 'POST', headers, body: JSON.stringify(body) }).then((r) => r.json());
  return { base, headers, get, post };
}

test('the settings helper exposes only nonsecret source preferences', async t => {
  const f = await fixture(t);
  const health = await f.get('/settings/health');
  assert.deepEqual(health.gmail, { account, mode: 'direct', autoCheck: true });
  assert.deepEqual(health.sources, { messages: false, mail: false, browser: true, gmail: true });
  assert.doesNotMatch(JSON.stringify(health), /PRIVATE_LOCAL_SETTING/);
  assert.equal((await fetch(f.base+'/gmail/status')).status,401);
});
test('paired HTTP clients cannot look up, ingest, or release a code', async t => {
  for (const mode of ['browser','direct']) {
    const f = await fixture(t, mode);
    assert.equal((await f.get('/health')).mailboxProtocol, 3);
    for (const [method, route] of [['GET','/code?host=github.com'], ['POST','/ingest'],
      ['GET','/gmail/status'], ['POST','/gmail/client'], ['POST','/gmail/connect'], ['POST','/gmail/disconnect'], ['POST','/authorizeCode'], ['POST','/gmail/check'], ['POST','/gmail/clear-previews']]) {
      const result = await fetch(f.base + route, { headers:f.headers, method,
        ...(method === 'POST' ? {body:JSON.stringify({items:[{text:'Synthetic code 007531'}]})} : {}) });
      assert.equal(result.status, 404);
      assert.deepEqual(await result.json(), {error:'not found'});
    }
  }
});

test('diagnostics exclude secrets and require authorization', async t => {
  const f = await fixture(t);
  assert.equal((await fetch(f.base + '/stats')).status, 401);
  assert.equal((await fetch(f.base + '/events', { method: 'POST', headers: { ...f.headers, origin: 'https://evil.test' }, body: '{}' })).status, 403);
  assert.equal((await f.post('/events', { event: 'fill', source: 'gmail', outcome: 'filled', durationMs: 12, text: 'PRIVATE_BODY', code: '482913', token: 'SECRET_VALUE' })).ok, true);
  const stats = await f.get('/stats');
  assert.equal(stats.counts['fill.gmail.filled'], 1);
  assert.equal(stats.timings['fill.gmail.filled'].p95Ms, 12);
  assert.doesNotMatch(JSON.stringify(stats), /482913|PRIVATE_BODY|SECRET_VALUE|main@gmail.com|NEVER_RETURN_THIS/);
});
