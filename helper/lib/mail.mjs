// Recent Apple Mail messages, for email verification codes.
// Reads Mail's index and checks downloaded bodies before using candidate previews.
// Needs Full Disk Access (same as Messages). Mail itself must be running to download new mail.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { htmlToText } from './mail-text.mjs';
import { AUTH_INTENT, extractCode } from './otp.mjs';

const MAIL_ROOT = path.join(os.homedir(), 'Library/Mail');

export function mailDir() {
  const v = fs.readdirSync(MAIL_ROOT).filter((d) => /^V\d+$/.test(d)).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))).pop();
  if (!v) throw new Error('no Mail data folder');
  return path.join(MAIL_ROOT, v);
}
export const envelopeIndexPath = () => path.join(mailDir(), 'MailData/Envelope Index');

// Shared by waiting forms. Finish the hidden launch before the first fetch.
// Never wait on Apple Events in the index reader or retry a denial in a tight loop.
export function createMailRefresh({ run = promisify(execFile), now = Date.now, report } = {}) {
  let started = -Infinity, retryAt = 0, pending = false, error = null;
  const dueIn = gap => pending ? Infinity : Math.max(0, Math.max(started + gap, retryAt) - now());
  async function request(gap) {
    if (dueIn(gap) > 0) return;
    const previous = error;
    const first = started === -Infinity;
    let reason;
    const ensureRunning = now() - started > 5000 || error;
    started = now();
    pending = true;
    const options = { timeout: 10000 };
    try {
      if (ensureRunning) {
        try { await run('/usr/bin/pgrep', ['-x', 'Mail'], options); }
        catch { await run('/usr/bin/open', ['-g', '-j', '-a', 'Mail'], options); }
      }
      const script = 'if application "Mail" is not running then return "closed"\ntell application "Mail" to check for new mail';
      const result = await run('/usr/bin/osascript', ['-e', script], options);
      error = result.stdout.trim() === 'closed' ? 'Mail is closed' : null;
    } catch (e) {
      const denied = /-1743|not authori[sz]ed/i.test(e.stderr || e.message);
      if (denied) reason = 'permission';
      error = denied ? 'not allowed to refresh Mail (System Settings → Privacy & Security → Automation → node → Mail)'
        : 'Mail did not respond to refresh';
      retryAt = now() + (denied ? 60_000 : 3000);
    } finally { pending = false; }
    if (first || error !== previous) report?.(error ? 'error' : 'ok', error ? reason || 'unavailable' : undefined);
  }
  return { dueIn, request, get error() { return error; } };
}

// ---- .emlx bodies for recent messages and candidate previews ----
function emlxPath(root, rowid, mailboxUrl, watch) {
  // imap://ACCOUNT-UUID/INBOX  ->  V10/ACCOUNT-UUID/INBOX.mbox/<store-uuid>/Data/<digits>/Messages/<rowid>.emlx
  const u = new URL(mailboxUrl);
  const parts = [u.host, ...decodeURIComponent(u.pathname).split('/').filter(Boolean)];
  if (!u.host || parts.includes('..') || parts.includes('.')) return null;
  const mbox = path.join(root, parts[0], ...parts.slice(1).map((p) => p + '.mbox'));
  const store = fs.readdirSync(mbox).find((d) => /^[0-9A-F-]{36}$/i.test(d));
  const k = Math.floor(rowid / 1000);
  const dir = path.join(mbox, store, 'Data', ...(k ? String(k).split('').reverse() : []), 'Messages');
  for (const name of [`${rowid}.emlx`, `${rowid}.partial.emlx`]) {
    const p = path.join(dir, name);
    if (watch && !fs.existsSync(p)) watch(dir); // arm before checking again
    if (fs.existsSync(p)) {
      watch?.(p);
      return p;
    }
  }
  return null;
}

