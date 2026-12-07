// Compare two fresh, nonpersistent system WebKit hosts. All input data is synthetic.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { fixtureRequest as fetch } from '../fixture-request.mjs';
import { randomUUID, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const run = (exe, args) => execFileSync(exe, args, { cwd: root, encoding: 'utf8' }).trim();
const args = process.argv.slice(2);
const activated = args.includes('--idle');
const idle = activated || args.includes('--idle-resident');
const trials = Number(args.find(arg => !arg.startsWith('--')) ?? 5);
assert.equal(process.platform, 'darwin', 'Requires macOS 15.4+ and Xcode command line tools');
assert.ok(Number.isSafeInteger(trials) && trials >= 1 && trials <= 50, 'Expected 1–50 trial pairs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-memory-'));
const sampler = path.join(dir, 'sample');
const host = path.join(dir, 'host');
const children = new Set();

function start(exe, args, env = process.env) {
  const child = spawn(exe, args, { cwd: root, env, stdio: ['pipe', 'pipe', 'inherit'] });
  children.add(child);
  child.on('exit', () => children.delete(child));
  const lines = [];
  createInterface({ input: child.stdout }).on('line', line => lines.push(line));
  async function expect(prefix) {
    const deadline = Date.now() + 15_000;
    while (children.has(child) && Date.now() < deadline) {
      const index = lines.findIndex(line => line.startsWith(prefix));
      if (index >= 0) return lines.splice(index, 1)[0];
      await delay(25);
    }
    throw new Error(`${path.basename(exe)} missing ${prefix} (received ${lines.join(', ')})`);
  }
  return { pid: child.pid, expect, command: name => child.stdin.write(name + '\n') };
}

