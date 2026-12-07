import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { webcrypto as crypto } from 'node:crypto';

const source = fs.readFileSync(new URL('../extension/content.js', import.meta.url), 'utf8');
const defer = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const drain = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
const result = (extra = {}) => ({ ok: true, found: true, code: '482913', source: 'messages', brandMatch: true, autoFill: true, ...extra });

async function fixture({ model = false, protocol = 'https:', reject = false, split = false } = {}) {
  const settings = { autoOtp: true, profileMode: 'off', disabledHosts: [], useLocalModel: model };
  const otp = { tagName: 'INPUT', isConnected: true, value: '', maxLength: 6, d: { type: 'text', label: 'Verification code' } };
  const fields = [otp];
  if (split) {
    otp.maxLength = 1;
    for (let i = 1; i < 6; i++) fields.push({ ...otp, d: { ...otp.d } });
  }
  if (model) fields.push({ tagName: 'INPUT', isConnected: true, d: { type: 'text', label: 'Mystery field' } });
  const classify = defer(), autoProfile = defer(), redeemProfile = defer(), codes = [], calls = [], buttons = [], fills = [], timers = new Map(), listeners = {};
  let nextTimer = 1, messageListener;
  function node() {
    const selectors = {};
    return { style: {}, isConnected: false, querySelector(s) { return selectors[s] ||= node(); },
      replaceChildren() {}, attachShadow() { return node(); }, remove() { this.isConnected = false; } };
  }
  const document = {
    hidden: false, addEventListener(name, fn) { listeners[name] = fn; },
    hasFocus: () => true, querySelectorAll: () => [], querySelector: () => null,
    createElement(tag) { const el = node(); if (tag === 'button') buttons.push(el); return el; },
    documentElement: { appendChild(el) { el.isConnected = true; } },
  };
  fields.forEach(el => { el.ownerDocument = document; });
  const reads = [], writes = [];
  const browser = {
    runtime: { id: 'test-extension', onMessage: { addListener(fn) { messageListener = fn; } }, async sendMessage(m) {
      calls.push(m);
      if (m.type === 'getSettings') return settings;
      if (m.type === 'classify') return classify.promise;
      if (m.type === 'openReview') return { ok: true };
      if (m.type === 'requestProfile') return { ok: true, reviewId: 'profile-ticket' };
      if (m.type === 'autoProfile') return autoProfile.promise;
      if (m.type === 'redeemProfile') return redeemProfile.promise;
      if (m.type === 'getCode') { const pending = defer(); codes.push({ ...pending, message: m }); return pending.promise; }
    } },
    storage: {
      local: {
        async get(key) { reads.push(key); return { profile: { email: 'synthetic@example.test' } }; },
        async set(value) { writes.push(value); },
      },
      onChanged: { addListener(fn) { listeners.storage = fn; } },
    },
  };
  const AF = {
    collectFields() { return fields; }, findSplitGroups() { return split ? [[...fields]] : []; },
    describe(el) { return el.d; }, classifyDescriptor(d) { return { label: d === otp.d ? 'otp' : 'unknown' }; },
    signature: JSON.stringify, PROFILE_LABELS: [], SAFE_LABELS: new Set(['email', 'firstName', 'lastName']), isVisible: () => true, onScreen: () => true,
    fillOtp(target, code) {
      fills.push({ target, code });
      if (!reject) {
        if (Array.isArray(target)) target.forEach((el, i) => { el.value = code[i]; });
        else target.value = code;
      }
      return !reject;
    },
    fillProfileValues(targets, values, { validate }) {
      let count = 0;
      for (const { index, value } of values) {
        const target = targets[index].el;
        if (validate(target)) { target.value = value; count++; }
      }
      return count;
    },
  };
  const window = {}; window.top = window;
  const context = vm.createContext({ crypto, Uint8Array, browser, AF, window, document, location: { hostname: 'github.com', protocol, origin: protocol + '//github.com', href: protocol + '//github.com/test' }, performance, console,
    queueMicrotask, MutationObserver: class { observe() {} },
    setTimeout(fn) { const id = nextTimer++; timers.set(id, fn); return id; }, clearTimeout(id) { timers.delete(id); },
  });
  // Expose closure functions only inside the test realm; production files are unchanged.
  vm.runInContext(source.replace(/\}\)\(\);\s*$/, 'globalThis.audit = { scan, pollCode }; })();'), context);
  // Do not advance the fixture timers: initial discovery must work even if
  // WebKit delays timers in a tab returning from idle.
  await drain();
  assert.equal(codes.length, 1, 'first discovery should not wait on a timer');
  return { audit: context.audit, otp, fields, document, calls, fills, codes, buttons, classify, autoProfile, redeemProfile, timers, listeners,
    settings, reads, writes, AF, location: context.location, send: m => messageListener(m, { id: 'test-extension' }) };
}

