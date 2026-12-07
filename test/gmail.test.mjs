import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { privateDatabase } from './fixtures/private-db.mjs';

const backgroundSource = fs.readFileSync(new URL('../extension/background.js', import.meta.url), 'utf8');
const sharedSource = fs.readFileSync(new URL('../extension/shared.js', import.meta.url), 'utf8');
const MAIN = 'main@gmail.com';
function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}
const response = (data) => ({ status: 200, ok: true, json: async () => data });
async function drain() { for (let i = 0; i < 60; i++) await Promise.resolve(); }
const extensionSender = (page = 'options.html', withTab = false) => ({ frameId: 0, url: `safari-web-extension://quick-fill/${page}`, ...(withTab ? { tab: { id: 3, url: `safari-web-extension://quick-fill/${page}` } } : {}) });
const siteSender = (host = 'accounts.acme.com') => ({ frameId: 0, url: `https://${host}/challenge`, tab: { id: 1, url: `https://${host}/challenge` } });

function background({ settings = {}, health = {}, tabs: initialTabs = [], storage = {}, pendingCodes = false, storageGate, healthGate, helperResponses = {}, native, indexedDB = privateDatabase() } = {}) {
  let listener;
  const storageListeners = [];
  let now = new Date(2026, 9, 14, 13, 5).getTime();
  let nextId = 10;
  const intervals = new Map();
  const calls = { native: [], fetch: [], query: [], get: [], storageGet: [], storageSet: [], create: [], send: [], reload: [], update: [] };
  const codes = [];
  const tabs = initialTabs.map((t) => ({ ...t }));
  const currentSettings = { token: 'test-only-token', ...settings };
  const saved = { settings: currentSettings, helperConnection: {channelVersion:1, token:'x'.repeat(43), helperUrl:'http://127.0.0.1:47632'}, ...storage };
  const healthData = { sources: { browser: true }, gmail: { account: MAIN, autoCheck: true, mode: 'browser' }, ...health };
  const api = {
    storage: { onChanged: { addListener: fn => storageListeners.push(fn) }, local: {
      get: async (key) => { calls.storageGet.push(key); if (key === 'gmailCodeTab' && storageGate) await storageGate.promise; return structuredClone(saved); },
      set: async (values) => { calls.storageSet.push(values); Object.assign(saved, values); },
      remove: async (keys) => { for (const key of keys) delete saved[key]; },
    } },
    runtime: { sendNativeMessage: async (bundle, msg) => {
      calls.native.push(msg);
      if (msg.action === 'gmailStatus') return {ok:true,api:healthData.gmail.api || {}};
      if (['gmailClient','gmailConnect','gmailDisconnect'].includes(msg.action)) return helperResponses[msg.action] || {ok:true};
      if (msg.action === 'lookupCode') {
        if (pendingCodes) { const d = deferred(); codes.push(d); return d.promise; }
        return {ok:true, ...(helperResponses['/code'] || {found:false,manualOnly:true})};
      }
      return native?.(bundle,msg);
    }, getURL: (path) => `safari-web-extension://quick-fill/${path}`, onMessage: { addListener: (fn) => { listener = fn; } } },
    tabs: {
      query: async (filter) => { calls.query.push(filter); return tabs.filter((t) => t.url?.startsWith('https://mail.google.com/')); },
      get: async (id) => { calls.get.push(id); const tab = tabs.find((t) => t.id === id); if (!tab) throw new Error('No such tab'); return tab; },
      create: async (options) => { calls.create.push(options); const tab = { ...options, id: nextId++, title: `Gmail - ${MAIN}` }; tabs.push(tab); return tab; },
      sendMessage: async (id, message) => { calls.send.push({ id, message }); return message.type === 'checkUnlockTarget' ? { ready: true } : { ok: true }; },
      reload: async (id) => { calls.reload.push(id); },
      update: async (id, options) => { calls.update.push({ id, options }); },
    },
  };
  const context = vm.createContext({
    browser: api, URL, URLSearchParams, AbortController, crypto, TextEncoder, clearTimeout, indexedDB,
    Date: class extends Date { static now() { return now; } },
    AbortSignal: { timeout: () => undefined },
    QuickFillChannel: { request: async (config, path, init) => {
      const url = config.helperUrl + path;
      const pathname = new URL(url).pathname;
      calls.fetch.push({ url, init, pathname });
      if (Object.hasOwn(helperResponses, pathname)) return response(helperResponses[pathname]);
      if (pathname === '/settings/health') {
        if (healthGate) await healthGate.promise;
        return response(healthData);
      }
      if (pathname === '/ingest') return response({ accepted: 1 });
      if (pathname === '/gmail/status') return response(healthData.gmail);
      if (pathname === '/code' && pendingCodes) { const pending = deferred(); codes.push(pending); return pending.promise; }
      return response(pathname === '/code' ? { found: false } : { ok: true });
    } },
    setInterval: (fn, ms) => { const id = nextId++; intervals.set(id, { fn, ms }); return id; },
    clearInterval: (id) => intervals.delete(id),
    setTimeout: (fn, delay) => { if (delay <= 500) { now += delay; return setTimeout(fn, 0); } return setTimeout(fn, delay).unref(); },
  });
  vm.runInContext(sharedSource, context, { filename: 'shared.js' });
  vm.runInContext(backgroundSource, context, { filename: 'background.js' });
  return {
    calls, codes, tabs, intervals, saved,
    change(key, newValue) {
      const oldValue = saved[key];
      saved[key] = newValue;
      for (const fn of storageListeners) fn({ [key]: { oldValue, newValue } }, 'local');
    },
    send: (message, sender = {}) => listener(message, sender),
    async tick() { now += 3100; for (const { fn } of [...intervals.values()]) fn(); await drain(); },
    settleCode(index, result = { found: false }) { codes[index].resolve({ok:true,...result}); },
    setAccount(account) { healthData.gmail.account = account; },
  };
}

