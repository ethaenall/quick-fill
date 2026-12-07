// Read-only, short-lived Gmail source. Mail contents and tokens never leave this module's
// in-memory result path; status/check results contain only safe connection metadata.
import { htmlToText } from './mail-text.mjs';

const API = 'https://gmail.googleapis.com/gmail/v1/users/me/';
const INBOX_LABEL = 'INBOX';
const MAX_WINDOW_MS = 10 * 60_000;
const POLL_GAP_MS = 3000;
const POLL_TIMEOUT_MS = 6000;
const MAX_RESULTS = 15;
const MAX_JSON_BYTES = 1_000_000;
const MAX_BODY_CHARS = 16_000;
const MAX_DECODE_BYTES = 64_000;
const SUBJECT_QUERY = '{subject:code subject:verification subject:verify subject:otp subject:passcode subject:sign-in subject:login subject:"temporary pin" subject:"one-time pin" subject:"código de verificación" subject:"código de seguridad"}';
const normalizeAccount = (value) => typeof value === 'string' ? value.trim().toLowerCase() : '';
const validAccount = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 254;

class SourceError extends Error {
  constructor(code, retryMs = 0) {
    super(code);
    this.code = code;
    this.retryMs = retryMs;
  }
}

const safeErrors = new Set([
  'not-configured', 'not-connected', 'revoked', 'timeout', 'account-mismatch', 'scope-mismatch',
  'network-error', 'token-exchange-failed', 'profile-check-failed', 'credential-store-error',
  'invalid-response', 'authorization-cancelled', 'rate-limited', 'access-denied', 'service-unavailable',
]);
function safeError(error) {
  if (safeErrors.has(error?.code)) return error.code;
  if (error?.code === 'response-too-large') return 'invalid-response';
  if (error?.name === 'AbortError' || error?.name === 'TimeoutError') return 'timeout';
  return 'network-error';
}
function errorState(code) {
  if (code === 'not-configured' || code === 'not-connected') return 'disconnected';
  if (code === 'revoked' || code === 'scope-mismatch') return 'reconnect_required';
  if (code === 'account-mismatch') return 'account_mismatch';
  if (code === 'rate-limited') return 'rate_limited';
  return 'error';
}

function header(part, name, max = 512) {
  if (!Array.isArray(part?.headers)) return '';
  const values = part.headers.filter((h) => typeof h?.name === 'string' && h.name.toLowerCase() === name);
  if (!values.length) return '';
  const value = values[0].value;
  if (values.length > 1 || typeof value !== 'string' || value.length > max) return null;
  return value.replace(/[\r\n\0]/g, ' ').trim();
}

// Only inline text is eligible. Attachment contents, transport IDs, the Date header,
// and the Gmail snippet are deliberately excluded from the code extraction input.
function bodyText(payload) {
  const plain = [];
  const html = [];
  let remaining = MAX_DECODE_BYTES;
  let visited = 0;
  function walk(part, depth = 0) {
    if (!part || typeof part !== 'object' || depth > 12 || ++visited > 64) return false;
    const disposition = header(part, 'content-disposition');
    if (disposition === null) return false;
    if (part.filename || part.body?.attachmentId || /^attachment\b/i.test(disposition)) return true;
    const type = typeof part.mimeType === 'string' ? part.mimeType.toLowerCase() : '';
    if (type === 'text/plain' || type === 'text/html') {
      const data = part.body?.data ?? '';
      if (typeof data !== 'string' || data.length > Math.ceil(remaining * 4 / 3) + 4 || !/^[a-z0-9_-]*={0,2}$/i.test(data)) return false;
      const decoded = Buffer.from(data, 'base64url');
      if (decoded.length > remaining) return false;
      remaining -= decoded.length;
      (type === 'text/plain' ? plain : html).push(decoded.toString('utf8'));
    }
    if (type.startsWith('multipart/')) {
      return Array.isArray(part.parts) && part.parts.every((child) => walk(child, depth + 1));
    }
    return true;
  }
  // A prefix can omit an explicit destination or a competing code.
  if (!walk(payload)) return null;
  const parts = plain.some((text) => text.trim()) ? plain : html.map(htmlToText);
  const text = parts.join('\n').replace(/\0/g, '').replace(/[^\S\r\n]+/g, ' ').trim();
  return text.length <= MAX_BODY_CHARS ? text : null;
}

