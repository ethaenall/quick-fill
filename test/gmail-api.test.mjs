import test from 'node:test';
import assert from 'node:assert/strict';
import { createGmailSource } from '../helper/lib/gmail-api.mjs';
import { extractCode } from '../helper/lib/otp.mjs';

const MAIN = 'main@gmail.com';
const NOW = 1_792_009_800_000;
const TOKEN = 'synthetic-bearer-never-expose';
const b64 = (text) => Buffer.from(text).toString('base64url');
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const drain = () => new Promise((resolve) => setImmediate(resolve));
function message(id, overrides = {}) {
  return {
    id, internalDate: String(NOW - 30_000), labelIds: ['INBOX'], snippet: 'A greeting before the useful section',
    payload: {
      mimeType: 'text/plain',
      headers: [{ name: 'From', value: 'Acme Security <security@acme.example>' }, { name: 'Subject', value: 'Acme verification code' }],
      body: { data: b64('A longer welcome. Your Acme verification code is 551177.') },
    }, ...overrides,
  };
}

function fixture({ messages = [message('m1')], account = MAIN, profile = MAIN, fetchImpl, auth } = {}) {
  let time = NOW;
  let authCalls = 0;
  const calls = [];
  const source = createGmailSource({
    account, now: () => time,
    auth: auth || { accessToken: async () => { authCalls++; return TOKEN; } },
    fetchImpl: async (input, options) => {
      const url = new URL(input);
      calls.push({ url, options });
      assert.equal(url.origin, 'https://gmail.googleapis.com');
      assert.equal(options.method, 'GET');
      assert.equal(options.redirect, 'error');
      assert.equal(options.cache, 'no-store');
      assert.equal(options.headers.authorization, `Bearer ${TOKEN}`);
      if (url.pathname.endsWith('/messages')) assert.deepEqual(url.searchParams.getAll('labelIds'), ['INBOX']);
      if (fetchImpl) return fetchImpl(url, options, calls);
      if (url.pathname.endsWith('/profile')) return json({ emailAddress: profile });
      if (url.pathname.endsWith('/messages')) {
        const labels = url.searchParams.getAll('labelIds');
        const matches = messages.filter((entry) => labels.every((label) => entry.labelIds?.includes(label)));
        return json({ messages: matches.map(({ id }) => ({ id })) });
      }
      const id = url.pathname.split('/').pop();
      assert.equal(url.searchParams.get('format'), 'full');
      return json(messages.find((item) => item.id === id));
    },
  });
  return { source, calls, setTime(value) { time = value; }, authCalls: () => authCalls };
}

test('Gmail API reads the full body beyond snippets and exposes safe check metadata', async (t) => {
  const f = fixture();
  t.after(() => f.source.clear());
  const result = await f.source.recent();
  assert.equal(result.length, 1);
  assert.equal(result[0].source, 'gmail');
  assert.equal(result[0].account, MAIN);
  assert.equal(result[0].messageId, 'm1');
  assert.equal(result[0].receivedAt, NOW - 30_000);
  assert.equal(extractCode(result[0].text)?.code, '551177');
  assert.equal(result[0].from, 'Acme Security <security@acme.example>');
  assert.match(result[0].text, /^Acme verification code\n/);
  const list = f.calls.find((call) => call.url.pathname.endsWith('/messages')).url;
  assert.equal(list.searchParams.get('maxResults'), '15');
  assert.equal(list.searchParams.get('includeSpamTrash'), 'false');
  assert.equal(list.searchParams.get('q'), `after:${Math.floor((NOW - 600_000) / 1000)} -in:spam -in:trash -in:drafts {subject:code subject:verification subject:verify subject:otp subject:passcode subject:sign-in subject:login subject:"temporary pin" subject:"one-time pin" subject:"código de verificación" subject:"código de seguridad"}`);
  assert.equal(f.calls[0].url.pathname, '/gmail/v1/users/me/profile', 'profile is verified before any mailbox fetch');
  const check = await f.source.check();
  assert.deepEqual(check, { ok: true, account: MAIN, state: 'connected', checkedAt: NOW, candidateCount: 1 });
  const safe = JSON.stringify([check, f.source.status()]);
  assert.equal(safe.includes('551177'), false);
  assert.equal(safe.includes('security@'), false);
  assert.equal(safe.includes(TOKEN), false);
  assert.equal(f.calls.length, 3, 'check reuses the poll inside the minimum polling gap');
  result[0].text = 'caller mutation';
  assert.notEqual((await f.source.recent())[0].text, 'caller mutation', 'callers cannot mutate the in-memory cache');
});