test('only the popup can request a locked copy ticket for a fresh active-site match', async () => {
  const url = 'https://app.school.test/challenge';
  const tab = { id: 7, active: true, url };
  const request = { type: 'findCodeForPopup', tabId: tab.id, url };
  const now = new Date(2026, 9, 14, 13, 5).getTime();
  const candidate = { found: true, brandMatch: true, handle: crypto.randomUUID(), length:6, source: 'mail', from: 'School <portal@school.test>', receivedAt: now - 1500 };
  const fixture = (overrides = {}, config = {}) => background({ tabs: [tab], settings: { gmailAutoCheck: false }, helperResponses: { '/code': { ...candidate, ...overrides } }, ...config });
  const bg = fixture();
  for (const sender of [siteSender(), extensionSender('review.html'), { ...extensionSender('popup.html'), frameId: 1 }]) {
    assert.equal((await bg.send(request, sender)).reason, 'extension-only');
  }
  const popup = extensionSender('popup.html');
  assert.equal((await bg.send({ ...request, url: 'https://elsewhere.test' }, popup)).reason, 'stale-target');
  assert.equal(bg.calls.fetch.length, 0);
  const ok = await bg.send(request, popup);
  assert.equal(ok.found, true);
  assert.equal(ok.code, undefined);
  const reviewId = new URL(bg.calls.create[0].url).hash.slice(1);
  const review = extensionSender('review.html');
  const locked = await bg.send({ type: 'readReview', reviewId }, review);
  assert.equal(locked.kind, 'copy');
  assert.equal(locked.from, undefined);
  assert.equal(locked.code, undefined);
  assert.equal((await bg.send({ type: 'approveReview', reviewId }, review)).reason, 'auth-unavailable');
  assert.equal(bg.calls.send.length, 0);
  for (const overrides of [{ found: false }, { brandMatch: false }, { receivedAt: now - 600000 }, { receivedAt: now + 1 }, { code: 'bad' }]) {
    const result = await fixture(overrides).send(request, popup);
    assert.equal(result.found, false);
    assert.equal(result.code, undefined);
  }
  assert.equal((await fixture({}, { settings: { disabledHosts: ['app.school.test'] } }).send(request, popup)).reason, 'disabled');
  const slow = background({ tabs: [tab], pendingCodes: true, settings: { gmailAutoCheck: false } });
  const pending = slow.send(request, popup);
  await drain();
  slow.tabs[0].url += '/next';
  slow.settleCode(0, candidate);
  assert.equal((await pending).reason, 'stale-target');
});