function decodeQP(s) {
  return Buffer.from(s.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1').toString('utf8');
}
export const MAIL_LIMITS = Object.freeze({ fileBytes: 1_048_576, headers: 16_384, depth: 12, parts: 64, decoded: 65_536, output: 49_152 });
// Never extract from a prefix that may have lost a conflicting code or destination.
export function textFromEmlx(raw) {
  if (typeof raw !== 'string' || raw.length > MAIL_LIMITS.fileBytes) return '';
  const nl = raw.indexOf('\n');
  if (nl < 1 || nl > 16 || !/^\d+\r?$/.test(raw.slice(0, nl))) return '';
  const len = Number(raw.slice(0, nl));
  if (!Number.isSafeInteger(len) || len <= 0 || len > MAIL_LIMITS.fileBytes || len > raw.length - nl - 1) return '';
  const msg = raw.slice(nl + 1, nl + 1 + len); // latin1 preserves emlx byte offsets
  const out = []; let visited = 0, decoded = 0, incomplete = false;
  const walk = (part, depth) => {
    if (depth > MAIL_LIMITS.depth || ++visited > MAIL_LIMITS.parts) { incomplete = true; return; }
    const split = part.search(/\r?\n\r?\n/);
    if (split < 0 || split > MAIL_LIMITS.headers) { incomplete = true; return; }
    const head = part.slice(0, split).replace(/\r?\n[ \t]+/g, ' ');
    const body = part.slice(split + (part[split] === '\r' ? 4 : 2));
    const type = (/^content-type:\s*([^;\s]+)/im.exec(head) || [, 'text/plain'])[1].toLowerCase();
    if (/^content-disposition:\s*attachment\b/im.test(head) || /\b(?:filename|name)\s*=/i.test(head)) return;
    const enc = (/^content-transfer-encoding:\s*(\S+)/im.exec(head) || [, ''])[1].toLowerCase();
    const boundary = /boundary=(?:"([^"\r\n]{1,200})"|([^;\s]{1,200}))/i.exec(head);
    if (type.startsWith('multipart/')) {
      if (!boundary) { incomplete = true; return; }
      const marker = '--' + (boundary[1] || boundary[2]);
      let start = -1;
      for (let pos = body.indexOf(marker); pos >= 0; pos = body.indexOf(marker, pos + marker.length)) {
        if (pos && body[pos - 1] !== '\n') continue;
        const end = body.indexOf('\n', pos);
        const tail = body.slice(pos + marker.length, end < 0 ? body.length : end).trimEnd();
        if (tail !== '' && tail !== '--') continue;
        if (start >= 0) walk(body.slice(start, pos), depth + 1);
        if (incomplete || tail === '--') {
          if (start < 0) incomplete = true;
          return;
        }
        start = end + 1;
      }
      incomplete = true;
      return;
    }
    if (!['text/plain', 'text/html'].includes(type)) return;
    // Reject excessive leaves rather than allocating an arbitrarily decoded body.
    if (body.length > MAIL_LIMITS.decoded - decoded) { incomplete = true; return; }
    let text = enc === 'base64' ? Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8') : enc === 'quoted-printable' ? decodeQP(body) : Buffer.from(body, 'latin1').toString('utf8');
    decoded += text.length;
    if (type === 'text/html') text = htmlToText(text);
    out.push(text);
  };
  walk(msg, 0);
  const text = out.join('\n').replace(/[^\S\r\n]+/g, ' ').trim();
  return incomplete || text.length > MAIL_LIMITS.output ? '' : text;
}

