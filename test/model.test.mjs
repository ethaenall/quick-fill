import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createLocalModel, extractCodeLLM } from '../helper/lib/llm.mjs';
import { createServer } from '../helper/server.mjs';
import { fixtureRequest } from './fixture-request.mjs';

function temporaryHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'quickfill-model-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

function certificate(t, ip = '127.0.0.1') {
  const home = temporaryHome(t);
  const keyFile = path.join(home, 'server.key');
  const certificateFile = path.join(home, 'server.crt');
  execFileSync('openssl', ['req', '-x509', '-nodes', '-days', '2', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
    '-subj', '/CN=Quick Fill test server', '-addext', `subjectAltName=IP:${ip}`, '-keyout', keyFile, '-out', certificateFile],
  { stdio: ['ignore', 'ignore', 'pipe'] });
  return { key: fs.readFileSync(keyFile), cert: fs.readFileSync(certificateFile), certificateFile };
}

async function listen(t, server, host = '127.0.0.1') {
  server.listen(0, host);
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await server.telemetry?.close();
  });
  return server.address().port;
}

async function modelServer(t, credentials, respond, host = '127.0.0.1') {
  const received = [];
  const server = https.createServer(credentials, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received.push({ path: req.url, body: JSON.parse(Buffer.concat(chunks)) });
    respond(res);
  });
  const port = await listen(t, server, host);
  const url = `https://${host === '::1' ? '[::1]' : host}:${port}`;
  return { received, cfg: { enabled: true, model: 'fixture', url, certificateFile: credentials.certificateFile } };
}

async function helper(t, ollama) {
  const diagnosticsHome = fs.mkdtempSync(path.join(os.tmpdir(), 'quickfill-model-'));
  const channelKey = 'synthetic-model-test-key';
  const server = createServer({ channelKey, sources: {}, ollama }, { diagnosticsHome });
  const port = await listen(t, server);
  t.after(() => fs.rmSync(diagnosticsHome, { recursive: true, force: true }));
  const base = `http://127.0.0.1:${port}`;
  const headers = { 'x-autofill-token': channelKey };
  return {
    health: () => fixtureRequest(base + '/settings/health', { headers }).then(res => res.json()),
    classify: (fields, route = '/classify-pinned?model=1') => fixtureRequest(base + route, {
      method: 'POST', headers, body: JSON.stringify({ fields }),
    }),
  };
}

function reply(res, content, api) {
  const message = { content: JSON.stringify(content) };
  res.end(JSON.stringify(api === 'openai' ? { choices: [{ message }] } : { message }));
}

test('a pinned model classifies opted-in descriptors for both supported local API shapes', async t => {
  const credentials = certificate(t);
  for (const [api, endpoint] of [['ollama', '/api/chat'], ['openai', '/v1/chat/completions']]) {
    const model = await modelServer(t, credentials, res => reply(res, { fields: { 0: 'email', 1: 'not-a-label', 2: 'phone' } }, api));
    const app = await helper(t, { ...model.cfg, api });
    const health = await app.health();
    assert.deepEqual(health.localModel, { status: 'configured' });
    assert.equal(health.llm, 'fixture');
    assert.doesNotMatch(JSON.stringify(health), /server\.crt|127\.0\.0\.1/);
    const fields = [{ id: '0', label: 'Contact address', type: 'text', value: 'private test input' }, { id: '1', maxlength: 4 }];
    assert.deepEqual(await (await app.classify(fields, '/classify-pinned')).json(), { labels: {}, disabled: true });
    for (const invalid of [[{ id: '0', label: 'a'.repeat(161) }], [{ id: '0', maxlength: 1025 }], [{ id: '0' }, { id: '0' }], [{ id: '12' }]]) {
      assert.equal((await app.classify(invalid)).status, 400);
    }
    assert.equal(model.received.length, 0);
    for (const route of ['/classify-pinned?model=1', '/classify?model=1']) {
      assert.deepEqual(await (await app.classify(fields, route)).json(), { labels: { 0: 'email', 1: 'unknown' } });
    }
    assert.equal(model.received.length, 2);
    for (const request of model.received) {
      assert.equal(request.path, endpoint);
      assert.equal(request.body.stream, false);
      assert.equal(request.body.model, 'fixture');
      assert.deepEqual(JSON.parse(request.body.messages[1].content), [{ id: '0', label: 'Contact address', type: 'text' }, { id: '1', maxlength: 4 }]);
    }
  }
});