test('legacy preferences and malformed Mac replies cannot unlock an eligible code', async () => {
  const request = { type: 'getCode', host: 'accounts.acme.com', documentId: 'doc', snapshotId: 'field' };
  for (const reply of [null, {}, { ok: true, automatic: 'true' }, { ok: true, authorized: 'true' }, { ok: true, riskMode: true }]) {
    let calls = 0;
    const bg = background({ settings: { autoOtp: true, riskMode: true, gmailAutoCheck: false }, tabs: [{ ...siteSender().tab, active: true }],
      native: async (_, message) => { if (message.action === 'unlockForFill') calls++; return reply; },
      helperResponses: { '/code': { found: true, handle:crypto.randomUUID(), length:6, source: 'mail', passiveMatch: true, promptFill: true, receivedAt: new Date(2026, 9, 14, 13, 5).getTime() } } });
    const r = await bg.send(request, siteSender());
    assert.equal(calls, 1);
    assert.deepEqual({ ...r }, { ok: true, found: false });
  }
});

test('while authentication is pending a ticket can be canceled, expire or lose its destination', async () => {
  for (const change of ['discard', 'expire', 'navigate', 'disable', 'malformed', 'cancel', 'fail']) {
    const gate = deferred(), sender = siteSender(), reviewer = extensionSender('review.html');
    let prompts = 0;
    const bg = background({ tabs: [sender.tab], settings: { gmailAutoCheck: false },
      helperResponses: { '/code': { found: true, length:6, handle:crypto.randomUUID(), brandMatch: true, source: 'mail', receivedAt: new Date(2026, 9, 14, 13, 5).getTime() } },
      native: async (bundle, message) => {
        assert.equal(bundle, 'com.ethan.quickfill');
        assert.equal(message.action, 'authorizeCode');
        assert.equal(message.host, 'accounts.acme.com');
        assert.equal(message.code, undefined);
        prompts++;
        return gate.promise;
      } });
    const { reviewId } = await bg.send({ type: 'getCode', manual: true, host: 'accounts.acme.com', documentId: 'doc', snapshotId: 'field' }, sender);
    const locked = await bg.send({ type: 'readReview', reviewId }, reviewer);
    assert.equal(locked.from, undefined);
    assert.doesNotMatch(JSON.stringify(locked), /007.?531/);
    assert.equal(prompts, 0);
    const approve = { type: 'approveReview', reviewId };
    const result = bg.send(approve, reviewer);
    await drain();
    assert.equal((await bg.send(approve, reviewer)).ok, false);
    assert.equal(prompts, 1);
    if (change === 'discard') await bg.send({ type: 'discardReview', reviewId }, reviewer);
    if (change === 'expire') for (let i = 0; i < 40; i++) await bg.tick();
    if (change === 'navigate') bg.tabs[0].url += '/changed';
    if (change === 'disable') await bg.send({ type: 'setSiteDisabled', host: 'accounts.acme.com', disabled: true }, extensionSender('popup.html'));
    gate.resolve(change === 'cancel' ? { ok: false, reason: 'auth-cancelled' }
      : change === 'fail' ? { ok: false, reason: 'auth-failed' } : { ok: true, code: '007531', authorized: change === 'malformed' ? 'true' : true });
    const reply = await result;
    assert.equal(reply.ok, false, change);
    assert.equal(reply.code, undefined);
    assert.equal(bg.calls.send.some(({ message }) => message.code), false);
  }
});