test('Inbox listing skips archived and sent-only mail, and details must still carry the Inbox label', async (t) => {
  const mail = [
    message('inbox', { labelIds: ['INBOX', 'CATEGORY_UPDATES', 'Label_123'] }),
    message('archived', { labelIds: ['Label_123'] }),
    message('sent', { labelIds: ['SENT'] }),
  ];
  const f = fixture({ messages: mail });
  t.after(() => f.source.clear());
  assert.deepEqual((await f.source.recent()).map((row) => row.messageId), ['inbox']);
  assert.deepEqual(f.calls.map(({ url }) => url.pathname.split('/').pop()), ['profile', 'messages', 'inbox']);

  const details = [
    ...mail,
    message('missing', { labelIds: undefined }),
    message('custom', { labelIds: ['Inbox', 'Label_123'] }),
    message('spam', { labelIds: ['INBOX', 'SPAM'] }),
    message('trash', { labelIds: ['INBOX', 'TRASH'] }),
    message('draft', { labelIds: ['INBOX', 'DRAFT'] }),
    message('malformed', { labelIds: ['INBOX', 123] }),
  ];
  const g = fixture({ fetchImpl: async (url) => {
    const id = url.pathname.split('/').pop();
    if (id === 'profile') return json({ emailAddress: MAIN });
    if (id === 'messages') return json({ messages: details.map((entry) => ({ id: entry.id })) });
    return json(details.find((entry) => entry.id === id));
  } });
  t.after(() => g.source.clear());
  assert.deepEqual((await g.source.recent()).map((row) => row.messageId), ['inbox']);
});

test('sender text stays separate and oversized headers or bodies cannot supply truncated evidence', async (t) => {
  const sender = message('sender');
  sender.payload.headers[0].value = 'Your code is 482913 <sender@example.test>';
  sender.payload.body.data = b64('No verification requested.');
  const overlong = message('overlong');
  overlong.payload.headers[0].value = 'login@fixture.edu' + ' '.repeat(256) + '<sender@example.test>';
  const duplicate = message('duplicate');
  duplicate.payload.headers.push({ name: 'From', value: 'login@fixture.edu' });
  const binding = '\n@login.fixture.edu #551177';
  const bound = message('bound');
  bound.payload.body.data = b64('Your code is 551177' + binding);
  const tooLong = message('tooLong');
  tooLong.payload.body.data = b64('Your code is 551177\n' + 'a'.repeat(16000) + binding);
  const f = fixture({ messages: [sender, overlong, duplicate, bound, tooLong] });
  t.after(() => f.source.clear());
  const rows = await f.source.recent();
  assert.deepEqual(rows.map(row => row.messageId).sort(), ['bound', 'sender']);
  assert.equal(extractCode(rows.find(row => row.messageId === 'sender').text), null);
  assert.ok(rows.find(row => row.messageId === 'bound').text.endsWith(binding));
});

test('MIME prefers inline plain text and never reads attachment or HTML alternative codes', async (t) => {
  const mixed = message('mixed');
  mixed.payload = {
    mimeType: 'multipart/mixed', headers: mixed.payload.headers,
    parts: [
      { mimeType: 'text/plain', filename: 'codes.txt', body: { data: b64('Your code is 111111') } },
      { mimeType: 'text/plain', body: { attachmentId: 'external-attachment', data: b64('Your code is 222222') } },
      { mimeType: 'text/plain', headers: [{ name: 'Content-Disposition', value: 'attachment' }], body: { data: b64('Your code is 333333') } },
      { mimeType: 'multipart/alternative', parts: [
        { mimeType: 'text/html', body: { data: b64('<p>Your code is 444444</p>') } },
        { mimeType: 'text/plain', body: { data: b64('Your Acme verification code is 551177') } },
      ] },
    ],
  };
  const f = fixture({ messages: [mixed] });
  t.after(() => f.source.clear());
  const [result] = await f.source.recent();
  assert.equal(extractCode(result.text)?.code, '551177');
  assert.doesNotMatch(result.text, /111111|222222|333333|444444/);
  assert.equal(f.calls.length, 3, 'there is no attachments API request');
});