async function fixture(base) {
  const mail = path.join(base, 'MailData', 'Envelope Index');
  const bodies = path.join(base, 'fixture', 'INBOX.mbox', randomUUID(), 'Data', 'Messages');
  const sms = path.join(base, 'chat.db');
  fs.mkdirSync(path.dirname(mail), { recursive: true });
  fs.mkdirSync(bodies, { recursive: true });
  const history = new DatabaseSync(sms);
  history.exec(`CREATE TABLE handle(ROWID INTEGER PRIMARY KEY, id TEXT);
    CREATE TABLE message(ROWID INTEGER PRIMARY KEY, text TEXT, attributedBody BLOB, date INTEGER, is_from_me INTEGER, handle_id INTEGER);
    INSERT INTO handle VALUES (1, 'fixture');
    WITH RECURSIVE old(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM old WHERE i < 50000)
    INSERT INTO message SELECT i, 'Old message', NULL, (unixepoch()-978307200-3600-i)*1000000000, 0, 1 FROM old;
    CREATE INDEX message_date ON message(date)`);
  history.close();
  const inbox = new DatabaseSync(mail);
  inbox.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE messages(date_received INTEGER, sender INTEGER, subject INTEGER, summary INTEGER, mailbox INTEGER, deleted INTEGER);
    CREATE TABLE addresses(address TEXT, comment TEXT); CREATE TABLE subjects(subject TEXT);
    CREATE TABLE summaries(summary TEXT); CREATE TABLE mailboxes(url TEXT);
    INSERT INTO addresses VALUES('synthetic@campus.edu','Admissions');
    INSERT INTO subjects VALUES('Verify your login'); INSERT INTO mailboxes VALUES('imap://fixture/INBOX')`);
  const mime = 'Content-Type: text/html\r\n\r\n<p>Your verification code is <b>035184</b></p>'
    + '<p>Message details</p>'.repeat(2200);
  const deliver = number => {
    const body = mime.replace('035184', String(35183 + number).padStart(6, '0'));
    fs.writeFileSync(path.join(bodies, number + '.emlx'), Buffer.byteLength(body) + '\n' + body);
    inbox.exec('INSERT INTO messages VALUES(unixepoch(),1,1,NULL,1,0)');
  };
  const token = randomBytes(32).toString('base64url');
  fs.writeFileSync(path.join(base, 'config.json'), JSON.stringify({
    channelVersion:1, channelKey:token, sources: { messages: true, mail: true, browser: false, gmail: false }, ollama: { enabled: false },
  }));
  if (activated) {
    const { testAgent, unusedPort } = await import('./agent.mjs');
    const port = await unusedPort();
    const agent = testAgent({ home: base, port, script: path.join(root, 'helper/server.mjs'),
      env: { AUTOFILL_MAIL_DB: mail, AUTOFILL_MESSAGES_DB: sms } });
    return { port, agent, token, deliver, mailBytes: Buffer.byteLength(mime), close() { agent.stop(); inbox.close(); } };
  }
  const helper = start(process.execPath, ['--no-warnings', '--input-type=module', '-e', `
    import { createServer, loadConfig } from './helper/server.mjs';
    const server = createServer(loadConfig());
    server.on('request', (req, res) => {
      if (req.url.startsWith('/rpc/')) {
        // A pending code request waits for the inbox; health and telemetry return immediately.
        const pending = setTimeout(() => {
          console.log('waiting');
          res.on('finish', () => console.log('response ' + res.statusCode));
        }, 150);
        res.on('close', () => clearTimeout(pending));
      }
    });
    server.listen(0, '127.0.0.1', () => console.log('port ' + server.address().port));
  `], { ...process.env, AUTOFILL_HOME: base, AUTOFILL_MESSAGES_DB: sms, AUTOFILL_MAIL_DB: mail });
  return { helper, token, deliver, mailBytes: Buffer.byteLength(mime), close: () => inbox.close() };
}

function copyExtension(base, name, settings) {
  const folder = path.join(base, 'extension');
  fs.cpSync(path.join(root, 'extension'), folder, { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(folder, 'manifest.json')));
  manifest.name = name; // Distinguish the benchmark's WebKit process from Safari's.
  manifest.background.scripts.unshift('settings.js');
  manifest.content_scripts[0].js.unshift('foreground.js');
  fs.writeFileSync(path.join(folder, 'settings.js'), `const benchmarkSettingsReady = browser.storage.local.set({settings:{gmailTab:false},helperConnection:${JSON.stringify(settings)}})`);
  const background = path.join(folder, 'background.js');
  fs.writeFileSync(background, fs.readFileSync(background, 'utf8').replace(
    'async function initializePrivateState() {', 'async function initializePrivateState() {\n  await benchmarkSettingsReady;'
  ));
  fs.writeFileSync(path.join(folder, 'foreground.js'), `
    Object.defineProperty(document, 'hidden', { value: false });
    document.hasFocus = () => true;
  `);
  fs.writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify(manifest));
  return folder;
}

// LaunchServices labels each XPC service with its host or extension name.
function processes(enabled, control, helper) {
  const groups = { helper: helper ? [helper] : [], background: [], enabled: [], control: [] };
  for (const app of run('/usr/bin/lsappinfo', ['list']).split(/(?=^\d+\) ")/m)) {
    const name = /^\d+\) "([^"]+)"/.exec(app)?.[1];
    const pid = Number(/\bpid = (\d+)/.exec(app)?.[1]);
    if (name === enabled + ' Web Extension') groups.background.push(pid);
    else if (name?.startsWith(enabled)) groups.enabled.push(pid);
    else if (name?.startsWith(control)) groups.control.push(pid);
  }
  for (const pids of Object.values(groups)) pids.sort((a, b) => a - b);
  assert.ok(groups.enabled.length >= 4 && groups.control.length === groups.enabled.length, 'Unequal or missing host processes');
  assert.ok(groups.background.length <= 1, 'Unexpected additional WebKit extension background');
  return groups;
}

function sample(groups) {
  const ids = Object.values(groups).flat();
  assert.equal(ids.length, new Set(ids).size);
  const records = new Map(run(sampler, ids.map(String)).split('\n').map(line => {
    const [pid, physical, rss, peak] = line.split(' ').map(Number);
    return [pid, { physical, rss, peak }];
  }));
  const result = {};
  for (const [scope, pids] of Object.entries(groups)) {
    result[scope] = pids.reduce((bytes, id) => bytes + records.get(id).physical, 0);
  }
  result.extra = result.enabled - result.control;
  result.total = result.helper + result.background + result.extra;
  result.helperRSS = records.get(groups.helper[0])?.rss ?? 0;
  result.helperPeak = records.get(groups.helper[0])?.peak ?? 0;
  return result;
}

async function stop() {
  await Promise.all(Array.from(children, child => new Promise(resolve => {
    child.once('exit', resolve);
    child.kill();
  })));
}

async function trial(index) {
  const base = path.join(dir, String(index));
  const data = await fixture(base);
  try {
    const port = data.port || Number((await data.helper.expect('port ')).slice(5));
    if (idle) {
      const health = await fetch('http://127.0.0.1:' + port + '/health', { headers: { 'x-autofill-token': data.token } });
      assert.equal(health.status, 200);
    }
    const enabled = `QF${process.pid}T${index}On`;
    const control = `QF${process.pid}T${index}Off`;
    const extension = copyExtension(base, enabled, {
      helperUrl: `http://127.0.0.1:${port}`, token: data.token, channelVersion:1,
    });
    const apps = {};
    for (const name of index % 2 === 1 ? [enabled, control] : [control, enabled]) {
      const exe = path.join(base, name);
      fs.copyFileSync(host, exe);
      apps[name] = start(exe, name === enabled ? [extension] : []);
      await apps[name].expect('loaded');
    }
    const stages = {};
    const getGroups = () => processes(enabled, control, activated ? data.agent.pid() : data.helper.pid);
    assert.equal(getGroups().background.length, 1, 'Expected one loaded extension');
    async function measure(name, work) {
      const groups = getGroups();
      const began = performance.now();
      let done = false;
      const rows = [];
      async function collect() {
        while (!done) {
          rows.push({ ms: Math.round(performance.now() - began), ...sample(groups) });
          await delay(Math.max(0, began + rows.length * 100 - performance.now()));
        }
      }
      await Promise.all([collect(), work().finally(() => { done = true; })]);
      assert.deepEqual(getGroups(), groups, 'WebKit processes changed during measurement');
      stages[name] = rows;
    }
    async function showForm() {
      for (const app of Object.values(apps)) app.command('form');
      await data.helper.expect('waiting');
    }
    async function fill(number) {
      data.deliver(number);
      assert.equal(await data.helper.expect('response '), 'response 200');
      await apps[enabled].expect('unlock');
      await delay(1000);
      apps[control].command('control');
      await apps[control].expect('control');
      await delay(300);
      for (const app of Object.values(apps)) {
        app.command('check');
        await app.expect('filled');
      }
    }
    if (idle) {
      await delay(45_000);
      if (activated) assert.equal(data.agent.pid(), 0, 'Helper is still running');
      await measure('idle', () => delay(3000));
      data.deliver(1);
      apps[enabled].command('timed');
      await apps[enabled].expect('unlock');
      await delay(300);
      apps[enabled].command('check');
      const fillMs = Number((await apps[enabled].expect('filled ')).slice(7));
      assert.ok(fillMs > 0);
      console.error('Verified first fill in', fillMs, 'ms. Idle background bytes:', stages.idle[0].background);
      return { stages, fillMs, mailBytes: data.mailBytes };
    }
    await delay(2000);
    await measure('idle', () => delay(3000));
    await showForm();
    await measure('waiting', () => delay(4000));
    await measure('filling', async () => {
      await fill(1);
      await delay(2000);
    });
    await measure('repeated', async () => {
      for (let number = 2; number <= 10; number++) {
        await showForm();
        await fill(number);
      }
    });
    await delay(30_000);
    await measure('after', () => delay(3000));
    return { stages, mailBytes: data.mailBytes };
  } finally {
    await stop();
    data.close();
  }
}