test('legacy browser consent can never enable Gmail DOM intake', async () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../extension/manifest.json',import.meta.url)));
  assert.ok(!manifest.content_scripts.some(c=>c.js.includes('gmail.js')));
  const bg = background({settings:{gmailTab:true,gmailAutoCheck:true}});
  const sender = siteSender('mail.google.com');
  assert.equal((await bg.send({type:'gmailConfig'},sender)).enabled,false);
  assert.equal((await bg.send({type:'ingest',items:[{text:'synthetic code 001234'}]},sender)).ok,false);
  assert.equal(bg.calls.fetch.length,0);
});

test('only our popup and options page can check, configure, connect or disconnect Gmail', async () => {
  const bg = background();
  for (const type of ['health', 'checkGmail', 'gmailStatus', 'gmailClient', 'gmailConnect', 'gmailDisconnect']) {
    for (const sender of [
      {}, siteSender(), { url: 'https://example.com/options.html' },
      { url: 'safari-web-extension://other/options.html' },
      { url: 'safari-web-extension://quick-fill/content.js' },
      { ...extensionSender(), frameId: 1 },
      { url: 'https://example.com/', tab: { url: 'safari-web-extension://quick-fill/options.html' } },
    ]) {
      assert.equal((await bg.send({ type, client: { installed: {} } }, sender)).reason, 'extension-only', `${type} rejects a non-control sender`);
    }
  }
  assert.equal(bg.calls.fetch.length, 0, 'unauthorized callers never reach helper controls');
  assert.equal(bg.calls.create.length, 0);
});

test('manual Gmail check uses the native mailbox and opens no tab', async () => {
  let checked = 0;
  const bg = background({health:{gmail:{mode:'direct',api:{connected:true}}},native:async(_,msg) => {assert.equal(msg.action,'checkGmail'); checked++; return {ok:true,state:'ready'};}});
  assert.equal((await bg.send({type:'checkGmail'},extensionSender())).api.connected,true);
  assert.equal(checked,1);
  assert.equal(bg.calls.create.length,0);
});
test('Gmail authorization opens only an official Google URL after an extension control request', async () => {
  const authorizationUrl = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=synthetic&state=test';
  const bg = background({ helperResponses: { 'gmailConnect': { ok: true, authorizationUrl, expiresAt: 999 } } });
  const result = await bg.send({ type: 'gmailConnect' }, extensionSender('options.html', true));
  assert.equal(result.ok, true);
  assert.equal(result.pending, true, 'opening Google is not represented as a completed connection');
  assert.equal(result.expiresAt, 999);
  assert.equal(bg.calls.create.length, 1);
  assert.equal(bg.calls.create[0].url, authorizationUrl);
  assert.equal(bg.calls.create[0].active, true);
  assert.ok(bg.calls.native.some(c => c.action === 'gmailConnect'));
  assert.equal(bg.calls.fetch.length,0);
  for (const url of [
    'https://accounts.google.com.evil.example/o/oauth2/v2/auth',
    'http://accounts.google.com/o/oauth2/v2/auth',
    'https://accounts.google.com:444/o/oauth2/v2/auth',
    'https://person@accounts.google.com/o/oauth2/v2/auth',
    'javascript:alert(1)', '/relative-sign-in',
  ]) {
    const bad = background({ helperResponses: { 'gmailConnect': { ok: true, authorizationUrl: url } } });
    assert.equal((await bad.send({ type: 'gmailConnect' }, extensionSender())).reason, 'invalid-authorization-url');
    assert.equal(bad.calls.create.length, 0, url);
  }
});