test('HTML MIME strips script/style and decodes entities before extraction', async (t) => {
  const html = message('html');
  html.payload.mimeType = 'text/html';
  html.payload.body.data = b64('<script>Your code is 111111</script><style>.code:after{content:"222222"}</style><!-- 333333 --><p>Acme&nbsp;code&#58; <strong>&#53;51177</strong></p>');
  const f = fixture({ messages: [html] });
  t.after(() => f.source.clear());
  const [result] = await f.source.recent();
  assert.equal(extractCode(result.text)?.code, '551177');
  assert.doesNotMatch(result.text, /111111|222222|333333|<strong>/);
});

test('Gmail timestamps are actual internalDate values, bounded to ten minutes on every read', async (t) => {
  const entries = [
    message('valid', { internalDate: String(NOW - 60_000) }),
    message('boundary', { internalDate: String(NOW - 600_000) }),
    message('stale', { internalDate: String(NOW - 600_001) }),
    message('future', { internalDate: String(NOW + 1) }),
    message('missing', { internalDate: undefined }),
    message('numeric', { internalDate: NOW - 1000 }),
    message('invalid', { internalDate: 'yesterday' }),
    message('decimal', { internalDate: String(NOW - 1) + '.5' }),
    message('trash', { labelIds: ['TRASH'] }),
    message('spam', { labelIds: ['SPAM'] }),
    message('draft', { labelIds: ['INBOX', 'DRAFT'] }),
  ];
  const f = fixture({ messages: entries });
  t.after(() => f.source.clear());
  const rows = await f.source.recent({ windowMinutes: 100 });
  assert.deepEqual(rows.map((row) => row.messageId), ['valid', 'boundary']);
  assert.equal(rows[0].receivedAt, NOW - 60_000);
  assert.deepEqual((await f.source.recent({ sinceMs: NOW - 30_000 })).map((row) => row.messageId), []);
  assert.deepEqual((await f.source.recent({ windowMinutes: 1 })).map((row) => row.messageId), ['valid']);
  f.setTime(NOW + 1);
  assert.deepEqual((await f.source.recent({ windowMinutes: 100 })).map((row) => row.messageId), ['valid'], 'cached timestamps do not refresh on a rescan');
});

test('transport IDs and date headers cannot supply a verification code', async (t) => {
  const transportOnly = message('551177');
  transportOnly.internalDate = String(NOW);
  transportOnly.snippet = 'Your code is 666666';
  transportOnly.payload.headers.push({ name: 'Date', value: '551177' }, { name: 'Message-ID', value: '<code-777777@example>' });
  transportOnly.payload.body.data = b64('Please check your login information.');
  const f = fixture({ messages: [transportOnly] });
  t.after(() => f.source.clear());
  const [result] = await f.source.recent();
  assert.equal(extractCode(result.text), null);
  assert.doesNotMatch(result.text, /551177|666666|777777/);
});

test('the selected account must match the actual Gmail profile before reading any mail', async (t) => {
  for (const profile of ['other@gmail.com', '', null, 'main+alias@gmail.com', 'm.ain@gmail.com']) {
    const f = fixture({ account: ' MAIN@GMAIL.COM ', profile });
    t.after(() => f.source.clear());
    assert.deepEqual(await f.source.recent(), []);
    assert.equal(f.calls.length, 1);
    assert.deepEqual(f.source.status(), { state: 'account_mismatch', checkedAt: null, error: 'account-mismatch' });
    f.setTime(NOW + 60_000);
    assert.deepEqual(await f.source.recent(), []);
    assert.equal(f.calls.length, 1, 'mismatch stays blocked until explicitly cleared');
  }
  const normalized = fixture({ account: ' MAIN@GMAIL.COM ', profile: ' Main@Gmail.com ' });
  t.after(() => normalized.source.clear());
  assert.equal((await normalized.source.recent())[0].account, MAIN);
});