const bodyCache = new Map();
function forgetBody(file) {
  clearTimeout(bodyCache.get(file)?.timer);
  bodyCache.delete(file);
}
export function readEmlx(file, maxExpiry = Infinity) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const st = fs.fstatSync(fd, { bigint: true });
    // Second-resolution filesystems can report identical metadata for two
    // same-size writes. Bypass the cache while such a file can still change
    // in the same clock tick.
    const coarse = st.mtimeNs % 1_000_000_000n === 0n && st.ctimeNs % 1_000_000_000n === 0n;
    const cacheable = !coarse || Date.now() - Number(st.ctimeMs) >= 2000;
    const identity = [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':');
    const cached = bodyCache.get(file);
    if (cacheable && cached?.identity === identity && cached.expiry > Date.now() && cached.expiry <= maxExpiry) return cached.text;
    if (cached) forgetBody(file);
    let text = '';
    if (st.isFile() && st.size <= MAIL_LIMITS.fileBytes) {
      const bytes = Buffer.alloc(Math.min(Number(st.size) + 1, MAIL_LIMITS.fileBytes + 1));
      let count = 0, n;
      while (count < bytes.length && (n = fs.readSync(fd, bytes, count, bytes.length - count, null)) > 0) count += n;
      if (count === Number(st.size)) text = textFromEmlx(bytes.subarray(0, count).toString('latin1'));
    }
    const now = Date.now();
    const expiry = Math.min(now + 30_000, maxExpiry);
    if (cacheable && expiry > now) {
      const timer = setTimeout(() => bodyCache.delete(file), expiry - now).unref();
      bodyCache.set(file, { identity, text, expiry, timer });
      if (bodyCache.size > 20) forgetBody(bodyCache.keys().next().value);
    }
    return text;
  } catch { return ''; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

export function recentMail({ minutes = 10, dbPath, watchBody } = {}) {
  const now = Date.now() / 1000;
  const cutoff = Math.floor(now) - minutes * 60;
  const indexPath = dbPath || envelopeIndexPath();
  const dataDir = path.dirname(indexPath);
  const root = path.basename(dataDir) === 'MailData' ? path.dirname(dataDir) : null;
  const db = new DatabaseSync(indexPath, { readOnly: true });
  try {
    // Bound bytes before loading fields. Some Node SQLite versions return
    // only the prefix of TEXT before a NUL, which can conceal a destination.
    const rows = db
      .prepare(
        `SELECT m.ROWID AS id, m.date_received AS received, a.address AS sender, a.comment AS senderName,
                s.subject AS subject, su.summary AS summary, mb.url AS mailbox
           FROM messages m
           LEFT JOIN addresses a ON m.sender = a.ROWID
           LEFT JOIN subjects s ON m.subject = s.ROWID
           LEFT JOIN summaries su ON m.summary = su.ROWID
           LEFT JOIN mailboxes mb ON m.mailbox = mb.ROWID
          WHERE m.date_received BETWEEN ? AND ? AND m.deleted = 0
            AND coalesce(octet_length(a.address), 0) <= 512
            AND coalesce(octet_length(a.comment), 0) <= 512
            AND coalesce(octet_length(s.subject), 0) <= 1024
            AND coalesce(octet_length(su.summary), 0) <= 16384
            AND coalesce(octet_length(mb.url), 0) <= 4096
            AND coalesce(instr(a.address, char(0)), 0) = 0
            AND coalesce(instr(a.comment, char(0)), 0) = 0
            AND coalesce(instr(s.subject, char(0)), 0) = 0
            AND coalesce(instr(su.summary, char(0)), 0) = 0
            AND coalesce(instr(mb.url, char(0)), 0) = 0
          ORDER BY m.date_received DESC LIMIT 20`,
      )
      .all(cutoff, now);
    return rows.map((r, i) => {
      let text = [r.subject, r.summary].filter(Boolean).join('\n');
      let mailPreview = true;
      // A preview can end before an explicit destination. Prefer the complete
      // downloaded body even if the index already supplies a plausible code.
      if (root && r.mailbox && (i < 5 || AUTH_INTENT.test(text) || extractCode(text))) {
        try {
          const p = emlxPath(root, r.id, r.mailbox, watchBody);
          if (p) {
            // Mail can finish a download in place under the .partial.emlx
            // name. The byte prefix and MIME boundaries determine readiness.
            const body = readEmlx(p, r.received * 1000 + minutes * 60_000);
            if (!body) return null;
            text = [r.subject, body].filter(Boolean).join('\n');
            mailPreview = false;
          }
        } catch {}
      }
      return { source: 'mail', senderAddress: r.sender, from: r.senderName || r.sender || 'unknown', mailPreview, text, receivedAt: r.received * 1000 };
    }).filter(Boolean);
  } finally {
    db.close();
  }
}
