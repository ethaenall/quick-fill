import { fixtureRequest as fetch } from './fixture-request.mjs';
// Simulated upstream arrival. Both builds run the real /code route in fresh,
// child-process-restricted Node instances with disposable home directories.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

async function trial(root, route, offset) {
  assert.equal(process.permission?.has('child'), false, 'Never invoke real Mail');
  const home = process.env.AUTOFILL_HOME;
  assert.equal(os.homedir(), home);
  const index = path.join(home, 'Library/Mail/V10/MailData/Envelope Index');
  fs.mkdirSync(path.dirname(index), { recursive: true });
  const db = new DatabaseSync(index);
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE messages(date_received, sender, subject, summary, mailbox, deleted);
    CREATE TABLE addresses(address, comment); CREATE TABLE subjects(subject);
    CREATE TABLE summaries(summary); CREATE TABLE mailboxes(url);
    INSERT INTO addresses VALUES('synthetic@campus.edu', 'Admissions');
    INSERT INTO subjects VALUES('Verification code');
    INSERT INTO summaries VALUES('Your temporary PIN is 054712893');`);
  const account = 'synthetic@example.test';
  let available, checks = 0;
  // Mail is running and downloads an available message 75 ms after refresh.
  childProcess.execFile = (command, ...args) => {
    const callback = args.at(-1);
    assert.ok(['pgrep', 'osascript'].includes(path.basename(command)));
    if (command.endsWith('osascript')) {
      checks++;
      if (performance.now() >= available) setTimeout(() => {
        db.exec('INSERT INTO messages VALUES(unixepoch(),1,1,1,NULL,0)');
      }, 75);
    }
    queueMicrotask(() => callback(null, { stdout: '' }));
  };
  syncBuiltinESMExports();
  const moduleAt = file => import(pathToFileURL(path.join(root, 'helper', file)));
  assert.equal((await moduleAt('lib/mail.mjs')).envelopeIndexPath(), index);
  const { createServer } = await moduleAt('server.mjs');
  const { createGmailSource } = await moduleAt('lib/gmail-api.mjs');
  const gmailAuth = { accessToken: async () => 'fixture', close() {} };
  const labelIds = ['INBOX'];
  const gmailSource = createGmailSource({ account, auth: gmailAuth, async fetchImpl(input) {
    const url = new URL(input);
    const operation = url.pathname.split('/').pop();
    await sleep(25);
    if (operation === 'profile') return Response.json({ emailAddress: account });
    if (operation === 'messages') {
      checks++;
      const matchesLabels = url.searchParams.getAll('labelIds').every((label) => labelIds.includes(label));
      return Response.json({ messages: matchesLabels && performance.now() >= available ? [{ id: 'abc' }] : [] });
    }
    assert.equal(operation, 'abc');
    return Response.json({ id: 'abc', labelIds, internalDate: String(Date.now()), payload: {
      headers: [{ name: 'From', value: 'synthetic@campus.edu' }, { name: 'subject', value: 'Verification code' }],
      mimeType: 'text/plain', body: { data: Buffer.from('Your temporary PIN is 054712893').toString('base64url') },
    } });
  } });
  const token = randomUUID();
  const server = createServer({
    channelKey: token, sources: { mail: route === 'mail', gmail: route === 'gmail', messages: false, browser: false },
    gmail: { account, mode: 'direct' }, windowMinutes: 10, ollama: { enabled: false },
  }, { gmailAuth, gmailSource }).listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    server.prependOnceListener('request', () => { available = performance.now() + offset; });
    const res = await fetch('http://127.0.0.1:' + server.address().port + '/code?wait=8&passive=1&host=admissions.campus.edu',
      { headers: { 'x-autofill-token': token } });
    const result = await res.json();
    const latencyMs = performance.now() - available;
    assert.ok(result.found && result.promptFill && !result.autoFill);
    assert.equal(result.code, '054712893');
    assert.equal(result.source, route);
    assert.ok(checks > 0 && latencyMs >= 0);
    return { route, offset, checks, latencyMs, exact: true };
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await server.telemetry.close();
    db.close();
  }
}

if (process.argv[2] === '--trial') {
  console.log(JSON.stringify(await trial(process.argv[3], process.argv[4], Number(process.argv[5]))));
} else {
  const script = fileURLToPath(import.meta.url);
  const samples = [];
  const builds = { updated: process.cwd() };
  if (process.argv[2]) builds.baseline = path.resolve(process.argv[2]);
  for (const offset of [250, 750, 1250, 1750, 2250, 2750]) {
    for (const route of ['mail', 'gmail']) {
      for (const [kind, root] of Object.entries(builds)) {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-fetch-'));
        try {
          const output = childProcess.execFileSync(process.execPath, ['--no-warnings', '--permission',
            '--allow-fs-read=' + script, '--allow-fs-read=' + root, '--allow-fs-read=' + home,
            '--allow-fs-write=' + home, script, '--trial', root, route, String(offset)],
          { env: { HOME: home, AUTOFILL_HOME: home }, timeout: 12000, encoding: 'utf8' });
          const sample = { kind, ...JSON.parse(output) };
          samples.push(sample);
          console.error(sample);
        } finally { fs.rmSync(home, { recursive: true, force: true }); }
      }
    }
  }
  console.log(JSON.stringify({ node: process.version, providers: 'simulated', samples }));
}