try {
  run('xcrun', ['clang', '-O2', 'test/memory/sample.c', '-o', sampler]);
  const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
  run('xcrun', ['swiftc', '-O', '-parse-as-library', '-target', arch + '-apple-macos15.4', 'test/memory/WebKitHost.swift', '-o', host]);
  const results = [];
  for (let i = 1; i <= trials; i++) {
    console.error(`Memory trial ${i} of ${trials}`);
    results.push(await trial(i));
  }
  const mean = values => values.reduce((a, b) => a + b, 0) / values.length;
  const mib = bytes => Number((bytes / 2 ** 20).toFixed(2));
  const summary = {};
  for (const phase of Object.keys(results[0].stages)) {
    const pairs = results.map(r => r.stages[phase]);
    const average = key => pairs.map(rows => mean(rows.map(r => r[key])));
    const totals = average('total');
    summary[phase] = {
      helper: mib(mean(average('helper'))), background: mib(mean(average('background'))),
      otherWebKit: mib(mean(average('extra'))), total: mib(mean(totals)),
      lowestTrial: mib(Math.min(...totals)), highestTrial: mib(Math.max(...totals)),
      highestSample: mib(Math.max(...pairs.map(rows => Math.max(...rows.map(r => r.total))))),
    };
  }
  const meta = {
    version: JSON.parse(fs.readFileSync(path.join(root, 'extension/manifest.json'))).version,
    node: process.version, macOS: run('sw_vers', ['-productVersion']), cpu: os.cpus()[0].model,
    webKit: run('/usr/libexec/PlistBuddy', ['-c', 'Print CFBundleVersion',
      '/System/Library/Frameworks/WebKit.framework/Resources/Info.plist']),
    trials, intervalMs: 100, summaryUnit: 'MiB', sampleUnit: 'bytes',
    nativeApproval: 'simulated', activated, samples: results.reduce((n, r) => n + Object.values(r.stages).flat().length, 0),
  };
  if (args.includes('--json')) console.log(JSON.stringify({ meta, summary, results }));
  else {
    console.log(meta);
    console.log('Mean incremental physical footprint, MiB. Each pair receives equal weight.');
    console.table(summary);
  }
} finally {
  await stop();
  fs.rmSync(dir, { recursive: true, force: true });
}