test('the setup file goes only to the native mailbox and connection controls never save credentials in browser storage', async () => {
  const bg = background();
  const client = { installed: { client_id: 'synthetic-client', client_secret: 'synthetic-secret' } };
  assert.equal((await bg.send({ type: 'gmailClient', client }, extensionSender())).ok, true);
  const saved = bg.calls.native.find(c => c.action === 'gmailClient');
  assert.deepEqual(saved.client, client);
  assert.equal(bg.calls.fetch.length,0);
  assert.equal(bg.calls.storageSet.length, 0);
  assert.equal(JSON.stringify(bg.saved).includes('synthetic-secret'), false);
  assert.equal((await bg.send({ type: 'gmailDisconnect' }, extensionSender())).ok, true);
  assert.equal(bg.calls.native.filter((c) => c.action === 'gmailDisconnect').length, 1);
  for (const value of [null, [], 'client', { value: 'x'.repeat(65_537) }]) {
    assert.equal((await bg.send({ type: 'gmailClient', client: value }, extensionSender())).reason, 'invalid-client');
  }
  assert.equal(bg.calls.native.filter((c) => c.action === 'gmailClient').length, 1, 'invalid setup files never leave the extension');
});

test('direct Gmail refuses browser preview intake even from the actual Gmail page', async () => {
  const bg = background({ health: { gmail: { account: MAIN, mode: 'direct', api: { configured: true, connected: true } } } });
  const result = await bg.send({ type: 'ingest', items: [{ account: MAIN, text: 'synthetic code 551177' }] }, { frameId: 0, url: 'https://mail.google.com/mail/u/0/' });
  assert.equal(result.reason, 'off');
  assert.equal(bg.calls.fetch.filter((c) => c.pathname === '/ingest').length, 0);
});

async function controlPage(script, initialGmail) {
  const elements = new Map();
  const calls = [];
  const storageWrites = [];
  const gmail = structuredClone(initialGmail);
  const settings = { profileOrigins: [], token: 'synthetic-helper-token', disabledHosts: [], gmailTab: true, gmailAutoCheck: true };
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, { textContent: '', value: '', hidden: false, disabled: false, style: {}, click() {} });
    return elements.get(id);
  };
  const context = vm.createContext({
    URL, Date, SyntaxError, Error,
    document: { getElementById: element, querySelectorAll: () => [] },
    window: { close() {}, addEventListener() {} },
    setInterval: () => 1, clearInterval() {},
    browser: {
      runtime: {
        sendMessage: async (message) => {
          calls.push(message);
          if (message.type === 'getSettings') return settings;
          if (message.type === 'getProfile') return { ok: true, profile: {} };
          if (message.type === 'gmailConfig' || message.type === 'gmailStatus' || message.type === 'checkGmail') return gmail;
          if (message.type === 'health') return { ok: true, data: { gmail, sources: { browser: true } } };
          if (message.type === 'gmailClient') { gmail.api.configured = true; return { ok: true }; }
          if (message.type === 'gmailConnect') return { ok: true, pending: true };
          if (message.type === 'gmailDisconnect') { gmail.api.connected = false; gmail.api.state = 'disconnected'; return { ok: true }; }
        },
        openOptionsPage() { calls.push({ type: 'openOptionsPage' }); },
      },
      storage: { local: { get: async () => ({ profile: {}, settings }), set: async (values) => storageWrites.push(values) } },
      tabs: { query: async () => [{ id: 1, url: 'https://accounts.acme.com/challenge' }] },
    },
  });
  vm.runInContext(fs.readFileSync(new URL(`../extension/${script}`, import.meta.url), 'utf8'), context, { filename: script });
  await drain();
  return { element, gmail, calls, storageWrites };
}

test('settings and popup distinguish configured credentials from a completed Gmail connection', async () => {
  for (const [state, connected] of [['unconfigured', false], ['disconnected', false], ['connecting', false], ['connected', true]]) {
    const gmail = { account: MAIN, mode: 'direct', autoCheck: true, api: { configured: state !== 'unconfigured', connected, state, ...(connected ? { account: MAIN } : {}) } };
    for (const script of ['options.js', 'popup.js']) {
      const page = await controlPage(script, gmail);
      const label = page.element('gmailStatus').textContent;
      const check = page.element(script === 'options.js' ? 'gmailCheck' : 'checkGmail');
      assert.equal(check.disabled, !connected, `${script}: checking requires actual authorization`);
      if (connected) assert.match(label, /connected/);
      else assert.doesNotMatch(label, /connected, no Gmail tab needed|Checks automatically when a code box appears/);
      if (state === 'connecting') assert.match(label, /Finish authorizing Gmail/);
      if (script === 'options.js') assert.equal(page.element('gmailDirect').hidden, false);
    }
  }
});

