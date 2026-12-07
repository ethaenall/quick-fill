import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { privateDatabase } from './fixtures/private-db.mjs';
import crypto from 'node:crypto';
import { createTelemetry } from '../helper/lib/telemetry.mjs';
import { mayAutoFill, matchesBrand } from '../helper/lib/otp.mjs';

test('automatic routing binds exact reviewed hosts and rejects lookalikes and generic text', () => {
  const text = 'Your Google verification code is 482913\n@accounts.google.com #482913';
  for (const host of ['verification.com', 'code.com', 'app.com', 'accounts.google.com.evil.test', 'google.com.evil.co.uk', 'attacker.google.com', '__proto__', 'constructor', '']) {
    assert.equal(mayAutoFill(text, host), false, host);
  }
  assert.equal(mayAutoFill(text, 'accounts.google.com'), true);
  assert.equal(mayAutoFill('Your Apple code is 482913', 'app.com'), false);
  assert.equal(mayAutoFill('Your Acme code is 482913', 'acme.com'), false);
  assert.equal(matchesBrand('Northwest Registered Agent: Your Verification Code', 'id.northwestregisteredagent.com'), true);
  assert.equal(mayAutoFill('Your Microsoft code is 482913\n@login.live.com #482913', 'login.live.com'), true);
  assert.equal(mayAutoFill('Your Google code is 482913', 'github.com'), false);
});

test('telemetry is private, bounded, survives restart, and never persists free-form values', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'quickfill-metrics-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  let now = Date.UTC(2026, 10, 10);
  const metrics = createTelemetry({ home, maxBytes: 1000, now: () => now });
  for (let i = 1; i <= 300; i++) metrics.record('scan', { outcome: 'ok', durationMs: i, token: 'SECRET_TOKEN', code: '123456', host: 'private.test', text: 'PRIVATE_MESSAGE' });
  metrics.record('fill', { source: 'messages', outcome: 'filled', durationMs: 42 });
  metrics.record('fill', { source: 'PRIVATE_ADDRESS', outcome: 'PRIVATE_ERROR', reason: 'PRIVATE_MESSAGE' });
  for (let day = 0; day < 35; day++) {
    now += 86400000;
    for (let i = 0; i < 20; i++) metrics.record('lookup', { source: 'mail', outcome: 'empty', durationMs: i });
    await metrics.flush();
  }
  await metrics.close();
  const snapshot = metrics.snapshot();
  assert.equal(snapshot.timings['scan.ok'].sampleCount, 256);
  assert.equal(snapshot.timings['scan.ok'].p50Ms, 172);
  assert.equal(Object.keys(snapshot.daily).length, 30);
  assert.equal(snapshot.recent.length, 60);
  assert.equal(snapshot.counts['fill.messages.filled'], 1);
  const dir = path.join(home, 'diagnostics');
  const names = fs.readdirSync(dir);
  assert.ok(names.includes('events.jsonl.3'));
  assert.ok(!names.includes('events.jsonl.4'));
  for (const name of names) {
    const file = path.join(dir, name);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /SECRET_TOKEN|123456|private.test|PRIVATE_MESSAGE|PRIVATE_ADDRESS|PRIVATE_ERROR/);
  }
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  const restored = createTelemetry({ home });
  assert.equal(restored.snapshot().counts['fill.messages.filled'], 1);
  await restored.close();
});

test('diagnostics restore only bounded, allowlisted history and reset unreadable state', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'quickfill-metrics-restore-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const directory = path.join(home, 'diagnostics');
  fs.mkdirSync(directory);
  const statsPath = path.join(directory, 'stats.json');
  const at = Date.UTC(2026, 10, 10);
  const options = { home, now: () => at };
  const entry = { at, event: 'source_read', source: 'mail', outcome: 'ok', text: 'PRIVATE_TEXT' };
  fs.writeFileSync(statsPath, JSON.stringify({
    version: 1, since: 'PRIVATE_TEXT', counts: { 'fill.mail.filled': 3, 'scan.ok': -1, PRIVATE_KEY: 8 },
    timings: { 'fill.mail.filled': { count: 300, totalMs: 6000, maxMs: 30, samples: [...Array(260).fill(20), -1, 40, 'PRIVATE_TEXT'] },
      'source_read.mail.ok': { count: 1, maxMs: 2, totalMs: 2, samples: null } },
    daily: { '2026-11-10': { 'fill.mail.filled': 3, PRIVATE_KEY: 3 }, '2026-02-31': {}, PRIVATE_DAY: {} },
    recent: [...Array(65).fill(entry), null, { ...entry, at: -1 }, { ...entry, event: 'PRIVATE_EVENT' }],
    sources: { PRIVATE_SOURCE: entry, gmail: entry, mail: entry },
  }));
  const metrics = createTelemetry(options);
  const snapshot = metrics.snapshot();
  assert.equal(snapshot.since, at);
  assert.deepEqual(snapshot.counts, { 'fill.mail.filled': 3 });
  assert.deepEqual(snapshot.timings, { 'fill.mail.filled': { count: 300, meanMs: 20, maxMs: 30, p50Ms: 20, p95Ms: 20, sampleCount: 253 } });
  assert.deepEqual(snapshot.daily, { '2026-11-10': { 'fill.mail.filled': 3 } });
  assert.deepEqual(snapshot.sources, { mail: { at, event: 'source_read', source: 'mail', outcome: 'ok' } });
  assert.equal(snapshot.recent.length, 57);
  assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE/);
  metrics.record('service', { outcome: 'started' });
  await metrics.close();
  assert.doesNotMatch(fs.readFileSync(statsPath, 'utf8'), /PRIVATE/);

  fs.writeFileSync(statsPath, '{invalid JSON');
  const reset = createTelemetry(options);
  assert.deepEqual(reset.snapshot().counts, {});
  assert.equal(reset.snapshot().storageHealthy, false);
  reset.record('service', { outcome: 'started' });
  await reset.close();
  assert.equal(reset.snapshot().storageHealthy, true);
  assert.deepEqual(reset.snapshot().counts, { 'service.started': 1 });
});

