import { fixtureRequest as fetch } from './fixture-request.mjs';
// Every database, helper setting and message used here is synthetic.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { textFromEmlx } from '../helper/lib/mail.mjs';

function report(label, samples) {
  samples.sort((a, b) => a - b);
  const percentile = p => samples[Math.ceil(samples.length * p) - 1].toFixed(3);
  console.log(`${label}: p50 ${percentile(0.5)} ms, p95 ${percentile(0.95)} ms (n=${samples.length})`);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quick-fill-bench-'));
process.env.AUTOFILL_HOME = dir;
const dbPath = path.join(dir, 'chat.db');
process.env.AUTOFILL_MESSAGES_DB = dbPath;
const db = new DatabaseSync(dbPath);
let server;
try {
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE handle(ROWID INTEGER PRIMARY KEY, id TEXT);
    CREATE TABLE message(ROWID INTEGER PRIMARY KEY, text TEXT, attributedBody BLOB, date INTEGER, is_from_me INTEGER, handle_id INTEGER);
    INSERT INTO handle VALUES (1, 'fixture');
    BEGIN`);
  const ns = ms => BigInt(ms - 978307200000) * 1000000n;
  const insert = db.prepare('INSERT INTO message(text,date,is_from_me,handle_id) VALUES (?,?,0,1)');
  const now = Date.now();
  for (let i = 0; i < 50_000; i++) insert.run('Historical message', ns(now - 3_600_000 - i * 1000));
  insert.run('Your GitHub code is 111111', ns(now - 20_000));
  db.exec('COMMIT');

  const { loadConfig, createServer } = await import('../helper/server.mjs');
  const cfg = loadConfig();
  cfg.ollama.enabled = false;
  cfg.sources = { messages: true, mail: false, browser: false, gmail: false };
  server = createServer(cfg).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  async function lookup(host, since, wait = 0) {
    const response = await fetch(`${base}/code?host=${host}&since=${since}&wait=${wait}`, {
      headers: { 'x-autofill-token': cfg.channelKey },
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, 200);
    return response.json();
  }
  for (const indexed of [false, true]) {
    if (indexed) db.exec('CREATE INDEX message_date ON message(date)');
    const samples = [];
    for (let i = -10; i < 100; i++) {
      const start = performance.now();
      assert.equal((await lookup('github.com', now - 300_000)).code, '111111');
      if (i >= 0) samples.push(performance.now() - start);
    }
    const layout = indexed ? 'date index' : 'no index';
    report(`Messages /code, 50k old rows, ${layout}`, samples);
    const empty = [];
    for (let i = -10; i < 100; i++) {
      const start = performance.now();
      assert.equal((await lookup('acme.test', now)).found, false);
      if (i >= 0) empty.push(performance.now() - start);
    }
    report(`Messages /code, waiting on unchanged history, ${layout}`, empty);
  }

  const delivery = [];
  for (let i = 0; i < 60; i++) {
    await delay(2); // The inclusive cutoff must be later than the previous fixture row.
    const since = Date.now();
    const accepted = once(server, 'request');
    const waiting = lookup('acme.test', since, 3);
    await accepted;
    await delay(20 + (i % 8) * 3);
    const code = String(200000 + i);
    const start = performance.now();
    insert.run(`Your Acme code is ${code}`, ns(Date.now()));
    assert.equal((await waiting).code, code);
    delivery.push(performance.now() - start);
  }
  report('Committed Messages row to waiting HTTP response', delivery);

  const markup = '<table><tr><td class="label">Account update &amp; details</td></tr></table>';
  const msg = 'Content-Type: text/html\r\n\r\n<p>Your code is 551177</p>' + markup.repeat(700);
  const raw = Buffer.byteLength(msg) + '\n' + msg;
  const coldStart = performance.now();
  const firstResult = textFromEmlx(raw);
  const firstParseMs = performance.now() - coldStart;
  assert.match(firstResult, /Your code is 551177/);
  console.log(`First HTML email after helper startup: ${firstParseMs.toFixed(3)} ms (one per process)`);
  const parsing = [];
  for (let i = -25; i < 300; i++) {
    const start = performance.now();
    const result = textFromEmlx(raw);
    if (i >= 0) parsing.push(performance.now() - start);
    assert.match(result, /Your code is 551177/);
    assert.match(result, /Account update & details/);
  }
  report(`Apple Mail HTML, ${Buffer.byteLength(msg)} bytes`, parsing);
  console.log('Helper timings exclude provider delivery, Safari insertion and website sign-in.');
} finally {
  if (server) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await server.telemetry.close();
  }
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