test('settings import sends the selected client once, clears the file selection, and does not save it in browser storage', async () => {
  const page = await controlPage('options.js', { account: MAIN, mode: 'direct', api: { configured: false, connected: false, state: 'unconfigured' } });
  const client = { installed: { client_id: 'synthetic-client', client_secret: 'synthetic-secret' } };
  const file = page.element('gmailClientFile');
  file.value = 'selected-file.json';
  file.files = [{ size: 120, text: async () => JSON.stringify(client) }];
  await file.onchange();
  const imports = page.calls.filter((c) => c.type === 'gmailClient');
  assert.equal(imports.length, 1);
  assert.equal(imports[0].client.installed.client_secret, 'synthetic-secret');
  assert.equal(file.value, '');
  assert.equal(page.storageWrites.length, 0);
  assert.equal(page.element('gmailConnect').disabled, false);
  assert.equal(page.element('gmailCheck').disabled, true, 'importing a setup file never claims Gmail authorization');
});

test('disconnecting Gmail removes connected status and disables manual checks in settings', async () => {
  const page = await controlPage('options.js', { account: MAIN, mode: 'direct', api: { configured: true, connected: true, account: MAIN, state: 'connected' } });
  await page.element('gmailDisconnect').onclick();
  assert.equal(page.calls.filter((c) => c.type === 'gmailDisconnect').length, 1);
  assert.equal(page.element('gmailDisconnect').hidden, true);
  assert.equal(page.element('gmailCheck').disabled, true);
  assert.match(page.element('gmailStatus').textContent, /has not been authorized/);
});

test('Gmail disconnect stays available through temporary errors and explains failed Google revocation', async () => {
  const api = { configured: true, connected: false, credentialPresent: true, error: 'network-error' };
  const page = await controlPage('options.js', { mode: 'direct', account: MAIN, api });
  assert.equal(page.element('gmailDisconnect').hidden, false);
  const disconnected = await controlPage('options.js', {
    mode: 'direct', account: MAIN, api: { ...api, credentialPresent: false, error: 'revocation-failed' },
  });
  assert.equal(disconnected.element('gmailDisconnect').hidden, true);
  assert.match(disconnected.element('gmailStatus').textContent, /Google access may still be active/);
});

test('web pages cannot enroll a helper or authorize HTTP disclosure', async () => {
  const bg = background({ settings: {useLocalModel:true} });
  const sender = {frameId:0, url:'http://127.0.0.1:47632/setup', tab:{id:1}};
  assert.equal((await bg.send({type:'pairHelper',token:'x'.repeat(43),port:47632,channelVersion:1},sender)).ok,false);
  assert.equal((await bg.send({type:'getCode',host:'127.0.0.1'},sender)).reason,'invalid-site');
  assert.equal((await bg.send({type:'requestProfile',documentId:'d',snapshotId:'s',fields:[{label:'name',value:'A'}]},sender)).ok,false);
  assert.equal((await bg.send({type:'getSettings'},extensionSender())).useLocalModel,false);
  for (const text of ['https://*.example.com','https://site.test/path','http://site.test','https://site.test@other.test']) {
    assert.equal((await bg.send({type:'validateOrigins',text},extensionSender())).ok,false);
  }
  const valid = await bg.send({type:'validateOrigins',text:'https://site.test'},extensionSender());
  assert.equal(valid.origins[0],'https://site.test');
  assert.equal(bg.calls.fetch.length,0);
});