test('model suggestions stay local to the field and require profile review even on approved sites', async () => {
  const f = await fixture({ model: true });
  assert.deepEqual(f.reads, [], 'profile is off');
  f.location.origin = 'https://github.com';
  f.AF.PROFILE_LABELS = ['email', 'firstName'];
  f.AF.onScreen = () => true;
  f.document.hasFocus = () => true;
  f.document.querySelectorAll = () => [{}];
  f.document.querySelector = () => null;
  f.fields.shift();
  const known = { tagName: 'INPUT', isConnected: true, ownerDocument: f.document, d: { type: 'text', label: 'First name' } };
  f.fields.push(known);
  f.AF.classifyDescriptor = d => ({ label: d === known.d ? 'firstName' : 'unknown' });
  f.settings.profileMode = 'auto';
  f.settings.profileOrigins = [f.location.origin];
  f.settings.autoSensitive = true;
  await f.send({ type: 'settingsChanged' });
  f.classify.resolve({ ok: true, labels: { 0: 'email' } });
  await drain();
  await f.audit.scan();
  await drain();
  await f.audit.scan();
  assert.equal((await f.send({ type: 'status' })).fields, 2);
  assert.ok(f.buttons.some(button => button.textContent === 'Review my info'));
  assert.ok(!f.fields[0].value);
  assert.ok(!known.value, 'a model label cannot decide that a form qualifies for automatic filling');
  assert.deepEqual(f.reads, []);
  assert.deepEqual(f.writes, []);
  f.settings.useLocalModel = false;
  f.settings.disabledHosts = ['github.com'];
  await f.send({ type: 'settingsChanged' });
  await drain();
  assert.equal((await f.send({ type: 'status' })).fields, 0);
  assert.deepEqual(f.reads, []);
});

test('a deferred model reply and OTP cannot survive revocation', async () => {
  const f = await fixture({ model: true });
  f.AF.PROFILE_LABELS = ['email'];
  f.settings.useLocalModel = false;
  f.settings.autoOtp = false;
  await f.send({ type: 'settingsChanged' });
  f.codes[0].resolve(result());
  f.classify.resolve({ ok: true, labels: { 0: 'email' } });
  await drain();
  await f.audit.scan();
  assert.equal((await f.send({ type: 'status' })).fields, 0);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.fills, []);
});

async function profileForm(mode) {
  const f = await fixture();
  f.AF.PROFILE_LABELS = ['firstName', 'lastName'];
  f.AF.classifyDescriptor = d => ({ label: d.kind });
  f.fields.splice(0, f.fields.length, ...['firstName', 'lastName'].map(kind => ({
    ownerDocument: f.document, tagName: 'INPUT', isConnected: true, value: '', d: { kind, type: 'text', placeholder: '' },
  })));
  f.settings.profileMode = mode;
  f.settings.profileOrigins = [f.location.origin];
  await f.send({ type: 'settingsChanged' });
  await drain();
  return f;
}

