// A real Chromium extension with isolated content scripts and unchanged closed
// shadow roots. The temporary copy simulates replies from the macOS host.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { localChannel } from '../helper/lib/channel.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-extension-'));
const extension = path.join(dir, 'extension');
fs.cpSync(new URL('../extension', import.meta.url), extension, { recursive: true });
if (process.env.DEBUG_QUICKFILL) {
 fs.writeFileSync(path.join(extension, 'content.js'), `const originalSend = chrome.runtime.sendMessage.bind(chrome.runtime); chrome.runtime.sendMessage = (...args) => originalSend(...args).then(r => { console.log('RPC', args[0].type, JSON.stringify(r)); return r; });\n` + fs.readFileSync(path.join(extension, 'content.js'), 'utf8'));
 fs.appendFileSync(path.join(extension, 'background.js'), `\nchrome.runtime.onMessage.addListener((m,s) => {console.log('sender',m.type,s.url,s.frameId,s.tab?.id);});`);
}
fs.appendFileSync(path.join(extension, 'background.js'), `
 globalThis.mac = { cancel: false, prompts: 0 };
 chrome.runtime.sendNativeMessage = async (bundle, msg) => {
   if (bundle !== 'com.ethan.quickfill' || msg.code) throw new Error('Unexpected native request');
   if (msg.action === 'appleMailSetup') return {ok:true, enabled:mac.appleMail === true, embedded:false};
   if (msg.action === 'selectAppleMail') { mac.appleMail = msg.enabled; return {ok:true,enabled:mac.appleMail}; }
   if (msg.action === 'lookupAppleMailCode') {
     if (!mac.appleMail) return {ok:false,reason:'source-disabled'};
     if (msg.passive) return {ok:true,found:false,manualOnly:true};
     mac.mailTicket = crypto.randomUUID();
     return {ok:true,found:true,handle:mac.mailTicket,length:6,source:'mail',receivedAt:Date.now(),brandMatch:true};
   }
   if (mac.mailTicket && msg.handle === mac.mailTicket && msg.action === 'authorizeCode') {
     mac.mailTicket = null;
     return {ok:true, authorized:true, code:'046281'};
   }
   if (msg.action === 'gmailStatus') return {ok:true,api:{state:'disconnected'}};
   if (msg.action === 'getCodePolicy') return {ok:true,riskMode:false,available:true};
   if (['invalidateCodes','cancelFill'].includes(msg.action)) return {ok:true};
   if (msg.action !== 'lookupCode') {
     mac.prompts++;
     if (msg.action === 'unlockForFill') {
       mac.lastUnlock = Date.now();
       if (mac.hold) await new Promise(resolve => { mac.release = resolve; });
     }
     if (mac.cancel) return {ok:false,reason:'auth-cancelled'};
     if (msg.action === 'testCodeUnlock') return {ok:true,tested:true};
   }
   const {helperConnection} = await getPrivateState();
   const r = await QuickFillChannel.request(helperConnection,'/fixture-native',{method:'POST',body:JSON.stringify(msg)});
   return r.json();
 };

`);
// Test-only bridge forces real content-script sender metadata through the broker.
// This bridge is absent from the shipped source and grants no test-only broker API.
fs.appendFileSync(path.join(extension, 'content.js'), `
 document.addEventListener('qf-audit-request', async event => {
   const result = await chrome.runtime.sendMessage(JSON.parse(event.detail));
   document.documentElement.setAttribute('data-qf-audit', JSON.stringify(result));
 });
`);
const manifest = JSON.parse(fs.readFileSync(path.join(extension, 'manifest.json')));
fs.writeFileSync(path.join(extension,'worker.js'), "importScripts('channel.js','shared.js','background.js');");
manifest.host_permissions.push('https://test.invalid/*');
manifest.background = { service_worker: 'worker.js' };
fs.writeFileSync(path.join(extension, 'manifest.json'), JSON.stringify(manifest));
let noMail = false, promptFill = false, lastLookup = 0, receivedAt;
let automatic = false, candidate = '482913', lookups = 0;
const token = randomBytes(32).toString('base64url');
const handles = new Map();
const receive = localChannel(token, (req, res, send) => {
  if (req.url === '/fixture-native') {
    const m = JSON.parse(req.body);
    if (m.action === 'lookupCode') {
      lookups++; lastLookup = Date.now();
      const handle = crypto.randomUUID();
      handles.set(handle, {host:m.host,code:candidate});
      const prompt = promptFill || automatic === true && candidate.length <= 8;
      return send(200, {ok:true,found:!noMail, handle,length:candidate.length,source:'messages',
        receivedAt: receivedAt ?? lastLookup, brandMatch:true, passiveMatch:prompt, promptFill:prompt});
    }
    const entry = handles.get(m.handle); handles.delete(m.handle);
    if (entry && entry.host === m.host && ['unlockForFill','authorizeCode'].includes(m.action)) {
      return send(200,{ok:true,authorized:true,code:entry.code});
    }
    return send(200,{ok:false,reason:'expired'});
  }
  assert.notEqual(new URL(req.url,'http://localhost').pathname, '/code');
  send(200,{ok:true,mailboxProtocol:3,sources:{},gmail:{mode:'direct'}});
});
const helper = http.createServer((req, res) => {
  // The production listener accepts Safari, this test hosts its worker in Chromium.
  if (req.headers.origin?.startsWith('chrome-extension://')) delete req.headers.origin;
  receive(req, res).catch(() => res.destroy());
});
await new Promise(resolve => helper.listen(0, '127.0.0.1', resolve));
const checks = [];
let context;
try {
  context = await chromium.launchPersistentContext(path.join(dir, 'profile'), { channel: 'chromium', headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
  context.setDefaultTimeout(8000);
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const id = new URL(worker.url()).host;
  const errors = []; worker.on('console', msg => { if (process.env.DEBUG_QUICKFILL) console.log('worker:', msg.text()); if (msg.type() === 'error') errors.push(msg.text()); });
  const helperConnection = {channelVersion:1, token, helperUrl:`http://127.0.0.1:${helper.address().port}`};
  const settings = { useLocalModel: false, gmailTab: false, autoOtp: true, profileMode: 'chip', disabledHosts: [] };
  const savedProfile = { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com', phone: '5550109' };
  const saveFixture = patch => worker.evaluate(async patch => {
    await updatePrivateState(state => ({ ...state, ...patch, profileVersion: crypto.randomUUID() }));
    if (Object.hasOwn(patch, 'settings')) await settingsChanged();
    else if (Object.hasOwn(patch, 'profile')) await notifyTabs('profileChanged');
  }, patch);
  await saveFixture({ helperConnection, settings, profile: savedProfile });
  const otp = '<label>Verification code<input id="otp" autocomplete="one-time-code" maxlength="6"></label>';
  const profile = '<form><label>First name<input id="first" autocomplete="given-name"></label><label>Last name<input autocomplete="family-name"></label><input id="email" type="email"></form>';
  let html = otp;
  await context.route('https://*.invalid/**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body>' + html + '</body></html>' }));
  async function site(form = otp, url = 'https://unrelated.invalid/challenge') {
    html = form;
    const page = await context.newPage(); page.on('console', m => console.log('page:', m.type(), m.text())); page.on('pageerror', e => console.log('pageerror:', e.message)); await page.goto(url); if (process.env.DEBUG_QUICKFILL) { await page.waitForTimeout(500); console.log('tab state', await worker.evaluate(async () => { const tabs = await chrome.tabs.query({}); return await Promise.all(tabs.map(async t => ({id:t.id,url:t.url, status:await chrome.tabs.sendMessage(t.id,{type:'status'}).catch(e=>e.message)}))); })); } return page;
  }
  async function review(page) {
    const host = page.locator('html > div');
    await host.waitFor();
    // Page can move and hide the outer host, but cannot inspect the closed root.
    assert.equal(await host.evaluate(el => el.shadowRoot), null);
    await host.evaluate(el => { el.style.cssText = 'position:fixed;left:0;top:0;opacity:0;z-index:2147483647'; });
    const rect = await host.boundingBox();
    const opened = context.waitForEvent('page');
    await page.mouse.click(rect.x + rect.width - 80, rect.y + rect.height / 2);
    const trusted = await opened; await trusted.waitForLoadState();
    await trusted.locator('#approve').waitFor();
    return trusted;
  }
  async function approve(trusted) {
    await trusted.locator('#approve').click();
    await trusted.waitForFunction(() => /Filled\.|form changed|Could not fill/.test(document.querySelector('#status').textContent));
    return trusted.locator('#status').textContent();
  }
  async function clean(...pages) { for (const p of pages) await p.close(); }
  {
    const page = await site(otp, 'https://unrelated.invalid/private-path?private-query#private-fragment');
    const trusted = await review(page);
    assert.equal(await page.locator('#otp').inputValue(), '');
    assert.doesNotMatch(await trusted.locator('body').textContent(), /private-(?:path|query|fragment)|482 913/);
    assert.doesNotMatch(await worker.evaluate(async () => JSON.stringify(await chrome.storage.session.get('manualReviews'))), /private-(?:path|query|fragment)|482 913/);
    checks.push('private URL components and sender names stay out of review and session storage');
    assert.match(trusted.url(), new RegExp(`^chrome-extension://${id}/review.html#`));
    assert.match(await trusted.locator('#site').textContent(), /unrelated.invalid/);
    assert.doesNotMatch(await trusted.locator('body').textContent(), /482913/);
    assert.equal(await worker.evaluate(() => mac.prompts), 0);
    assert.equal(await trusted.locator('#approve').textContent(), 'Unlock and fill');
    const ticket = new URL(trusted.url()).hash.slice(1);
    for (const type of ['selectAppleMail','readReview', 'approveReview', 'codePolicy', 'setCodeRiskMode', 'testCodeUnlock']) {
      const result = await page.evaluate(async message => {
        document.documentElement.removeAttribute('data-qf-audit');
        document.dispatchEvent(new CustomEvent('qf-audit-request', { detail: JSON.stringify(message) }));
        return await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('audit bridge did not respond')), 2000);
          const observer = new MutationObserver(() => {
            const value = document.documentElement.getAttribute('data-qf-audit');
            if (value) { observer.disconnect(); clearTimeout(timer); resolve(JSON.parse(value)); }
          }); observer.observe(document.documentElement, { attributes: true });
        });
      }, { type, enabled: true, reviewId: ticket });
      assert.equal(result.reason, 'extension-only'); assert.equal(result.code, undefined);
    }
    checks.push('real content-script sender cannot read or approve a known ticket');
    // Website JS cannot call extension runtime or frame the private review resource.
    assert.equal(await page.evaluate(() => typeof chrome?.runtime?.sendMessage), 'undefined');
    await page.evaluate(url => { const f = document.createElement('iframe'); f.src = url; document.body.append(f); }, trusted.url());
    await page.waitForTimeout(100); assert.equal(await page.locator('#otp').inputValue(), '');
    await worker.evaluate(() => { mac.cancel = true; });
    await trusted.locator('#approve').click();
    await trusted.getByText('Authentication canceled.', { exact: false }).waitFor();
    assert.equal(await page.locator('#otp').inputValue(), '');
    await worker.evaluate(() => { mac.cancel = false; });
    checks.push('reviewed code stays locked after canceled authentication');
    assert.match(await approve(trusted), /Filled\./); await page.waitForFunction(() => document.querySelector('#otp').value === '482913');
    const replay = await trusted.evaluate(reviewId => chrome.runtime.sendMessage({ type: 'approveReview', reviewId }), ticket);
    assert.equal(replay.ok, false);
    checks.push('closed-root bait click opens trusted review; explicit approval works across tab visibility and rejects replay');
    await clean(page, trusted);
  }
  {
    const states = [];
    for (noMail of [true, false]) {
      const page = await site();
      const chip = page.locator('html > div');
      await chip.waitFor();
      const before = lookups;
      await page.evaluate(() => {
        window.changes = 0;
        new MutationObserver(() => window.changes++).observe(document.documentElement, { attributes: true, childList: true, subtree: true });
      });
      for (let i = 0; i < 150 && lookups <= before; i++) await page.waitForTimeout(20);
      assert.ok(lookups > before);
      states.push(await chip.evaluate(el => [el.outerHTML, el.offsetWidth, el.offsetHeight, window.changes]));
      assert.equal(await page.locator('#otp').inputValue(), '');
      await page.close();
    }
    assert.deepEqual(states[0], states[1]);
    assert.equal(states[1][3], 0);
    checks.push('empty inbox and weak match have identical page-visible controls across polls');
  }
  for (const change of ['typed', 'descriptor', 'navigation', 'reload', 'disabled', 'profile-revision']) {
    const isProfile = change === 'profile-revision';
    const page = await site(isProfile ? profile : otp); const trusted = await review(page);
    if (change === 'typed') await page.locator('#otp').evaluate(el => { el.value = '998877'; });
    if (change === 'descriptor') await page.locator('#otp').evaluate(el => { el.autocomplete = 'off'; el.name = 'unrelated'; });
    if (change === 'navigation') await page.goto('https://unrelated.invalid/different');
    if (change === 'reload') await page.reload();
    if (change === 'disabled') await saveFixture({ settings: { ...settings, disabledHosts: ['unrelated.invalid'] } });
    if (change === 'profile-revision') await saveFixture({ profile: { firstName: 'Grace', email: 'grace@example.com' } });
    assert.doesNotMatch(await approve(trusted), /^Filled\./);
    if (!isProfile) assert.notEqual(await page.locator('#otp').inputValue(), '482913');
    else assert.equal(await page.locator('#email').inputValue(), '');
    checks.push(`stale approval rejected: ${change}`);
    await clean(page, trusted);
    await saveFixture({ settings, profile: savedProfile });
  }
  {
    const page = await site(profile); const trusted = await review(page);
    assert.equal(await page.locator('#email').inputValue(), '');
    assert.match(await approve(trusted), /Filled\./); assert.equal(await page.locator('#email').inputValue(), 'ada@example.com');
    assert.equal(await trusted.locator('#fields').textContent(), '');
    assert.equal(await trusted.locator('#site').textContent(), '');
    checks.push('successful profile review clears all personal details');
    checks.push('profile bait click does not disclose; trusted approval fills saved profile'); await clean(page, trusted);
  }
  {
    const appearances = [];
    for (const value of [{}, savedProfile]) {
      await saveFixture({ profile: value });
      const page = await site(profile);
      const chip = page.locator('html > div');
      await chip.waitFor();
      appearances.push(await chip.evaluate(el => [el.outerHTML, el.offsetWidth, el.offsetHeight]));
      assert.equal(await page.locator('#email').inputValue(), '');
      await page.close();
    }
    assert.deepEqual(appearances[0], appearances[1]);
    assert.deepEqual(await worker.evaluate(() => chrome.storage.local.get(['profile', 'helperConnection', 'settings', 'privateState'])), {});
    checks.push('profile widget is identical with or without saved values, and browser storage contains no profile or pairing');
  }
  {
    const form = profile.replace('</form>', '<label>Phone<input id="phone" autocomplete="tel"></label></form>');
    await saveFixture({ settings: { ...settings, profileMode: 'auto', profileOrigins: ['https://test.invalid'] } });
    const reviewOnly = await site(form);
    await reviewOnly.locator('html > div').waitFor();
    assert.equal(await reviewOnly.locator('#email').inputValue(), '');
    await reviewOnly.close();
    const allowed = await site(form, 'https://test.invalid/signup');
    await allowed.waitForFunction(() => document.querySelector('#email').value === 'ada@example.com');
    assert.equal(await allowed.locator('#phone').inputValue(), '');
    await allowed.close();
    await saveFixture({ settings });
    checks.push('automatic profile fill is restricted to the approved origin and eligible fields');
  }
  {
    const page = await site(); const trusted = await review(page);
    await worker.evaluate(() => { globalThis.realDateNow = Date.now; Date.now = () => globalThis.realDateNow() + 121_000; });
    const expired = await trusted.evaluate(reviewId => chrome.runtime.sendMessage({ type: 'approveReview', reviewId }), new URL(trusted.url()).hash.slice(1));
    await worker.evaluate(() => { Date.now = globalThis.realDateNow; delete globalThis.realDateNow; });
    assert.equal(expired.reason, 'expired'); assert.equal(await page.locator('#otp').inputValue(), '');
    checks.push('expired ticket cannot disclose a code'); await clean(page, trusted);
  }
  {
    const page = await site(); const trusted = await review(page); const before = lookups;
    await trusted.locator('#cancel').click(); await page.bringToFront();
    await page.locator('html > div').waitFor();
    for (let i = 0; i < 100 && lookups <= before; i++) await page.waitForTimeout(20);
    assert.ok(lookups > before, 'cancel must release the original content snapshot so lookup can resume');
    assert.equal(await page.locator('#otp').inputValue(), '');
    checks.push('cancelling review releases the form for a new lookup'); await clean(page, trusted);
  }
  for (const mutation of ['remove', 'relabel']) {
    const page = await site(); const trusted = await review(page);
    await page.evaluate(mutation => {
      window.originalInput = document.querySelector('#otp');
      window.originalInput.addEventListener('focus', () => {
        if (mutation === 'remove') window.originalInput.remove();
        else window.originalInput.name = 'changed-during-focus';
      }, { once: true });
    }, mutation);
    assert.doesNotMatch(await approve(trusted), /^Filled\./);
    assert.equal(await page.evaluate(() => window.originalInput.value), '');
    checks.push(`synchronous focus ${mutation} rejects insertion`); await clean(page, trusted);
  }
  {
    automatic = true;
    const delays = [], fromForm = [];
    const before = await worker.evaluate(() => mac.prompts);
    for (let i = 0; i < 5; i++) {
      const count = context.pages().length;
      const page = await site();
      await page.waitForFunction(() => document.querySelector('#otp').value === '482913');
      assert.equal(context.pages().length, count + 1, 'no review tab opened');
      const time = await worker.evaluate(() => mac.lastUnlock);
      delays.push(time - lastLookup);
      const ready = await page.evaluate(() => performance.timeOrigin + performance.getEntriesByType('navigation')[0].domInteractive);
      fromForm.push(Math.round(time - ready));
      await page.close();
    }
    assert.equal(await worker.evaluate(() => mac.prompts), before + 5);
    console.log('Synthetic helper response to simulated Mac prompt, median ms:', delays.sort((a, b) => a - b)[2]);
    console.log('Synthetic form ready to simulated Mac prompt, median ms:', fromForm.sort((a, b) => a - b)[2]);
    checks.push('protected mode authenticates and fills five fresh matches without a click or new tab');
  }
  {
    await worker.evaluate(() => { mac.cancel = true; });
    receivedAt = Date.now();
    const before = await worker.evaluate(() => mac.prompts);
    const page = await site();
    await page.locator('html > div').waitFor();
    assert.equal(await page.locator('#otp').inputValue(), '');
    for (let i = 0; i < 100 && await worker.evaluate(() => mac.prompts) === before; i++) await page.waitForTimeout(20);
    await page.reload();
    const trusted = await review(page);
    assert.equal(await worker.evaluate(() => mac.prompts), before + 1);
    assert.equal(await page.locator('#otp').inputValue(), '');
    await worker.evaluate(() => { mac.cancel = false; });
    assert.match(await approve(trusted), /Filled\./);
    checks.push('cancel keeps the code locked across reload; explicit retry works');
    receivedAt = undefined;
    await clean(page, trusted);
  }
  for (const change of ['tab switch', 'field change']) {
    await worker.evaluate(() => { mac.hold = true; mac.release = null; });
    const page = await site();
    for (let i = 0; i < 100 && !await worker.evaluate(() => !!mac.release); i++) await page.waitForTimeout(20);
    assert.ok(await worker.evaluate(() => !!mac.release), 'system prompt is pending');
    let other;
    if (change === 'tab switch') other = await context.newPage();
    else await page.locator('#otp').evaluate(el => { el.value = '123123'; });
    await worker.evaluate(() => { mac.hold = false; mac.release(); });
    await page.waitForTimeout(150);
    assert.equal(await page.locator('#otp').inputValue(), other ? '' : '123123');
    checks.push('pending prompt cannot fill after ' + change);
    await page.close();
    await other?.close();
  }
  for (const form of [otp + '<input autocomplete="one-time-code">', '<input id="otp" autocomplete="one-time-code" maxlength="4">']) {
    const before = await worker.evaluate(() => mac.prompts);
    const page = await site(form);
    await page.locator('html > div').waitFor();
    assert.equal(await page.locator('#otp').inputValue(), '');
    assert.equal(await worker.evaluate(() => mac.prompts), before);
    await page.close();
  }
  checks.push('ambiguous or too-short fields never trigger a system prompt');
  const options = await context.newPage();
  await options.goto(`chrome-extension://${id}/options.html`);
  await options.getByText('Each code requires', { exact: false }).waitFor();
  const config = { port: helper.address().port, channelKey:token, channelVersion: 1 };
  const choose = data => options.locator('#helperFile').setInputFiles({
    name: 'config.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data))
  });
  await options.getByText('Advanced helper connection', {exact:true}).click();
  await choose({ ...config, channelKey: 'x'.repeat(43) });
  await options.getByText('Could not verify the helper', {exact:false}).waitFor();
  assert.equal(await worker.evaluate(async () => (await getPrivateState()).helperConnection.token), token);
  await choose(config);
  await options.getByText('Connected securely to this Mac.').waitFor();
  checks.push('trusted settings verify the selected helper before replacing a pairing');
  await options.locator('#testUnlock').click();
  await options.getByText('Mac authentication succeeded.').waitFor();
  assert.equal(await options.locator('#riskToggle').count(),0);
  assert.equal((await options.evaluate(()=>chrome.runtime.sendMessage({type:'setCodeRiskMode',enabled:true}))).ok,false);
  checks.push('settings cannot enable unprompted disclosure');
  {
    automatic = true;
    candidate = '004812739';
    const page = await site('<label>Temporary PIN<input id="answer" maxlength="9"></label>');
    const trusted = await review(page);
    assert.doesNotMatch(await trusted.locator('body').textContent(), /004812739/);
    assert.equal(await page.locator('#answer').inputValue(), '');
    assert.match(await approve(trusted), /Filled\./);
    assert.equal(await page.locator('#answer').inputValue(), '004812739');
    checks.push('nine-digit portal PIN is preserved and requires explicit approval');
    await clean(page, trusted);
    candidate = '482913';
  }
  {
    promptFill = true;
    automatic = false;
    candidate = '004812739';
    const before = await worker.evaluate(() => mac.prompts);
    const page = await site('<label>Temporary PIN<input id="answer" maxlength="9"></label>');
    await page.waitForFunction(() => document.querySelector('#answer').value === '004812739');
    assert.equal(await worker.evaluate(() => mac.prompts), before + 1);
    checks.push('a sender-matched portal PIN requires authentication in place');
    await page.close();
    promptFill = false;
    candidate = '482913';
  }
  for (const permission of [true, 'true']) {
    automatic = permission;
    const page = await site();
    if (permission === true) { await page.waitForFunction(() => document.querySelector('#otp').value === '482913'); checks.push('eligible HTTPS field fills after approval'); }
    else { const trusted = await review(page); assert.equal(await page.locator('#otp').inputValue(), ''); await trusted.close(); checks.push('string grant requires trusted approval'); }
    await page.close();
  }
  await options.close();
  {
    automatic = false;
    const page = await site(); const trusted = await review(page);
    const cdp = await context.newCDPSession(page);
    await cdp.send('ServiceWorker.enable');
    await cdp.send('ServiceWorker.stopAllWorkers');
    await trusted.locator('#approve').click();
    await trusted.getByText('request expired', {exact:false}).waitFor();
    assert.equal(await page.locator('#otp').inputValue(), '');
    checks.push('worker restart invalidates old OTP reviews');
    await cdp.detach(); await clean(page, trusted);
  }
  {
    const targetUrl = 'https://test.invalid/future-form';
    await context.route(targetUrl, route => route.fulfill({ contentType: 'text/html', body: '<label>Desk key<input id="answer"></label>' }));
    const target = await site('', targetUrl);
    const opened = context.waitForEvent('page');
    await worker.evaluate(() => chrome.tabs.create({ active: false, url: chrome.runtime.getURL('popup.html') }));
    const popup = await opened;
    await popup.waitForFunction(() => document.getElementById('saved')?.textContent !== '…' && typeof renderSavings === 'function');
    const estimates = await popup.evaluate(() => {
      const now = Date.now(), day = 86_400_000;
      const view = stats => {
        renderSavings(stats, now);
        const value = id => document.getElementById(id).textContent;
        return getComputedStyle(document.getElementById('rates')).display === 'none'
          ? [value('saved'), value('basis')] : ['saved', 'perDay', 'perMonth', 'perYear'].map(value);
      };
      return [view(null), view({ codes: 1, since: now - day + 1 }), view({ fields: 1 }),
        view({ codes: 1, since: now + day }), view({ codes: 3, since: now - 1.5 * day }),
        view({ passwords: 1, since: now - 365 * day }), view({ codes: 359, since: now - day })[0]];
    });
    assert.deepEqual(estimates, [
      ['0s', 'No fills yet'], ['20s', 'Averages start after 24 hours'], ['4s', 'Start date unavailable'],
      ['20s', 'Start date unavailable'], ['1m', '40s', '20m 17s', '4h 3m'], ['15s', '<1s', '1s', '15s'], '2h',
    ]);
    checks.push('toolbar savings handle sparse counts, partial days, missing dates and rounding');
    await popup.locator('#code').click();
    await popup.locator('#manualFind').waitFor({ state: 'visible' });
    const openCopy = context.waitForEvent('page');
    await popup.locator('#manualFind').click();
    const copy = await openCopy;
    await copy.locator('#approve').waitFor();
    assert.equal(await copy.locator('#manualValue').inputValue(), '');
    assert.match(await copy.locator('#site').textContent(), /test\.invalid/);
    assert.match(await copy.locator('#fields').textContent(), /Sender domain unavailable/);
    await worker.evaluate(() => { mac.cancel = true; });
    await copy.locator('#approve').click();
    await copy.getByText('Authentication canceled.', { exact: false }).waitFor();
    assert.equal(await copy.locator('#manualValue').inputValue(), '');
    await worker.evaluate(() => { mac.cancel = false; });
    await copy.locator('#approve').click();
    await copy.locator('#manualValue').waitFor({ state: 'visible' });
    assert.equal(await copy.locator('#manualValue').inputValue(), candidate);
    assert.equal(await target.locator('#answer').inputValue(), '');
    // Keep clipboard contents isolated to this test, including Safari's
    // manual-copy fallback when programmatic clipboard access is unavailable.
    await copy.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async () => { throw new Error('Clipboard unavailable'); } },
    }));
    await copy.locator('#manualCopy').click();
    assert.match(await copy.locator('#status').textContent(), /Command-C/);
    assert.equal(await copy.locator('#manualValue').evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), candidate);
    await copy.evaluate(() => { navigator.clipboard.writeText = async text => { window.copiedForTest = text; }; });
    await copy.locator('#manualCopy').click();
    assert.equal(await copy.evaluate(() => window.copiedForTest), candidate);
    assert.equal(await copy.locator('#manualValue').inputValue(), '');
    assert.equal(await target.locator('#answer').inputValue(), '');
    checks.push('toolbar offers a matched code for manual use when no field is recognized');
    await clean(copy, popup, target);
  }
  {
    await saveFixture({ helperConnection: null, appleMailQuickSetup: false });
    const setup = await context.newPage();
    await setup.goto(`chrome-extension://${id}/setup.html`);
    for (const width of [320, 1000]) {
      await setup.setViewportSize({width, height:680});
      assert.equal(await setup.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.equal(await setup.getByRole('button',{name:'Use Apple Mail'}).isVisible(),true);
    }
    await setup.getByRole('button',{name:'Use Apple Mail'}).click();
    await setup.getByRole('button',{name:'Stop using Apple Mail'}).waitFor();
    await setup.reload();
    await setup.getByRole('button',{name:'Stop using Apple Mail'}).waitFor();
    const page = await site('<form><label>Verification code<input id="otp" autocomplete="one-time-code" maxlength="6"></label></form>');
    const trusted = await review(page);
    assert.equal(await page.locator('#otp').inputValue(),'');
    assert.match(await approve(trusted), /Filled/);
    assert.equal(await page.locator('#otp').inputValue(),'046281');
    await setup.bringToFront();
    await setup.getByRole('button',{name:'Stop using Apple Mail'}).click();
    await setup.getByRole('button',{name:'Use Apple Mail'}).waitFor();
    assert.equal(await worker.evaluate(async () => (await getPrivateState()).appleMailQuickSetup),false);
    assert.equal(await worker.evaluate(async () => (await getPrivateState()).helperConnection),null);
    await clean(setup,page,trusted);
    checks.push('first-run Apple Mail opt-in, exact approved field value, reload and opt-out without helper pairing');
  }
  {
    await saveFixture({ helperConnection, settings, profile: savedProfile });
    const options = await context.newPage();
    await options.goto(`chrome-extension://${id}/options.html`);
    await options.locator('#trustedPromptSites').fill('*.invalid @ example.com');
    await options.locator('#save').click();
    await options.getByText('Use one site.hostname @ sender.domain pair per line.').waitFor();
    await options.locator('#trustedPromptSites').fill('https://portal.invalid @ example.com');
    await options.locator('#save').click();
    await options.getByText('Saved — helper connected').waitFor();
    assert.deepEqual(await worker.evaluate(async () => (await getPrivateState()).settings.trustedPromptSites), ['portal.invalid @ example.com']);
    const page = await site(otp, 'https://portal.invalid/login');
    const leaked = await page.evaluate(async () => {
      document.documentElement.removeAttribute('data-qf-audit');
      document.dispatchEvent(new CustomEvent('qf-audit-request', { detail: JSON.stringify({ type: 'getSettings' }) }));
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('audit bridge did not respond')), 2000);
        const observer = new MutationObserver(() => {
          const value = document.documentElement.getAttribute('data-qf-audit');
          if (value) { observer.disconnect(); clearTimeout(timer); resolve(JSON.parse(value)); }
        }); observer.observe(document.documentElement, { attributes: true });
      });
    });
    assert.deepEqual(leaked.trustedPromptSites, []);
    await clean(options, page);
    checks.push('trusted prompt sites validate strictly in options and stay hidden from content scripts');
  }
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: checks.length, checks }, null, 2));
} finally {
  await context?.close();
  await new Promise(resolve => helper.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
}
