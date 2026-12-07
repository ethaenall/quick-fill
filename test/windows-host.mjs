// Exercise the real host's wire protocol and OAuth callbacks offline. Never
// open a provider page. Only the test binary can accept an offline fixture grant.
import { execFileSync, spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import net from 'node:net';
import { origin } from '../scripts/build-windows.mjs';

const file = path.resolve(
  process.platform === 'win32'
    ? 'build/quickfill-windows/quickfill-host.exe'
    : 'native/windows/target/debug/quickfill-host'
);
const profile = crypto.randomUUID();
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-host-'));
const env = { ...process.env, LOCALAPPDATA: home };
const run = (caller, fixtureBin) =>
  spawn(fixtureBin || file, fixtureBin
    ? ['--exact', 'tests::synthetic_host', '--ignored', '--nocapture', '--test-threads=1']
    : [caller, '--parent-window=0'], {
    env,
    timeout: 15000,
    windowsHide: true,
  });

async function* replies(child, fixture) {
  let rest = Buffer.alloc(0);
  for await (const bytes of child.stdout) {
    rest = Buffer.concat([rest, bytes]);
    if (fixture) {
      const marker = Buffer.from('QF_FIXTURE_READY');
      const at = rest.indexOf(marker);
      const end = at < 0 ? -1 : rest.indexOf(10, at + marker.length);
      if (end < 0) {
        assert.ok(rest.length < 2048, 'missing fixture startup marker');
        continue;
      }
      rest = rest.subarray(end + 1);
      fixture = false;
    }
    while (rest.length >= 4) {
      const n = rest.readUInt32LE(0);
      assert.ok(n > 0 && n <= 1000000);
      if (rest.length < 4 + n) break;
      yield JSON.parse(rest.subarray(4, 4 + n).toString('utf8'));
      rest = rest.subarray(4 + n);
    }
  }
  assert.equal(rest.length, 0);
}

async function hasIpv6() {
  const server = net.createServer().listen(0, '::1');
  try {
    await once(server, 'listening');
    return true;
  } catch (error) {
    if (['EADDRNOTAVAIL', 'EAFNOSUPPORT', 'EPROTONOSUPPORT'].includes(error.code)) return false;
    throw error;
  } finally {
    server.close();
  }
}

// Preserve the registered Host header while checking both literal addresses.
function callbackAt(redirect, hostname) {
  return new Promise((resolve, reject) => {
    http.get({
      hostname, port: redirect.port, path: redirect.pathname + redirect.search,
      headers: { Host: redirect.host }, signal: AbortSignal.timeout(3000),
    }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject);
  });
}

let child;
try {
  assert.ok(fs.existsSync(file));
  const foreign = run('chrome-extension://untrusted/');
  const [exit] = await once(foreign, 'exit');
  assert.equal(exit, 0, 'foreign origin must exit before reading any input');
  const oldDir = path.join(home, 'QuickFill', 'Connections');
  fs.mkdirSync(oldDir, { recursive: true });
  for (const ext of ['bin', 'tmp']) fs.writeFileSync(path.join(oldDir, profile + '.' + ext), 'synthetic old record');
  execFileSync(file, ['--remove-legacy-connections'], { env, windowsHide: true });
  assert.deepEqual(fs.readdirSync(oldDir), [profile + '.lock']);
  fs.rmSync(path.join(home, 'QuickFill'), { recursive: true });
  child = run(origin);
  let stream = replies(child);
  let id;
  const receive = async () => {
    const { value } = await stream.next();
    assert.equal(value?.id, id);
    return value;
  };
  function send(fields) {
    id = crypto.randomUUID();
    const data = Buffer.from(JSON.stringify({ profile, id, ...fields, action: 'session.' + fields.action }));
    const size = Buffer.alloc(4);
    size.writeUInt32LE(data.length);
    child.stdin.write(Buffer.concat([size, data]));
    return receive();
  }
  async function quit() {
    const done = once(child, 'exit', { signal: AbortSignal.timeout(3000) });
    child.stdin.end();
    assert.equal((await done)[0], 0);
  }
  assert.deepEqual((await send({action: 'status'})).providers, process.platform === 'win32' ? ['classic'] : []);
  assert.equal((await send({action: 'connect', provider: 'gmail'})).reason, 'provider-unavailable');
  await quit();
  // The fixture runs the same native protocol, token renewal and mailbox code.
  // Its HTTP transport is replaced at compile time; the shipped executable
  // cannot enable this transport via an argument or environment variable.
  const artifacts = execFileSync('cargo', [
    'test', '--no-run', '--locked', '--message-format=json', '--manifest-path', 'native/windows/Cargo.toml',
  ], { encoding: 'utf8' }).trim().split('\n').map(line => JSON.parse(line));
  const fixtureBin = artifacts.find(a => a.target?.name === 'quickfill-host' && a.profile?.test && a.executable)?.executable;
  assert.ok(fixtureBin);
  function startFixture() {
    child = run(origin, fixtureBin);
    stream = replies(child, true);
  }
  startFixture();
  let prior;
  for (const provider of ['gmail', 'outlook']) {
    const google = provider === 'gmail';
    const m = await send({ action: 'connect', provider });
    const u = new URL(m.url);
    assert.equal(u.origin, google ? 'https://accounts.google.com' : 'https://login.microsoftonline.com');
    const q = u.searchParams;
    assert.ok(q.get('prompt').split(' ').includes('select_account'));
    assert.equal(q.get('code_challenge_method'), 'S256');
    assert.equal(q.get('code_challenge').length, 43);
    assert.equal(q.has('client_secret'), false);
    assert.notEqual(q.get('state'), prior);
    prior = q.get('state');
    const redirect = new URL(q.get('redirect_uri'));
    assert.equal(redirect.hostname, google ? '127.0.0.1' : 'localhost');
    assert.equal(redirect.protocol, 'http:');
    redirect.searchParams.set('error', 'access_denied');
    redirect.searchParams.set('state', 'wrong');
    const deny = () =>
      fetch(redirect, { redirect: 'error', signal: AbortSignal.timeout(3000) }).then((res) => res.status);
    assert.equal(await deny(), 400);
    const ipv6 = !google && await hasIpv6();
    if (!google) {
      assert.equal(await callbackAt(redirect, '127.0.0.1'), 400);
      if (ipv6) assert.equal(await callbackAt(redirect, '::1'), 400);
    }
    redirect.searchParams.set('state', prior);
    assert.equal(ipv6 ? await callbackAt(redirect, '::1') : await deny(), 200);
    assert.equal((await receive()).reason, 'authorization-denied');
    assert.equal((await send({ action: 'status' })).connected, false);
    assert.equal((await send({ action: 'poll' })).reason, 'not-connected');
  }
  const setup = {action: 'connect', provider: 'gmail'};
  const pending = await send(setup);
  const callback = new URL(new URL(pending.url).searchParams.get('redirect_uri'));
  await quit();
  await assert.rejects(callbackAt(callback, '127.0.0.1'), { code: 'ECONNREFUSED' });

  for (const provider of ['gmail', 'outlook']) {
    startFixture();
    assert.equal((await send({ action: 'status' })).connected, false);
    assert.equal((await send({ action: 'poll' })).reason, 'not-connected');
    assert.equal((await send({ ...setup, clientId: 'foreign' })).reason, 'update-extension');
    const m = await send({action: 'connect', provider});
    const params = new URL(m.url).searchParams;
    const redirect = new URL(params.get('redirect_uri'));
    redirect.searchParams.set('code', 'code');
    redirect.searchParams.set('state', params.get('state'));
    assert.equal(await callbackAt(redirect, '127.0.0.1'), 200);
    assert.equal((await receive()).connected, true);
    assert.equal((await send({ action: 'status' })).account, 'tester@example.test');
    const poll = await send({ action: 'poll' });
    assert.equal(poll.rows.length, 1);
    assert.match(poll.rows[0].text, /054719823/);
    assert.doesNotMatch(JSON.stringify(poll), /rotated-token|synthetic-client-secret/);
    assert.deepEqual(fs.readdirSync(home), [], 'a connected mailbox must leave the app data directory empty');
    if (provider === 'gmail') await quit();
    else {
      const stopped = once(child, 'exit');
      child.kill('SIGKILL');
      await stopped;
    }
  }
  startFixture();
  const local = await send({action:'connect',provider:'classic'});
  assert.equal(local.connected,true);
  assert.equal(local.account,'quickfill.synthetic@gmail.com');
  assert.equal(local.url,undefined);
  assert.equal((await send({action:'status'})).provider,'classic');
  const localPoll = await send({action:'poll'});
  assert.equal(localPoll.rows.length,1);
  assert.match(localPoll.rows[0].text,/054719823/);
  assert.deepEqual(fs.readdirSync(home), []);
  await quit();
  startFixture();
  assert.deepEqual(await send({ action: 'status' }), { id, ok: true, connected: false, providers: ['classic','gmail', 'outlook'] });
  assert.equal((await send({ action: 'poll' })).reason, 'not-connected');
  await quit();
  assert.deepEqual(fs.readdirSync(home), []);
  console.log('PASS session-only classic Outlook, direct Gmail and Outlook, synthetic exact mail, no saved credentials, quit during sign-in, restart after exit and forced termination');
} finally {
  child?.kill();
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}