test('unconfigured and disconnected sources fail closed and sanitize all auth errors', async (t) => {
  for (const [account, error, expected] of [
    ['', null, 'not-configured'],
    [MAIN, Object.assign(new Error(`credential ${TOKEN}`), { code: 'not-connected' }), 'not-connected'],
    [MAIN, Object.assign(new Error(`credential ${TOKEN}`), { code: 'revoked' }), 'revoked'],
    [MAIN, Object.assign(new Error(`credential ${TOKEN}`), { code: 'scope-mismatch' }), 'scope-mismatch'],
    [MAIN, new Error(`credential ${TOKEN} verification code is 551177`), 'network-error'],
  ]) {
    const f = fixture({ account, auth: { accessToken: async () => { throw error; } } });
    t.after(() => f.source.clear());
    assert.deepEqual(await f.source.recent(), []);
    assert.equal(f.calls.length, 0);
    const result = await f.source.check();
    assert.equal(result.ok, false);
    assert.equal(result.checkedAt, null);
    assert.equal(result.error, expected);
    assert.doesNotMatch(JSON.stringify(result), /synthetic-bearer|551177/);
  }
});

test('polls share one in-flight operation and fetch no more than three full messages at once', async (t) => {
  const gate = deferred();
  let active = 0;
  let maxActive = 0;
  let fullCalls = 0;
  const entries = Array.from({ length: 30 }, (_, i) => message(`m${i}`));
  const f = fixture({ fetchImpl: async (url) => {
    if (url.pathname.endsWith('/profile')) return json({ emailAddress: MAIN });
    if (url.pathname.endsWith('/messages')) return json({ messages: entries.map(({ id }) => ({ id })) });
    active++;
    maxActive = Math.max(maxActive, active);
    fullCalls++;
    await gate.promise;
    await drain();
    active--;
    return json(entries.find((entry) => entry.id === url.pathname.split('/').pop()));
  } });
  t.after(() => f.source.clear());
  const first = f.source.recent();
  const second = f.source.recent();
  const check = f.source.check();
  await drain();
  assert.equal(fullCalls, 3);
  assert.equal(maxActive, 3);
  assert.equal(f.authCalls(), 1);
  gate.resolve();
  const [rows, other, checked] = await Promise.all([first, second, check]);
  assert.equal(rows.length, 15, 'oversized server listings are capped locally');
  assert.deepEqual(other, rows);
  assert.equal(checked.candidateCount, 15);
  assert.equal(fullCalls, 15);
  assert.equal(maxActive, 3);
  const requestCount = f.calls.length;
  f.setTime(NOW + 2999);
  await f.source.recent();
  assert.equal(f.calls.length, requestCount, 'polling is throttled even after the shared operation finishes');
  f.setTime(NOW + 3000);
  await f.source.recent();
  assert.equal(f.calls.length, requestCount + 2, 'verify account and list again without re-downloading 15 bodies');
});

test('fast polling verifies the account, evicts archived messages and fetches only new bodies', async t => {
  const messages = [message('a'), message('b')];
  const f = fixture({ messages });
  t.after(() => f.source.clear());
  await f.source.recent({ fast: true });
  f.setTime(NOW + 999);
  assert.equal(f.source.dueIn(true), 1);
  assert.equal(f.source.dueIn(false), 2001);
  messages[0].labelIds = ['STARRED'];
  messages.push(message('c', { internalDate: String(NOW) }));
  f.setTime(NOW + 1000);
  assert.deepEqual((await f.source.recent({ fast: true })).map(row => row.messageId), ['c', 'b']);
  assert.deepEqual(f.calls.slice(4).map(c => c.url.pathname.split('/').pop()), ['profile', 'messages', 'c']);
  messages.length = 0;
  f.setTime(NOW + 2000);
  assert.deepEqual(await f.source.recent({ fast: true }), []);
});

