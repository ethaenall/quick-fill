// Native Safari + isolated launchd job. Optional comparison with an always-running checkout.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { fixtureRequest } from '../fixture-request.mjs';
import { randomUUID, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { testAgent, unusedPort } from './agent.mjs';

const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8' });
const trials = Number(process.argv[2] || 12);
const foreground = process.env.QF_BENCH_FOREGROUND === '1';
const delivery = process.env.QF_BENCH_DELIVERY === '1';
assert.ok(Number.isInteger(trials) && trials >= 1 && trials <= 50);
const old = process.argv[3] && path.resolve(process.argv[3]);
const app = process.env.QUICKFILL_APP || (fs.existsSync('/Applications/Quick Fill.app')
  ? '/Applications/Quick Fill.app' : path.join(os.homedir(), 'Applications/Quick Fill.app'));
const resources = path.join(app, 'Contents/PlugIns/Quick Fill Extension.appex/Contents/Resources');
run('codesign', ['--verify', '--deep', '--strict', app]);
const read = file => fs.readFileSync(file, 'utf8');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-wake-'));
const prefix = '/' + randomUUID() + '/';
const inbox = path.join(dir, 'MailData/Envelope Index');
const bodies = path.join(dir, 'fixture/INBOX.mbox', randomUUID(), 'Data/Messages');
const samples = [], builds = {}, done = Promise.withResolvers();
const codes = ['047201', 'k4M2xB', '054712893', '082195'];
let site, url, db, agent, child, timer, version, arrival;

async function setup(kind) {
  const cold = kind === 'cold', home = path.join(dir, kind);
  const extension = cold ? resources : path.join(old, 'extension');
  const scripts = ['shared.js', 'background.js', 'content.js'].map(name => {
    const script = read(path.join(extension, name));
    if (cold) assert.ok(script === read(path.join('extension', name)), 'Rebuild installed ' + name);
    return script;
  });
  const fixture = read('test/safari/wake-frame.js') + '\n' + scripts[0] + '\n{\n' + scripts[1] +
    '\n}\n{ const window = simulatedWindow, location = new URL(tab.url);\n' + scripts[2] + '\n}';
  const token = randomBytes(32).toString('base64url'), node = process.execPath;
  fs.mkdirSync(home);
  const port = await unusedPort();
  const script = path.resolve(cold ? '.' : old, 'helper/server.mjs');
  const env = { AUTOFILL_HOME: home, AUTOFILL_MAIL_DB: inbox, AUTOFILL_MESSAGES_DB: path.join(dir, 'unused') };
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ ...(cold ? {channelVersion:1,channelKey:token} : {token}), port,
    sources: { messages: false, mail: true, gmail: false, browser: false }, ollama: { enabled: false } }));
  if (cold) {
    agent = testAgent({ home, script, port, env });
  } else {
    child = spawn(node, ['--no-warnings', script], { env: { ...process.env, ...env }, stdio: ['ignore','pipe','inherit'] });
    await once(child.stdout, 'data', { signal: AbortSignal.timeout(5000) });
  }
  const get = resource => (cold ? fixtureRequest : fetch)('http://127.0.0.1:' + port + '/' + resource, {
    headers: { 'x-autofill-token': token }, signal: AbortSignal.timeout(5000),
  });
  assert.equal((await get('health')).status, 200);
  builds[kind] = { fixture, get };
}