function toMessage(message, requestedId, account, cutoff, currentTime) {
  if (!message || message.id !== requestedId || typeof message.internalDate !== 'string' || !/^\d{1,16}$/.test(message.internalDate)) return null;
  const receivedAt = Number(message.internalDate);
  if (!Number.isSafeInteger(receivedAt) || receivedAt < cutoff || receivedAt > currentTime) return null;
  // A message can move out of the Inbox after its ID is listed.
  const { labelIds } = message;
  if (!Array.isArray(labelIds) || !labelIds.includes(INBOX_LABEL) ||
      labelIds.some((label) => typeof label !== 'string' || label === 'SPAM' || label === 'TRASH' || label === 'DRAFT')) return null;
  const from = header(message.payload, 'from', 256);
  const subject = header(message.payload, 'subject', 512);
  if (!from || subject === null) return null;
  const body = bodyText(message.payload);
  if (body === null) return null;
  const text = [subject, body].filter(Boolean).join('\n');
  if (!text) return null;
  return { source: 'gmail', account, from, text, receivedAt, messageId: requestedId };
}

async function jsonResponse(response, signal) {
  const length = Number(response.headers?.get?.('content-length'));
  if (length > MAX_JSON_BYTES) {
    void response.body?.cancel?.().catch(() => {});
    throw new SourceError('response-too-large');
  }
  // Stream with an explicit limit rather than retaining arbitrarily large MIME payloads.
  let raw = '';
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    const chunks = [];
    let bytes = 0;
    try {
      while (true) {
        if (signal.aborted) throw new SourceError('timeout');
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > MAX_JSON_BYTES) throw new SourceError('response-too-large');
        chunks.push(Buffer.from(value));
      }
      raw = Buffer.concat(chunks, bytes).toString('utf8');
    } finally {
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  } else {
    raw = await response.text();
    if (Buffer.byteLength(raw) > MAX_JSON_BYTES) throw new SourceError('response-too-large');
  }
  try {
    const result = JSON.parse(raw);
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error();
    return result;
  } catch {
    throw new SourceError('invalid-response');
  }
}