test('off, plaintext and invalid model settings leave inference disabled', async t => {
  let plaintextRequests = 0;
  const port = await listen(t, http.createServer((req, res) => { plaintextRequests++; res.end(); }));
  const credentials = certificate(t);
  const cfg = { enabled: true, model: 'fixture', url: `https://127.0.0.1:${port}`, certificateFile: credentials.certificateFile };
  for (const patch of [{ url: `http://127.0.0.1:${port}` }, { certificateFile: undefined },
    { certificateFile: credentials.certificateFile + '.missing' }, { api: 'custom' }]) {
    const app = await helper(t, { ...cfg, ...patch });
    const health = await app.health();
    assert.deepEqual(health.localModel, { status: 'needs_authenticated_setup' });
    assert.equal(health.llm, null);
    assert.deepEqual(await (await app.classify([{ id: '0' }])).json(), { labels: {}, disabled: true });
  }
  const app = await helper(t, { ...cfg, enabled: false });
  assert.deepEqual((await app.health()).localModel, { status: 'off' });
  assert.equal(plaintextRequests, 0);
  for (const url of ['https://remote.invalid', 'https://localhost', 'https://127.0.0.1@remote.invalid',
    'https://127.0.0.1.remote.invalid', 'https://127.1', 'https://127.0.0.1/other', 'https://127.0.0.1?a=1', 'https://127.0.0.1\n']) {
    assert.equal(createLocalModel({ ...cfg, url }).status, 'needs_authenticated_setup', url);
  }
  assert.equal(createLocalModel({ ...cfg, url: 'https://[::1]' }).status, 'needs_authenticated_setup');
});

test('a different TLS certificate receives no model request', async t => {
  const model = await modelServer(t, certificate(t), res => reply(res, { fields: { 0: 'email' } }));
  const app = await helper(t, { ...model.cfg, certificateFile: certificate(t).certificateFile });
  assert.deepEqual((await app.health()).localModel, { status: 'configured' });
  assert.deepEqual(await (await app.classify([{ id: '0', label: 'Synthetic field' }])).json(), { labels: {}, error: 'model unavailable' });
  assert.equal(model.received.length, 0);
});

test('authenticated model requests reject redirects and streamed oversized replies', async t => {
  const credentials = certificate(t, '::1');
  const destination = await modelServer(t, credentials, res => reply(res, { code: 'p7R2Nz' }), '::1');
  let redirect = true;
  const model = await modelServer(t, credentials, res => {
    if (redirect) { res.writeHead(302, { location: destination.cfg.url }); res.end(); return; }
    res.write(' '.repeat(65536));
    res.end(' ');
  }, '::1');
  const cfg = { ...model.cfg, allowMessages: true };
  const text = 'Please verify. Use p7R2Nz.';
  await assert.rejects(extractCodeLLM(cfg, text), /Invalid model response/);
  assert.equal(destination.received.length, 0);
  redirect = false;
  await assert.rejects(extractCodeLLM(cfg, text), /too large/);
});

test('model fallback requires a single verbatim value in authentication context', async t => {
  let suggestion;
  const model = await modelServer(t, certificate(t), res => reply(res, { code: suggestion }));
  const cfg = { ...model.cfg, allowMessages: true };
  assert.equal(await extractCodeLLM(model.cfg, 'Please verify. Use p7R2Nz.'), null);
  assert.equal(model.received.length, 0);
  for (const [message, value, expected] of [
    ['Finish signing in to your account. Use p7R2Nz.', 'p7R2Nz', 'p7R2Nz'],
    ['Please verify your account. Use p7R2Nz.', 'P7R2NZ', null],
    ['Verify your account with the link.', 'null', null],
    ['Verify your account with the link.', '828411', null],
    ['Your sign-in notification references ticket AB-328742.', '328742', null],
    ['Your login code 459387 has expired.', '459387', null],
    ['Your promo code is 391847.', '391847', null],
    ['Login code 406153. Login code 710284.', '406153', null],
    ['Login code 406153.' + ' '.repeat(800) + ' Login code 710284.', '406153', null],
  ]) {
    suggestion = value;
    assert.equal(await extractCodeLLM(cfg, message), expected, message);
  }
});