async function deliver(i, sequence = i) {
  const mode = delivery ? ['together', 'missing', 'in-place', 'rename'][(i + Math.floor(i / 4)) % 4] : 'together';
  let complete;
  db.exec('BEGIN; DELETE FROM messages');
  for (const [k, code] of [codes[i % 4], '739154'].entries()) {
    const mime = 'Content-Type: text/html\r\n\r\n<p>Your ' +
      (code.length === 9 ? 'temporary PIN' : 'verification code') + ' is <b>' + code + '</b></p>';
    const id = sequence * 2 + k + 1;
    const full = path.join(bodies, id + '.emlx'), partial = path.join(bodies, id + '.partial.emlx');
    const bytes = Buffer.byteLength(mime) + '\n' + mime;
    if (k || mode === 'together') fs.writeFileSync(full, bytes);
    else {
      if (mode !== 'missing') fs.writeFileSync(partial, bytes.slice(0, 20));
      complete = () => {
        if (mode === 'missing') fs.writeFileSync(full, bytes);
        if (mode === 'in-place') fs.appendFileSync(partial, bytes.slice(20));
        if (mode === 'rename') {
          fs.writeFileSync(full + '.tmp', bytes);
          fs.renameSync(full + '.tmp', full);
        }
      };
    }
    db.prepare('INSERT INTO messages(rowid,date_received,sender,subject,mailbox,deleted) VALUES(?,unixepoch()-?, ?,1,1,0)')
      .run(id, 1 - k, k + 1);
  }
  db.exec('COMMIT');
  const indexed = performance.now();
  if (complete) {
    await sleep([90, 240, 490, 710][i % 4]);
    complete();
  }
  arrival = { mode, indexed, ready: performance.now() };
}

const kinds = old ? ['cold', 'warm'] : ['cold'];
const order = Array.from({ length: trials }, (_, i) => (i % 2 ? kinds.slice().reverse() : kinds).map(kind => ({ i, kind }))).flat();
async function handle(req, res) {
  const match = /Version\/([\d.]+).* Safari\//.exec(req.headers['user-agent'] || '');
  if (!match || req.headers.host !== new URL(url).host || !req.url.startsWith(prefix) ||
      (req.method === 'POST' && req.headers.origin !== new URL(url).origin)) return res.writeHead(403).end();
  version = match[1];
  const send = (type, body) => res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; form-action 'none'" }).end(body);
  const route = req.url.slice(prefix.length);
  if (!route) return send('text/html', `<!doctype html><title>Quick Fill wake benchmark</title>
    <h1>${delivery ? 'New mail while waiting' : 'First fill after idle'}</h1><p id="progress"></p><script>
    (async () => {
      for (let n = 0; n < ${order.length}; n++) {
        document.getElementById('progress').textContent = 'Synthetic form ' + (n + 1) + ' of ${order.length}';
        await fetch(n + '/start');
        const frame = document.createElement('iframe');
        frame.width = 480;
        frame.src = n + '/form';
        const filled = new Promise(resolve => {
          onmessage = e => { if (e.source === frame.contentWindow && e.data === 'submitted') resolve(); };
        });
        document.body.append(frame);
        await filled;
        frame.remove();
      }
    })();
    </script>`);
  const n = samples.length;
  if (!order[n] || !route.startsWith(n + '/')) return res.writeHead(404).end();
  const { i, kind } = order[n], { fixture, get } = builds[kind];
  const action = route.slice(String(n).length + 1);
  if (process.env.QF_BENCH_TRACE) console.error(n + 1, action.split('?')[0]);
  if (action === 'start') {
    clearTimeout(timer);
    timer = setTimeout(() => done.reject(Error('Timed out on trial ' + (i + 1) + ' ' + kind + '. Keep the Safari benchmark tab visible.')), 90_000);
    if (delivery) {
      arrival = null;
      db.exec('DELETE FROM messages');
    } else if (n % kinds.length === 0) {
      if (n !== 0 || !foreground) await sleep(26_000);
      assert.equal(agent.pid(), 0, 'Helper must exit naturally before each pair');
      await deliver(i);
    }
    return res.writeHead(204).end();
  }
  const code = codes[i % 4], split = i % 4 === 3;
  if (action === 'form') {
    const input = '<input style="width:48px" autocomplete="one-time-code" name="otp" maxlength="1">';
    return send('text/html', '<!doctype html><form>' + (split ? input.repeat(code.length) :
      '<input autocomplete="one-time-code" name="otp" maxlength="' + code.length + '">') +
      '</form><script src="fixture.js"></script>');
  }
  if (action === 'fixture.js') return send('text/javascript', fixture);
  if (action === 'health' || action.startsWith('code?')) {
    const waiting = get(action);
    if (delivery && action.startsWith('code?')) {
      assert.equal(arrival, null);
      await sleep(150);
      await deliver(i, n);
    }
    const result = await waiting;
    assert.equal(result.status, 200);
    const body = await result.text();
    if (delivery && action.startsWith('code?')) {
      assert.equal(JSON.parse(body).code, code);
      arrival.reply = performance.now();
    }
    return send('application/json', body);
  }
  if (action === 'submit' && req.method === 'POST') {
    let raw = '';
    for await (const chunk of req) { raw += chunk; assert.ok(raw.length <= 4096); }
    const { parts, ms, promptMs, prompts, visible } = JSON.parse(raw);
    const received = performance.now();
    assert.deepEqual(parts, split ? [...code] : [code]);
    assert.equal(prompts, 1);
    assert.ok(ms >= promptMs && promptMs > 0);
    if (kind === 'cold') assert.ok(agent.pid(), 'No activated helper');
    const row = { trial: i + 1, kind, ms, promptMs, visible, exact: true };
    if (delivery) Object.assign(row, {
      kind: kind === 'cold' ? 'updated' : 'baseline', mode: arrival.mode, bodyDelayMs: arrival.ready - arrival.indexed,
      helperMs: arrival.reply - arrival.ready, submittedMs: received - arrival.ready,
    });
    samples.push(row);
    console.error(row);
    res.writeHead(204).end();
    if (samples.length === order.length) done.resolve();
    return;
  }
  res.writeHead(404).end();
}