test('concurrent browser counters serialize without losing historical totals', async () => {
  let listener;
  const data = { stats: { codes: 54, fields: 40, passwords: 0, since: 1000 } };
  const browser = { runtime: { onMessage: { addListener(fn) { listener = fn; } } }, storage: { local: {
    async get(key) { return structuredClone({ [key]: data[key] }); },
    async set(values) { Object.assign(data, structuredClone(values)); },
  } } };
  vm.runInNewContext(fs.readFileSync(new URL('../extension/background.js', import.meta.url), 'utf8'), { browser, URL, console });
  await Promise.all(Array.from({ length: 20 }, () => listener({ type: 'stat', kind: 'codes', n: 1 }, {})));
  assert.deepEqual(data.stats, { codes: 74, fields: 40, passwords: 0, since: 1000 });
});

test('actual OTP writer rejects length mismatches and counts only complete insertion', () => {
  class Input {
    constructor(maxLength = 6) { this.tagName = 'INPUT'; this.maxLength = maxLength; this.isConnected = true; this._value = ''; }
    get value() { return this._value; } set value(v) { this._value = v; }
    focus() {} blur() {} dispatchEvent() {}
  }
  const realm = vm.createContext({ HTMLInputElement: Input, InputEvent: class {}, Event: class {}, KeyboardEvent: class {} });
  vm.runInContext(fs.readFileSync(new URL('../extension/shared.js', import.meta.url), 'utf8'), realm);
  const short = new Input(4);
  assert.equal(realm.AF.fillOtp(short, '482913'), false);
  assert.equal(short.value, '');
  assert.equal(realm.AF.fillOtp(new Input(), '482913'), true);
  const split = Array.from({ length: 4 }, () => new Input(1));
  assert.equal(realm.AF.fillOtp(split, '482913'), false);
  assert.ok(split.every(el => el.value === ''));
  assert.equal(realm.AF.fillOtp(split, '8841'), true);
  assert.equal(split.map(el => el.value).join(''), '8841');
});

test('short generated passwords keep every required character class', () => {
  const realm = vm.createContext({ crypto: crypto.webcrypto });
  vm.runInContext(fs.readFileSync(new URL('../extension/shared.js', import.meta.url), 'utf8'), realm);
  for (const length of [8, 10, 12, 16]) for (let i=0;i<100;i++) {
    const password = realm.AF.generatePassword(length);
    assert.equal(password.length, length);
    assert.match(password, /[a-z]/); assert.match(password, /[A-Z]/); assert.match(password, /\d/);
  }
});

test('a new code request cancels the old tab lookup and stale cancellation cannot stop its replacement', async () => {
  let listener; const requests=[];
  const browser={runtime:{onMessage:{addListener(fn){listener=fn;}}},storage:{local:{async get(){return {helperConnection:{channelVersion:1,token:'x'.repeat(43),helperUrl:'http://127.0.0.1:47632'}};},async remove(){}}}};
  browser.runtime.sendNativeMessage = () => new Promise(resolve => requests.push(resolve));
  const realm=vm.createContext({browser,URL,URLSearchParams,AbortSignal,AbortController,setTimeout,clearTimeout,indexedDB:privateDatabase(),crypto:crypto.webcrypto});
  vm.runInContext(fs.readFileSync(new URL('../extension/background.js',import.meta.url),'utf8'),realm);
  const sender={frameId:0,url:'https://github.com/login',tab:{id:99,url:'https://github.com/login'}};
  const first=listener({type:'getCode',host:'github.com',wait:20,requestId:'first'},sender);
  for(let i=0;i<20;i++)await Promise.resolve();
  const second=listener({type:'getCode',host:'github.com',wait:20,requestId:'second'},sender);
  for(let i=0;i<20;i++)await Promise.resolve();
  assert.equal(requests.length, 2);
  await listener({type:'cancelCode',host:'github.com',requestId:'first'},sender);
  requests[0]({ok:true,manualOnly:true});
  requests[1]({ok:true,manualOnly:true});
  assert.equal((await first).reason, 'cancelled');
  assert.equal((await second).manualOnly, true);
});