test('legacy bearer credentials never become encryption keys', async () => {
  const bg = background({settings:{token:'x'.repeat(43)},storage:{helperConnection:null}});
  assert.equal((await bg.send({type:'health'},extensionSender())).reason, 'no-token');
  assert.equal(bg.calls.fetch.length,0);
});

test('saved profile and settings migrate once and survive a background restart without retaining the legacy keys', async () => {
  const indexedDB = privateDatabase(), options = extensionSender(), sender = siteSender();
  const profile = { email: 'ada@example.test', phone: '5550109' };
  const settings = { profileMode: 'auto', profileOrigins: [new URL(sender.url).origin], autoSensitive: true, modelConsent: true, autoOtp: false };
  const legacy = background({ indexedDB, settings, storage: { profile } });
  const fields = [{ index: 0, label: 'email' }, { index: 1, label: 'phone' }];
  assert.deepEqual((await legacy.send({ type: 'getProfile' }, options)).profile, profile);
  assert.deepEqual(Object.keys(legacy.saved), []);
  assert.equal((await legacy.send({ type: 'getProfile' }, sender)).reason, 'extension-only');
  const expected = [{ index: 0, value: 'ada@example.test' }];
  const fill = { type: 'autoProfile', fields };
  assert.equal((await legacy.send(fill, sender)).ok, false, 'a prior grant must be confirmed again');
  const safe = await legacy.send({ type: 'getSettings' }, options);
  assert.equal(safe.profileMode, 'chip');
  assert.equal(safe.autoSensitive, false);
  assert.equal(safe.autoOtp, false);
  assert.equal(safe.useLocalModel, false);
  const fresh = { type: 'saveProfile', profile, preferences: { profileMode: 'auto' }, origins: new URL(sender.url).origin };
  assert.equal((await legacy.send(fresh, options)).ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify((await legacy.send(fill, sender)).values)), expected);
  for (const other of [siteSender('acme.com'), { ...sender, frameId: 1 }, { ...sender, url: sender.url.replace('acme.com', 'acme.com:8443') }]) {
    const denied = await legacy.send(fill, other);
    assert.equal(denied.ok, false);
    assert.equal(denied.values, undefined);
  }
  const restarted = background({ indexedDB, settings: { profileMode: 'off' }, storage: { profile: { email: 'replace@example.test' } } });
  assert.deepEqual((await restarted.send({ type: 'getProfile' }, options)).profile, profile);
  assert.deepEqual(JSON.parse(JSON.stringify((await restarted.send(fill, sender)).values)), expected);
  assert.deepEqual(Object.keys(restarted.saved), []);
});

test('the optional model receives bounded field metadata from eligible top-level senders only', async () => {
  const bg = background({ settings: { disabledHosts: ['blocked.test'] },
    helperResponses: { '/classify-pinned': { labels: { 0: 'firstName' } } } });
  const consent = { type: 'saveProfile', profile: {}, preferences: { profileMode: 'chip', modelConsent: true }, origins: '' };
  assert.equal((await bg.send(consent, extensionSender())).ok, true);
  const fields = [{ id: '0', name: 'x'.repeat(161), maxlength: 50_000, value: 'not-a-descriptor' }];
  const request = { type: 'classify', fields };
  for (const sender of [siteSender('blocked.test'), siteSender('mail.google.com'), { ...siteSender(), frameId: 1 }, extensionSender()]) {
    assert.equal((await bg.send(request, sender)).disabled, true);
  }
  assert.equal((await bg.send({ ...request, fields: [...fields, ...fields] }, siteSender())).reason, 'invalid-fields');
  assert.equal(bg.calls.fetch.length, 0);
  assert.equal((await bg.send(request, siteSender())).labels[0], 'firstName');
  const [call] = bg.calls.fetch;
  assert.match(call.url, /\/classify-pinned\?model=1$/);
  assert.deepEqual(JSON.parse(call.init.body), { fields: [{ id: '0', name: 'x'.repeat(160), maxlength: 1024 }] });
});