export function createGmailSource({ auth, account, fetchImpl = fetch, now = Date.now }) {
  const selectedAccount = normalizeAccount(account);
  let transient = { state: 'idle', checkedAt: null };
  let cache = [];
  let expiryTimer;
  let pending = null;
  let lastStarted = -Infinity;
  let nextAllowed = -Infinity;
  let generation = 0;
  let blocked = false;
  const controllers = new Set();

  function prune() {
    const time = now();
    cache = cache.filter((message) => message.receivedAt >= time - MAX_WINDOW_MS && message.receivedAt <= time);
  }
  function scheduleExpiry() {
    clearTimeout(expiryTimer);
    prune();
    if (!cache.length) return;
    const earliestExpiry = Math.min(...cache.map((message) => message.receivedAt + MAX_WINDOW_MS + 1));
    expiryTimer = setTimeout(() => { prune(); scheduleExpiry(); }, Math.max(1, earliestExpiry - now()));
    expiryTimer.unref?.();
  }
  function status() {
    prune();
    return { ...transient };
  }
  function clear() {
    generation++;
    for (const controller of controllers) controller.abort();
    controllers.clear();
    clearTimeout(expiryTimer);
    cache = [];
    pending = null;
    blocked = false;
    lastStarted = nextAllowed = -Infinity;
    transient = { state: 'idle', checkedAt: null };
  }

  async function request(path, token, signal) {
    let response;
    try {
      response = await fetchImpl(API + path, {
        method: 'GET', headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
        signal, redirect: 'error', cache: 'no-store',
      });
    } catch (error) {
      if (signal.aborted) throw new SourceError('timeout');
      throw new SourceError(safeError(error));
    }
    if (!response?.ok) {
      // Never read or echo error bodies: provider errors may include tokens or mailbox data.
      void response?.body?.cancel?.().catch(() => {});
      if (response?.status === 401) throw new SourceError('revoked');
      if (response?.status === 403) throw new SourceError('access-denied');
      if (response?.status === 429) {
        const retryHeader = response.headers?.get?.('retry-after');
        let retryMs = Number(retryHeader) * 1000;
        if (!/^\d+(?:\.\d+)?$/.test(retryHeader || '')) retryMs = Date.parse(retryHeader) - now();
        throw new SourceError('rate-limited', Math.min(60_000, Math.max(POLL_GAP_MS, Number.isFinite(retryMs) ? retryMs : POLL_GAP_MS)));
      }
      if (response?.status >= 500) throw new SourceError('service-unavailable');
      throw new SourceError('invalid-response');
    }
    return jsonResponse(response, signal);
  }

  async function poll() {
    const version = generation;
    const controller = new AbortController();
    controllers.add(controller);
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new SourceError('timeout')); }, POLL_TIMEOUT_MS);
      timer.unref?.();
    });
    const current = () => version === generation && !controller.signal.aborted;
    try {
      await Promise.race([(async () => {
        if (!validAccount(selectedAccount)) throw new SourceError('not-configured');
        if (typeof auth?.accessToken !== 'function') throw new SourceError('not-connected');
        const token = await auth.accessToken();
        if (!current()) return;
        if (typeof token !== 'string' || !token.trim() || /[\r\n]/.test(token)) throw new SourceError('not-connected');
        const profile = await request('profile', token, controller.signal);
        if (!current()) return;
        if (normalizeAccount(profile.emailAddress) !== selectedAccount) throw new SourceError('account-mismatch');
        const cutoff = now() - MAX_WINDOW_MS;
        const query = new URLSearchParams({
          maxResults: String(MAX_RESULTS), includeSpamTrash: 'false', labelIds: INBOX_LABEL,
          q: `after:${Math.floor(cutoff / 1000)} -in:spam -in:trash -in:drafts ${SUBJECT_QUERY}`,
        });
        const listing = await request(`messages?${query}`, token, controller.signal);
        if (!current()) return;
        if (listing.messages !== undefined && !Array.isArray(listing.messages)) throw new SourceError('invalid-response');
        const ids = [...new Set((listing.messages || []).slice(0, MAX_RESULTS)
          .map((item) => item?.id).filter((id) => typeof id === 'string' && /^[a-z0-9_-]{1,256}$/i.test(id)))];
        // Gmail IDs are immutable. Reuse a body only if this verified account's
        // latest Inbox-filtered listing still contains its ID.
        const known = new Map(cache.map(m => [m.messageId, m]));
        const messages = [];
        let index = 0;
        let failure;
        await Promise.all(Array.from({ length: Math.min(3, ids.length) }, async () => {
          while (index < ids.length && current() && !failure) {
            const id = ids[index++];
            if (known.has(id)) { messages.push(known.get(id)); continue; }
            try {
              const raw = await request(`messages/${encodeURIComponent(id)}?format=full`, token, controller.signal);
              if (!current()) return;
              const time = now();
              const parsed = toMessage(raw, id, selectedAccount, time - MAX_WINDOW_MS, time);
              if (parsed) messages.push(parsed);
            } catch (error) {
              // Size is local to one message. Provider failures invalidate the batch.
              if (error.code === 'response-too-large') continue;
              failure ||= error;
              controller.abort();
            }
          }
        }));
        if (failure) throw failure;
        if (!current()) return;
        cache = messages.sort((a, b) => b.receivedAt - a.receivedAt);
        transient = { state: 'connected', checkedAt: now() };
        scheduleExpiry();
      })(), timeout]);
    } catch (error) {
      if (version !== generation) return;
      const code = safeError(error);
      cache = [];
      clearTimeout(expiryTimer);
      transient = { state: errorState(code), checkedAt: transient.checkedAt, error: code };
      if (code === 'rate-limited') nextAllowed = Math.max(nextAllowed, now() + (error.retryMs || POLL_GAP_MS));
      if (code === 'not-configured' || code === 'not-connected') nextAllowed = now() + 30_000;
      if (code === 'revoked' || code === 'account-mismatch' || code === 'scope-mismatch') blocked = true;
    } finally {
      clearTimeout(timer);
      controller.abort();
      controllers.delete(controller);
    }
  }

  function dueIn(fast = false) {
    if (blocked || pending) return Infinity;
    const gap = fast && !transient.error ? 1000 : POLL_GAP_MS;
    return Math.max(0, Math.max(nextAllowed, lastStarted + gap) - now());
  }
  async function refresh(fast) {
    prune();
    if (pending) return pending;
    if (dueIn(fast) > 0) return;
    lastStarted = now();
    transient = { state: 'checking', checkedAt: transient.checkedAt };
    const promise = poll();
    pending = promise;
    try { await promise; }
    finally { if (pending === promise) pending = null; }
  }

  async function recent({ sinceMs = 0, windowMinutes = 10, fast = false } = {}) {
    await refresh(fast);
    prune();
    const minutes = typeof windowMinutes === 'number' && Number.isFinite(windowMinutes) ? Math.min(10, Math.max(0, windowMinutes)) : 10;
    const since = typeof sinceMs === 'number' && Number.isFinite(sinceMs) ? sinceMs : 0;
    const cutoff = Math.max(since, now() - minutes * 60_000);
    return cache.filter((message) => message.receivedAt >= cutoff).map((message) => ({ ...message }));
  }
  async function check() {
    await refresh();
    prune();
    return { ok: transient.state === 'connected', account: selectedAccount, ...status(), candidateCount: cache.length };
  }
  return { recent, check, status, clear, dueIn };
}
