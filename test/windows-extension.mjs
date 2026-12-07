// Real packaged Chromium extension, isolated profile, synthetic provider and
// Hello replies. Optional native smoke run on a disposable Windows test user.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { extension, origin } from '../scripts/build-windows.mjs';

function mock() {
  const s = (globalThis.fixture = { calls: [], pending: null, ports: 0, polls: 0 });
  chrome.runtime.connectNative = (name) => {
    if (name !== 'com.ethan.quickfill') throw Error('Unexpected host');
    s.ports++;
    let account, provider, receive,
      closed = false;
    const message = (m) => {
      if (!closed) receive(m);
    };
    return {
      onMessage: {
        addListener(fn) {
          receive = fn;
        },
      },
      onDisconnect: { addListener() {} },
      disconnect() {
        if (!closed) {
          s.ports--;
          account = provider = null;
          closed = true;
        }
      },
      postMessage(m) {
        s.calls.push(m.action);
        const reply = (data) => message({ id: m.id, ok: true, ...data });
        switch (m.action) {
          case 'session.connect':
            if (s.pauseSignIn) return;
            if (['clientId', 'clientSecret', 'account'].some(k => k in m)) throw Error('Unexpected client input');
            if (m.provider === 'classic' && !m.mailbox)
              return reply({connected:false, choices:['first.synthetic@gmail.com','second.synthetic@gmail.com']});
            account = m.provider === 'classic' ? m.mailbox : 'tester@example.test';
            provider = m.provider;
            return reply({ connected: true });
          case 'getCodePolicy':
            return reply({ available: true, riskMode: false });
          case 'session.status':
            return reply({ connected: !!account, account, provider, providers: s.providers || ['classic','gmail','outlook'] });
          case 'session.poll':
            if (!account) return reply({ ok: false, reason: 'not-connected' });
            s.polls++;
            return reply({ rows: s.rows || [] });
          case 'testCodeUnlock':
            return reply({ authorized: true, automatic: false });
          case 'unlockForFill':
            if (m.host !== 'admissions.fixture.edu' || m.code || m.allowAutomatic) throw Error('Unsafe prompt');
            s.pending = (data) => {
              s.pending = null;
              reply(data);
            };
            return;
          default:
            return reply({ ok: false, reason: 'unsupported' });
        }
      },
    };
  };
}

const native = process.argv.includes('--native');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-windows-'));
const ext = path.join(root, 'extension');
extension(ext);
if (native && process.platform !== 'win32') {
  const folder = path.join(root, 'profile', 'NativeMessagingHosts');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(
    path.join(folder, 'com.ethan.quickfill.json'),
    JSON.stringify({
      name: 'com.ethan.quickfill',
      description: 'Protocol test',
      type: 'stdio',
      path: path.resolve('native/windows/target/debug/quickfill-host'),
      allowed_origins: [origin],
    })
  );
}
if (!native) fs.appendFileSync(path.join(ext, 'platform.mjs'), '\n(' + mock.toString() + ')();\n');
const launch = () =>
  chromium.launchPersistentContext(path.join(root, 'profile'), {
    env: { ...process.env, LOCALAPPDATA: root },
    channel: 'chromium',
    headless: true,
    args: ['--disable-extensions-except=' + ext, '--load-extension=' + ext],
  });