test('profile review requests descriptors and commits only to the original document', async () => {
  for (const moved of [false, true]) {
    const f = await profileForm('chip');
    assert.deepEqual(f.reads, []);
    assert.equal(f.calls.some(c => c.type === 'autoProfile' || c.type === 'requestProfile'), false);
    await f.send({ type: 'fillNow' });
    const request = f.calls.find(c => c.type === 'requestProfile');
    assert.deepEqual(Array.from(request.fields, ({ label }) => label), ['firstName', 'lastName']);
    assert.ok(request.fields.every(field => !Object.hasOwn(field, 'value')));
    const commit = f.send({ type: 'commitReview', reviewId: 'profile-ticket', snapshotId: request.snapshotId,
      documentId: request.documentId, origin: f.location.origin, kind: 'profile' });
    await drain();
    assert.ok(f.calls.some(c => c.type === 'redeemProfile'));
    if (moved) f.fields[0].ownerDocument = {};
    f.redeemProfile.resolve({ ok: true, values: [{ index: 0, value: 'Ada' }] });
    assert.equal((await commit).ok, !moved);
    assert.equal(f.fields[0].value, moved ? '' : 'Ada');
  }
});

test('approved autofill does not write into a target edited while the browser policy check is pending', async () => {
  for (const edited of [false, true]) {
    const f = await profileForm('auto');
    const request = f.calls.find(c => c.type === 'autoProfile');
    assert.deepEqual(Array.from(request.fields, ({ label }) => label), ['firstName', 'lastName']);
    assert.deepEqual(f.reads, []);
    if (edited) f.fields[0].value = 'typed by user';
    f.autoProfile.resolve({ ok: true, values: [{ index: 0, value: 'Ada' }] });
    await drain();
    assert.equal(f.fields[0].value, edited ? 'typed by user' : 'Ada');
  }
});

test('known OTP starts while model is pending and repeated scans share classification', async () => {
  const f = await fixture({ model: true });
  assert.equal(f.codes.length, 1);
  await f.audit.scan(); await f.audit.scan();
  assert.equal(f.calls.filter(c => c.type === 'classify').length, 1);
  f.classify.resolve({ ok: true, labels: { 0: 'unknown' } });
  f.codes[0].resolve(result()); await drain();
  assert.equal(f.fills.length, 1);
});

test('idle discovery stays local and a new target still starts a lookup immediately', async () => {
  const f = await fixture({ model: true });
  f.classify.resolve({ ok: true, labels: {}, disabled: true });
  f.codes[0].resolve(result()); await drain();
  f.calls.length = 0;
  for (let i = 0; i < 10; i++) await f.audit.scan();
  assert.deepEqual(f.calls, []);
  f.fields[0] = { ...f.otp, value: '' };
  await f.audit.scan(); await drain();
  assert.equal(f.codes.length, 2);
  assert.equal(f.calls.filter(c => c.event === 'scan' && c.outcome === 'found').length, 1);
});

test('Get code now checks the helper immediately during an automatic wait and opens review', async () => {
  const f = await fixture();
  const automatic = f.codes[0];
  assert.equal(automatic.message.wait, 20);
  await f.send({ type: 'getCodeNow' });
  await drain();
  assert.equal(f.codes.length, 2, 'manual request actually reaches the helper');
  const manual = f.codes[1];
  assert.equal(manual.message.wait, 0);
  assert.ok(f.calls.some(m => m.type === 'cancelCode' && m.requestId === automatic.message.requestId));
  automatic.resolve(result());
  await drain();
  assert.equal(f.fills.length, 0);
  manual.resolve({ ok: true, found: true, source: 'mail', reviewId: 'synthetic-mail' });
  await drain();
  assert.ok(f.calls.some(m => m.type === 'openReview' && m.reviewId === 'synthetic-mail'));
  assert.equal(f.fills.length, 0, 'website must wait for approval');
});