test('429 retries are absent, provider details are redacted, and backoff is bounded', async (t) => {
  let denied = true;
  const f = fixture({ fetchImpl: async (url) => {
    if (denied) return json({ error: { message: `Bearer ${TOKEN}; code 551177` } }, 429, { 'retry-after': '99999999' });
    if (url.pathname.endsWith('/profile')) return json({ emailAddress: MAIN });
    return json({ messages: [] });
  } });
  t.after(() => f.source.clear());
  assert.deepEqual(await f.source.recent(), []);
  assert.equal(f.calls.length, 1, 'no automatic retries');
  assert.deepEqual(f.source.status(), { state: 'rate_limited', checkedAt: null, error: 'rate-limited' });
  f.setTime(NOW + 59_999);
  assert.equal(f.source.dueIn(true), 1);
  await f.source.recent({ fast: true });
  await f.source.check();
  assert.equal(f.calls.length, 1);
  denied = false;
  f.setTime(NOW + 60_000);
  const check = await f.source.check();
  assert.equal(check.ok, true);
  assert.equal(check.checkedAt, NOW + 60_000);
  assert.equal(f.calls.length, 3, 'backoff never exceeds a minute');
  assert.doesNotMatch(JSON.stringify(check), /synthetic-bearer|551177/);
});

test('revoked credentials clear cached contents and require a new authorization before polling resumes', async (t) => {
  let revoked = false;
  const f = fixture({ fetchImpl: async (url) => {
    if (revoked) return json({ error: `secret ${TOKEN}` }, 401);
    if (url.pathname.endsWith('/profile')) return json({ emailAddress: MAIN });
    if (url.pathname.endsWith('/messages')) return json({ messages: [{ id: 'm1' }] });
    return json(message('m1'));
  } });
  t.after(() => f.source.clear());
  assert.equal((await f.source.recent()).length, 1);
  revoked = true;
  f.setTime(NOW + 3000);
  assert.deepEqual(await f.source.recent(), []);
  assert.deepEqual(f.source.status(), { state: 'reconnect_required', checkedAt: NOW, error: 'revoked' });
  const requests = f.calls.length;
  f.setTime(NOW + 30_000);
  assert.deepEqual(await f.source.recent(), []);
  assert.equal(f.calls.length, requests);
  revoked = false;
  f.source.clear();
  assert.equal((await f.source.recent()).length, 1);
});

test('clear discards an in-flight response and all cached data without allowing a late refill', async (t) => {
  const gate = deferred();
  const f = fixture({ fetchImpl: async (url) => {
    if (url.pathname.endsWith('/profile')) return json({ emailAddress: MAIN });
    if (url.pathname.endsWith('/messages')) return json({ messages: [{ id: 'm1' }] });
    await gate.promise;
    return json(message('m1'));
  } });
  t.after(() => f.source.clear());
  const reading = f.source.recent();
  await drain();
  assert.equal(f.calls.length, 3);
  const signal = f.calls[2].options.signal;
  f.source.clear();
  assert.equal(signal.aborted, true);
  gate.resolve();
  assert.deepEqual(await reading, []);
  assert.deepEqual(f.source.status(), { state: 'idle', checkedAt: null });
});

test('failed/oversized/invalid provider responses never escape raw data or cause retries', async (t) => {
  for (const [response, error] of [
    [() => json({ error: `secret ${TOKEN} 551177` }, 403), 'access-denied'],
    [() => json({ error: `secret ${TOKEN} 551177` }, 503), 'service-unavailable'],
    [() => new Response(`broken ${TOKEN} 551177`), 'invalid-response'],
    [() => new Response('x'.repeat(1_000_001)), 'invalid-response'],
    [() => json({}, 200, { 'content-length': '1000001' }), 'invalid-response'],
    [() => { throw new Error(`network ${TOKEN} code 551177`); }, 'network-error'],
    [() => { throw Object.assign(new Error(`abort ${TOKEN}`), { name: 'AbortError' }); }, 'timeout'],
  ]) {
    const f = fixture({ fetchImpl: async () => response() });
    t.after(() => f.source.clear());
    const check = await f.source.check();
    assert.equal(check.ok, false);
    assert.equal(check.checkedAt, null);
    assert.equal(check.error, error);
    assert.equal(f.calls.length, 1);
    assert.doesNotMatch(JSON.stringify(check), /synthetic-bearer|551177/);
  }
});

