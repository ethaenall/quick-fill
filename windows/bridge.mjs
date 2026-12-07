import { match } from './match.mjs';
import { canPromptAt } from '../helper/lib/otp.mjs';

const hostName = 'com.ethan.quickfill';
const fail = (reason) => ({ ok: false, reason });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function bridge(api) {
  const profile = crypto.randomUUID();
  let port,
    idle,
    checking,
    connected = false,
    changing = false,
    active = 0,
    burst = 0,
    ended = 0,
    next = 0;
  let lastFailure = '';
  let generation = 0;
  // Keep only digests and opaque handles between polls. A new listing removes
  // receipts for rows that left the Inbox, even while Hello is on screen.
  let inboxHandles = new Map();
  const hasReceipt = handle => typeof handle === 'string' && [...inboxHandles.values()].includes(handle);
  const calls = new Map(),
    prompts = new Map();
  let sessionEnded;
  function close(reason = 'helper-offline') {
    ++generation;
    inboxHandles.clear();
    const old = port;
    const wasConnected = connected;
    port = null;
    connected = false;
    next = 0;
    lastFailure = '';
    for (const { finish } of calls.values()) finish(fail(reason));
    old?.disconnect();
    clearTimeout(idle);
    if (wasConnected) sessionEnded?.();
  }
  // Chrome and Edge may keep running after the last browser window closes.
  let windowIds, windowChanges = 0;
  api.windows.onCreated.addListener((window) => {
    ++windowChanges;
    if (['normal', 'popup'].includes(window.type)) windowIds?.add(window.id);
  });
  api.windows.onRemoved.addListener((id) => {
    ++windowChanges;
    if (windowIds?.delete(id) && windowIds.size === 0) close('session-ended');
  });
  const windowsReady = (async () => {
    // Subscribe first. Retry the initial snapshot if a window changed in flight.
    for (;;) {
      const revision = windowChanges;
      const windows = await api.windows.getAll({ windowTypes: ['normal', 'popup'] });
      if (revision === windowChanges) {
        windowIds = new Set(windows.map((window) => window.id));
        return true;
      }
    }
  })().catch(() => false);
  function armIdle() {
    clearTimeout(idle);
    if (!connected && !active && !calls.size && port) idle = setTimeout(close, 5000);
  }
  function attach() {
    const p = (port = api.runtime.connectNative(hostName));
    p.onDisconnect.addListener(() => {
      void api.runtime.lastError;
      if (port === p) close();
    });
    p.onMessage.addListener((m) => {
      const call = calls.get(m?.id);
      if (!call || port !== p) return;
      if (m.url) {
        try {
          const url = new URL(m.url);
          if (
            call.action !== 'connect' ||
            call.opened ||
            url.username ||
            url.password ||
            ({ gmail: 'https://accounts.google.com/o/oauth2/v2/auth',
               outlook: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize' })[call.provider] !== url.origin + url.pathname
          )
            throw Error();
          call.opened = true;
          api.tabs.create({ url: url.href }).catch(() => { if (port === p) close(); });
        } catch {
          close();
        }
      } else {
        if (m.ok && ['connect', 'status'].includes(call.action)) connected = m.connected === true;
        call.finish(m.reason === 'invalid-request' && call.action === 'status' ? fail('update-companion') : m);
      }
    });
  }
  async function call(action, fields = {}) {
    try {
      const id = crypto.randomUUID();
      clearTimeout(idle);
      if (!port) attach();
      return await new Promise((resolve) => {
        const timeout = setTimeout(close, action === 'connect' ? 275000 : 60000);
        calls.set(id, {
          action,
          provider: fields.provider,
          finish(m) {
            clearTimeout(timeout);
            calls.delete(id);
            resolve(m);
            armIdle();
          },
        });
        // Older hosts must reject every mailbox command before accessing the legacy store.
        port.postMessage({ ...fields, profile, action: 'session.' + action, id });
      });
    } catch {
      close();
      return fail('helper-offline');
    }
  }
  async function manage({ action, provider, mailbox }) {
    if (action === 'disconnect') {
      close('session-ended');
      return { ok: true, connected: false };
    }
    if (changing) return action === 'status' ? { ok: true, connecting: true } : fail('busy');
    if (action === 'status') {
      const status = await call('status');
      return { ...status, lastFailure: status.connected || lastFailure.startsWith('classic-') ? lastFailure : '' };
    }
    if (action !== 'connect') return fail('unsupported');
    const session = ++generation;
    changing = true;
    inboxHandles.clear();
    try {
      if (!(await windowsReady) || !windowIds.size || session !== generation) return fail('inactive');
      const result = await call(action, provider === 'classic' && mailbox !== undefined ? { provider, mailbox } : { provider });
      lastFailure = result.ok ? '' : result.reason;
      next = 0;
      return result;
    } finally {
      changing = false;
    }
  }
  function poll() {
    if (checking) return checking;
    if (lastFailure && Date.now() < next) return Promise.resolve(fail(lastFailure));
    const start = Date.now();
    next = start + (start < burst ? 1000 : 3000);
    const session = generation;
    checking = call('poll')
      .then(async (m) => {
        if (session !== generation) return fail('session-ended');
        if (!m.ok && m.reason?.startsWith('classic-')) close('session-ended');
        lastFailure = m.ok ? '' : m.reason;
        if (!m.ok) next = Date.now() + (m.reason === 'rate-limited' ? 60000 : 5000);
        if (!m.ok || !Array.isArray(m.rows)) {
          inboxHandles.clear();
          return m.ok ? fail('invalid-response') : m;
        }
        const retained = new Map(), rows = [];
        for (const row of m.rows.slice(0, 15)) {
          if (!row || !['gmail','outlook'].includes(row.source) || typeof row.text !== 'string' || row.text.length > 18000 ||
              typeof row.from !== 'string' || row.from.length > 512 || !Number.isSafeInteger(row.receivedAt)) continue;
          const bytes = new TextEncoder().encode(JSON.stringify([row.source, row.from, row.receivedAt, row.text]));
          const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).toString();
          const handle = retained.get(digest) || inboxHandles.get(digest) || crypto.randomUUID();
          retained.set(digest, handle);
          rows.push({ ...row, handle });
        }
        if (session !== generation || changing || !connected) return fail('session-ended');
        inboxHandles = retained;
        return { ...m, rows };
      })
      .finally(() => {
        checking = null;
      });
    return checking;
  }
  async function request(path, signal) {
    if (changing) return fail('busy');
    if (path === '/health') {
      const m = await manage({ action: 'status' });
      return m.ok ? { ok: true, data: { mailbox: m } } : m;
    }
    if (!path.startsWith('/code?')) return fail('unsupported');
    if (!connected) return fail('no-token');
    const session = generation;
    const params = new URLSearchParams(path.slice(6));
    const host = params.get('host'),
      since = Number(params.get('since')) || Date.now() - 60000;
    const exclude = (params.get('exclude') || '').split(',');
    const passive = params.get('passive') === '1';
    const trustedSender = params.get('trustedSender') || '';
    if (passive && !canPromptAt(host, trustedSender)) return { ok: true, data: { found: false, manualOnly: true } };
    const deadline = Date.now() + (Number(params.get('wait')) || 0) * 1000;
    if (++active === 1 && Date.now() - ended > 3000) burst = Date.now() + 12000;
    clearTimeout(idle);
    let data = { found: false };
    try {
      for (;;) {
        if (signal?.aborted || changing || session !== generation) return fail('cancelled');
        if (!checking && next > Date.now()) {
          if (lastFailure) return fail(lastFailure === 'not-connected' ? 'no-token' : lastFailure);
          if (deadline > Date.now()) {
            await sleep(Math.min(next, deadline) - Date.now());
            if (Date.now() >= deadline) return { ok: true, data };
            continue;
          }
          if (Number(params.get('wait'))) return { ok: true, data };
          await sleep(next - Date.now()); // A manual check still respects the shared cadence.
          continue;
        }
        const reply = await poll();
        if (signal?.aborted || changing || session !== generation) return fail('cancelled');
        if (!reply.ok) return reply.reason === 'not-connected' ? fail('no-token') : fail(reply.reason);
        if (!Array.isArray(reply.rows)) return fail('invalid-response');
        data = match(reply.rows, host, since, exclude, Date.now(), passive, trustedSender);
        if (data.brandMatch || Date.now() >= deadline) return { ok: true, data };
      }
    } finally {
      if (!--active) ended = Date.now();
      armIdle();
    }
  }
  async function unlock(action, fields) {
    if (action === 'cancelFill') {
      prompts.get(fields.id)?.(fail('auth-cancelled'));
      return { ok: true };
    }
    if (!['getCodePolicy', 'unlockForFill', 'authorizeCode', 'testCodeUnlock'].includes(action))
      return fail('unsupported');
    const releasesCode = action === 'unlockForFill' || action === 'authorizeCode';
    if (releasesCode && !hasReceipt(fields.handle)) return fail('expired');
    if (prompts.size && action !== 'getCodePolicy') return fail('inactive');
    const id = fields.id || crypto.randomUUID();
    try {
      const p = api.runtime.connectNative(hostName);
      return await new Promise((resolve) => {
        const timeout = setTimeout(() => finish(fail('auth-cancelled')), 90000);
        let finished = false, verifying = false;
        function finish(verdict) {
          if (finished) return;
          finished = true;
          clearTimeout(timeout);
          prompts.delete(id);
          p.disconnect();
          resolve(verdict);
        }
        if (action !== 'getCodePolicy') prompts.set(id, finish);
        p.onDisconnect.addListener(() => {
          void api.runtime.lastError;
          // The one-shot Hello process exits after its terminal verdict. Any
          // remaining Inbox check uses the independent mailbox connection.
          if (!verifying) finish(fail('auth-unavailable'));
        });
        p.onMessage.addListener(async (m) => {
          if (finished || verifying) return;
          if (m?.id !== id || !m.ok) return finish(fail(m?.reason || 'auth-failed'));
          if (action === 'getCodePolicy')
            return finish({ ok: true, available: m.available === true, riskMode: false });
          if (m.authorized !== true || m.automatic !== false) return finish(fail('auth-failed'));
          if (releasesCode) {
            if (!hasReceipt(fields.handle)) return finish(fail('expired'));
            // A review can remain open without another tab polling. Recheck the
            // selected Inbox after Hello before a saved match is disclosed.
            verifying = true;
            try {
              // A listing already in flight at approval may describe an older
              // snapshot. Only a request started after the verdict can confirm it.
              if (checking) await checking;
              if (finished || !hasReceipt(fields.handle)) return finish(fail('expired'));
              if (!(await poll()).ok || !hasReceipt(fields.handle)) return finish(fail('expired'));
            } catch { return finish(fail('auth-unavailable')); }
          }
          finish({ ok: true, authorized: true });
        });
        try {
          p.postMessage({ id, action, host: fields.host || '' });
        } catch {
          finish(fail('auth-unavailable'));
        }
      });
    } catch {
      return fail('auth-unavailable');
    }
  }
  return { request, manage, unlock, hasReceipt, onSessionEnd(listener) { sessionEnded = listener; } };
}