test('manual codes require a broker ticket; page buttons never insert a secret', async () => {
  for (const permission of [undefined, false, 'true']) {
    const f = await fixture();
    f.codes[0].resolve(result({ autoFill: permission })); await drain();
    assert.equal(f.fills.length, 0);
    assert.equal(f.buttons.some(b => b.textContent === 'Fill code'), false);
  }
  const f = await fixture();
  const button = f.buttons.find(b => b.textContent === 'Review code');
  button.onclick({ isTrusted: false }); await drain();
  assert.equal(f.codes.length, 1);
  button.onclick({ isTrusted: true }); await drain();
  assert.equal(f.codes[1].message.manual, true);
  f.codes[1].resolve({ ok: true, reviewId: 'ticket' }); await drain();
  assert.equal(f.fills.length, 0);
  assert.ok(f.calls.some(c => c.type === 'openReview'));
  const request = f.codes[1].message;
  const r = await f.send({ type: 'commitReview', reviewId: 'ticket', snapshotId: request.snapshotId, documentId: request.documentId, origin: 'https://github.com', kind: 'code', code: '482913' });
  assert.equal(r.ok, true);
  assert.equal(f.fills.length, 1);
  assert.equal((await f.send({ type: 'commitReview', reviewId: 'ticket', snapshotId: request.snapshotId, documentId: request.documentId, origin: 'https://github.com', kind: 'code', code: '482913' })).ok, false);
});

test('hidden, detached, replaced and user-edited targets reject pending responses', async () => {
  for (const change of ['hidden', 'detached', 'replaced', 'typed']) {
    const f = await fixture();
    if (change === 'hidden') f.document.hidden = true;
    if (change === 'detached') f.otp.isConnected = false;
    if (change === 'typed') f.otp.value = 'user typed';
    if (change === 'replaced') { f.fields.splice(0); await f.audit.scan(); }
    f.codes[0].resolve(result()); await drain();
    assert.equal(f.fills.length, 0, change);
    assert.equal(f.calls.filter(c => c.type === 'stat').length, 0, change);
  }
});

test('trusted approval rejects changed values, descriptors, disabled sites, detached and replaced split boxes', async () => {
  for (const change of ['typed', 'descriptor', 'disabled', 'detached', 'split']) {
    const f = await fixture({ split: change === 'split' });
    await f.send({ type: 'getCodeNow' }); await drain();
    f.codes[1].resolve({ ok: true, reviewId: 'ticket' }); await drain();
    const request = f.codes[1].message;
    if (change === 'typed') f.otp.value = '998877';
    if (change === 'descriptor') f.otp.d.label = 'Unrelated field';
    if (change === 'disabled') f.otp.disabled = true;
    if (change === 'detached') f.otp.isConnected = false;
    if (change === 'split') { f.fields[1].isConnected = false; f.fields[1] = { ...f.fields[1], isConnected: true }; await f.audit.scan(); }
    const r = await f.send({ type: 'commitReview', reviewId: 'ticket', snapshotId: request.snapshotId, documentId: request.documentId, origin: 'https://github.com', kind: 'code', code: '482913' });
    assert.equal(r.ok, false, change); assert.equal(f.fills.length, 0, change);
  }
});

test('retry excludes consumed code and can fill its replacement', async () => {
  const f = await fixture();
  f.codes[0].resolve(result()); await drain();
  f.otp.value = '';
  const retry = f.audit.pollCode(); await drain();
  assert.deepEqual(Array.from(f.codes[1].message.exclude), ['482913']);
  f.codes[1].resolve(result({ code: '775533' })); await retry;
  assert.equal(f.otp.value, '775533');
  assert.equal(f.calls.filter(c => c.type === 'stat').length, 2);
});

test('failed or truncated insertion never increments the successful code counter', async () => {
  for (const reason of ['length', 'rejected']) {
    const f = await fixture({ reject: reason === 'rejected' });
    if (reason === 'length') f.otp.maxLength = 4;
    if (reason === 'length') { await f.audit.scan(); }
    f.codes[0].resolve(result()); await drain();
    assert.equal(f.calls.filter(c => c.type === 'stat').length, 0);
    assert.ok(f.calls.some(c => c.type === 'telemetry' && c.event === 'fill' && ['failed', 'cancelled'].includes(c.outcome)));
  }
});