let context;
try {
  context = await launch();
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'));
  assert.equal(worker.url(), origin + 'windows.mjs');
  let options = await context.newPage();
  await options.goto(origin + 'options.html');
  const visible = (id) => options.locator('#' + id).waitFor({ state: 'visible', timeout: 8000 });
  await visible('setup');
  if (native) {
    const r = await options.evaluate(() => chrome.runtime.sendMessage({ type: 'mailConnection', action: 'status' }));
    assert.equal(r.connected, false);
    assert.equal(r.ok, true);
    console.log('Native connection verified in a fresh profile. No inbox or biometrics accessed.');
  } else {
    await worker.evaluate(() => { fixture.providers = ['classic']; });
    await options.reload();
    await options.getByRole('button', {name:'Use Gmail from Outlook'}).waitFor();
    assert.equal(await options.locator('#gmail').isVisible(), false);
    assert.equal(await options.locator('#outlook').isVisible(), false);
    for (const width of [320, 940]) {
      await options.setViewportSize({ width, height: 880 });
      assert.ok(await options.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (process.env.QF_UI_DIR)
        await options.screenshot({
          path: path.join(process.env.QF_UI_DIR, 'options-' + width + '.png'),
          fullPage: true,
        });
    }
    await worker.evaluate(() => { delete fixture.providers; });
    await options.reload();
    const profileName = 'Fixture Person';
    await options.getByText('Form preferences & profile', { exact: true }).click();
    await options.locator('#profile-firstName').fill(profileName);
    await options.locator('#save').click();
    await options.getByText('Preferences saved.').waitFor();
    await options.reload();
    await options.waitForFunction(expected => document.querySelector('#profile-firstName')?.value === expected, profileName);
    assert.equal(await options.evaluate(async () =>
      JSON.stringify(await chrome.storage.local.get(null)).includes('Fixture Person')), false,
    'saved profile values stay out of the extension local storage API');
    await options.locator('#test').click();
    await options.getByText('Windows Hello verified you.').waitFor();
    assert.equal(
      await options.evaluate(() =>
        chrome.runtime.sendMessage({ type: 'setCodeRiskMode', enabled: true }).then((r) => r.ok)
      ),
      false
    );
    const inbox = 'tester@example.test',
      page = await context.newPage();
    let submissions = [];
    const url = 'https://admissions.fixture.edu/challenge';
    await page.route('**/*', async (route) => {
      if (route.request().method() === 'POST') {
        submissions.push(route.request().postData());
        await route.fulfill({ status: 204 });
      } else
        await route.fulfill({
          contentType: 'text/html',
          body: '<form><input name="otp" autocomplete="one-time-code"></form><script>document.querySelector("form").onchange = e => fetch("/accept",{method:"POST",body:e.target.value})</script>',
        });
    });
    async function wait(test) {
      for (let n = 0; n < 500; n++) {
        if (await test()) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw Error('Timed out: ' + test + ' ' + (await worker.evaluate(() => fixture.calls.join(' '))));
    }
    async function attempt(provider, code, response, stale = false) {
      submissions = [];
      await worker.evaluate(() => {
        fixture.rows = [];
        fixture.polls = 0;
        fixture.pending = null;
      });
      await page.bringToFront();
      await page.goto(url + '?' + crypto.randomUUID());
      await wait(() => worker.evaluate(() => fixture.polls > 0));
      const start = performance.now();
      await worker.evaluate(
        ({ provider, code }) => {
          fixture.rows = [
            {
              text: 'Your verification code is 992731',
              from: 'other@other.example',
              source: provider,
              receivedAt: Date.now(),
            },
            {
              text: (code.length === 9 ? 'Your temporary PIN is ' : 'Your verification code is ') +
                code + '\n@admissions.fixture.edu #' + code,
              from: 'admissions@fixture.edu',
              source: provider,
              receivedAt: Date.now() - 5,
            },
          ];
        },
        { provider, code }
      );
      await wait(() => worker.evaluate(() => !!fixture.pending));
      assert.equal(await page.locator('input').inputValue(), '');
      assert.deepEqual(submissions, []);
      if (stale) await page.evaluate(() => history.replaceState({}, '', '/different'));
      await worker.evaluate((response) => fixture.pending(response), response);
      if (!stale && response.ok && response.automatic === false) {
        await wait(() => submissions.length > 0);
        assert.deepEqual(submissions, [code]);
        console.log(provider, 'exact synthetic submission', Math.round(performance.now() - start), 'ms');
      } else {
        await page.waitForTimeout(250);
        assert.equal(await page.locator('input').inputValue(), '');
        assert.deepEqual(submissions, []);
      }
      await page.goto('about:blank');
    }
    const yes = { ok: true, authorized: true, automatic: false };
    for (const provider of ['gmail', 'outlook']) {
      await options.bringToFront();
      await options.getByRole('button', {name: provider === 'gmail' ? 'Connect Gmail' : 'Connect Outlook'}).click();
      await options.getByText((provider === 'gmail' ? 'Gmail' : 'Outlook') + ' connected · ' + inbox).waitFor();
      assert.equal(await options.locator('input[type=file]').count(), 0);
      await options.close();
      await page.waitForTimeout(6200);
      assert.equal(await worker.evaluate(() => fixture.ports), 1, 'authenticated native session stays alive while idle');
      options = await context.newPage();
      await options.goto(origin + 'options.html');
      await visible('remove');
      if (provider === 'gmail') {
        await attempt(provider, '045712', yes);
        await attempt(provider, '056801', { ok: false, reason: 'auth-cancelled' });
      } else {
        await attempt(provider, '041753826', yes);
        await attempt(provider, 'k4M2xB', yes);
        await attempt(provider, '044011', yes, true);
        await attempt(provider, '090807', { ok: true, automatic: true });
      }
      await options.bringToFront();
      if (provider === 'gmail') {
        await options.locator('#disconnect').click();
        await visible('setup');
        await wait(() => worker.evaluate(() => fixture.ports === 0));
        await options.reload();
        await visible('setup');
      }
    }
    await options.locator('#disconnect').click();
    await options.getByRole('button', {name:'Use Gmail from Outlook'}).click();
    await options.locator('#cancelMailbox').click();
    await options.getByRole('button', {name:'Use Gmail from Outlook'}).click();
    await options.getByLabel('Gmail inbox').selectOption('second.synthetic@gmail.com');
    await options.getByRole('button', {name:'Use this inbox'}).click();
    await options.getByText('Gmail from Outlook connected · second.synthetic@gmail.com').waitFor();
    await attempt('gmail','054719823',{ok:false,reason:'auth-cancelled'});
    await attempt('gmail','065718924',yes);
    const saved = await options.evaluate(() => chrome.storage.local.get());
    assert.doesNotMatch(JSON.stringify(saved), /synthetic-only|045712|041753826|k4M2xB|tester@example|synthetic@gmail|065718924/);
    await context.close(); // Quit while the local Outlook inbox is still connected.
    context = await launch(); // Same persistent profile.
    options = await context.newPage();
    await options.goto(origin + 'options.html');
    await visible('setup');
    assert.equal(await options.locator('#remove').isVisible(), false);
    assert.equal((await options.evaluate(() =>
      chrome.runtime.sendMessage({ type: 'mailConnection', action: 'status' })
    )).connected, false);
    await options.waitForFunction(expected => document.querySelector('#profile-firstName')?.value === expected, profileName);
    // Drop an OTP review left in session storage by a previous worker/build.
    await options.evaluate(() => chrome.storage.session.set({ manualReviews: { tickets: [
      ['old-otp', { kind: 'copy', urlHash: 'fixture', code: '123456', expiresAt: Date.now() + 60000 }],
    ] } }));
    const cdp = await context.newCDPSession(options);
    await cdp.send('ServiceWorker.enable');
    await cdp.send('ServiceWorker.stopAllWorkers');
    await options.reload();
    await visible('setup');
    await options.waitForFunction(async () => !(await chrome.storage.session.get('manualReviews'))
      .manualReviews.tickets.some(([key]) => key === 'old-otp'));
    await cdp.detach();

    // A second settings tab can cancel sign-in while the first waits.
    const fresh = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    await fresh.evaluate(() => { fixture.pauseSignIn = true; });
    await options.getByRole('button', {name: 'Connect Outlook'}).click();
    await visible('remove');
    const second = await context.newPage();
    await second.goto(origin + 'options.html');
    await second.locator('#disconnect').click();
    await second.locator('#setup').waitFor({ state: 'visible' });
    await wait(() => fresh.evaluate(() => fixture.ports === 0));
    console.log(
      'PASS provider setup, approval, exact values, cancellation, destination change, automatic denial, storage, idle session, End session and quit/reopen'
    );
  }
} finally {
  await context?.close();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