try {
  fs.mkdirSync(path.dirname(inbox));
  fs.mkdirSync(bodies, { recursive: true });
  db = new DatabaseSync(inbox);
  if (delivery) db.exec('PRAGMA journal_mode=WAL');
  db.exec(`CREATE TABLE messages(date_received INTEGER, sender INTEGER, subject INTEGER, summary INTEGER, mailbox INTEGER, deleted INTEGER);
    CREATE TABLE addresses(address TEXT, comment TEXT); CREATE TABLE subjects(subject TEXT);
    CREATE TABLE summaries(summary TEXT); CREATE TABLE mailboxes(url TEXT);
    INSERT INTO addresses VALUES('synthetic@campus.edu','Admissions'),('sender@other.example','Other');
    INSERT INTO subjects VALUES('Verify your login'); INSERT INTO mailboxes VALUES('imap://fixture/INBOX')`);
  for (const kind of kinds) await setup(kind);
  site = http.createServer((req, res) => handle(req, res).catch(error => { res.destroy(); done.reject(error); })).listen(0, '127.0.0.1');
  await once(site, 'listening');
  url = 'http://127.0.0.1:' + site.address().port + prefix;
  if (foreground && !delivery) await sleep(26_000); // Open at the first measurement, after the helper sleeps.
  timer = setTimeout(() => done.reject(Error('Safari did not start')), 30_000);
  run('open', [...(foreground ? [] : ['-g']), '-b', 'com.apple.Safari', url]);
  await done.promise;
  console.log(JSON.stringify({ version, node: process.version, nativeApproval: 'simulated', samples }));
} finally {
  clearTimeout(timer);
  if (url) {
    try { run('osascript', ['-e', 'tell application "Safari" to close (every tab of every window whose URL is "' + url + '")']); } catch {}
  }
  site?.closeAllConnections();
  site?.close();
  const pid = agent?.pid();
  agent?.stop();
  if (child?.exitCode === null && child.signalCode === null && child.kill()) await once(child, 'exit');
  // bootout can return while Node is still flushing diagnostics to the test home.
  for (let tries = 0; pid && tries < 100; tries++) {
    try { process.kill(pid, 0); } catch { break; }
    await sleep(50);
  }
  db?.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