test('oversized individual responses are cancelled without hiding another message', async (t) => {
  const cancelled = new Set();
  const f = fixture({ fetchImpl: async (url) => {
    const id = url.pathname.split('/').pop();
    if (id === 'profile') return json({ emailAddress: MAIN });
    if (id === 'messages') return json({ messages: [{ id: 'declared' }, { id: 'streamed' }, { id: 'valid' }] });
    if (id === 'valid') return json(message(id));
    return new Response(new ReadableStream({
      pull(controller) { controller.enqueue(new Uint8Array(250_001)); },
      cancel() { cancelled.add(id); },
    }), { headers: id === 'declared' ? { 'content-length': '1000001' } : {} });
  } });
  t.after(() => f.source.clear());
  const rows = await f.source.recent();
  assert.deepEqual(rows.map(row => row.messageId), ['valid']);
  assert.equal(extractCode(rows[0].text)?.code, '551177');
  assert.deepEqual(cancelled, new Set(['declared', 'streamed']));
});

test('a full-message rate limit stops its batch and exposes no partially fetched mail', async (t) => {
  const entries = Array.from({ length: 15 }, (_, i) => message(`m${i}`));
  let fullCalls = 0;
  const f = fixture({ fetchImpl: async (url) => {
    if (url.pathname.endsWith('/profile')) return json({ emailAddress: MAIN });
    if (url.pathname.endsWith('/messages')) return json({ messages: entries.map(({ id }) => ({ id })) });
    fullCalls++;
    return fullCalls === 2 ? json({ error: TOKEN }, 429) : json(message(url.pathname.split('/').pop()));
  } });
  t.after(() => f.source.clear());
  assert.deepEqual(await f.source.recent(), []);
  assert.equal(f.source.status().error, 'rate-limited');
  assert.ok(fullCalls <= 3, 'only the first bounded concurrent batch is started');
});

test('malformed message IDs, MIME sizes and structures are bounded', async (t) => {
  const oversized = message('large');
  oversized.payload.body.data = b64('x'.repeat(70_000) + ' Your code is 551177');
  const deep = message('deep');
  deep.payload = { ...deep.payload, mimeType: 'multipart/mixed', body: undefined, parts: [] };
  let part = deep.payload;
  for (let i = 0; i < 20; i++) {
    const next = { mimeType: 'multipart/mixed', parts: [] };
    part.parts.push(next);
    part = next;
  }
  part.parts.push({ mimeType: 'text/plain', body: { data: b64('Your code is 551177') } });
  const f = fixture({ messages: [oversized, deep, message('../outside'), message('m?raw=secret')] });
  t.after(() => f.source.clear());
  const result = await f.source.recent();
  assert.deepEqual(result, []);
  assert.equal(f.calls.length, 4, 'invalid IDs never reach the network');
});

test('a stuck authorization times out within the overall six-second budget and cannot start a late request', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const gate = deferred();
  const f = fixture({ auth: { accessToken: () => gate.promise } });
  t.after(() => f.source.clear());
  const reading = f.source.recent();
  await drain();
  t.mock.timers.tick(6000);
  assert.deepEqual(await reading, []);
  assert.deepEqual(f.source.status(), { state: 'error', checkedAt: null, error: 'timeout' });
  gate.resolve(TOKEN);
  await drain();
  assert.equal(f.calls.length, 0, 'an expired operation cannot begin a later mailbox request');
});

test('a stuck provider request is aborted at six seconds with no retry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const gate = deferred();
  const f = fixture({ fetchImpl: () => gate.promise });
  t.after(() => f.source.clear());
  const reading = f.source.recent();
  await drain();
  assert.equal(f.calls.length, 1);
  t.mock.timers.tick(6000);
  assert.deepEqual(await reading, []);
  assert.equal(f.calls[0].options.signal.aborted, true);
  assert.equal(f.source.status().error, 'timeout');
  gate.resolve(json({ emailAddress: MAIN }));
  await drain();
  assert.equal(f.calls.length, 1);
});

test('idle memory expiry removes mail without requiring another lookup', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture();
  t.after(() => f.source.clear());
  assert.equal((await f.source.recent()).length, 1);
  f.setTime(NOW + 570_001);
  t.mock.timers.tick(570_001);
  // Rewind the test clock so the same message would otherwise pass the age filter.
  // The poll gap suppresses a new request; an empty result proves idle cache eviction.
  f.setTime(NOW);
  assert.deepEqual(await f.source.recent(), []);
  assert.equal(f.calls.length, 3);
});
