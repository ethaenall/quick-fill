// Reads recent incoming iMessages / forwarded SMS from the Messages database.
// Needs Full Disk Access for whichever binary runs this (see README).
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const APPLE_EPOCH_MS = 978307200000;
const MAX_TEXT_BYTES = 16_384;
const MAX_BODY_BYTES = 65_536;
export const defaultDbPath = () => path.join(os.homedir(), 'Library/Messages/chat.db');

// Newer macOS leaves text NULL and stores the string inside a typedstream blob.
export function textFromAttributedBody(blob) {
  if (!blob || blob.byteLength > MAX_BODY_BYTES) return null;
  const buf = ArrayBuffer.isView(blob)
    ? Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength)
    : Buffer.from(blob);
  const marker = buf.indexOf('NSString');
  if (marker < 0) return null;
  const plus = buf[marker + 12] === 0x2b ? marker + 12 : buf.indexOf(0x2b, marker + 8);
  if (plus < 0 || plus + 1 >= buf.length) return null;
  let pos = plus + 1;
  let len = buf[pos++];
  if (len === 0x81) {
    if (pos + 2 > buf.length) return null;
    len = buf.readUInt16LE(pos);
    pos += 2;
  } else if (len === 0x82) {
    if (pos + 4 > buf.length) return null;
    len = buf.readUInt32LE(pos);
    pos += 4;
  }
  return len <= MAX_TEXT_BYTES && pos + len <= buf.length ? buf.toString('utf8', pos, pos + len) : null;
}

// Both bounds are in the native date units, so SQLite can use a date index
// for each range. Normalize only the recent rows, before ordering mixed stores.
// Exclude embedded NULs that some Node SQLite versions truncate on read.
const RECENT = `
  SELECT m.text, CASE WHEN coalesce(octet_length(m.text), 0) = 0 THEN m.attributedBody END AS body,
         h.id AS sender, CASE WHEN m.date > 1000000000000 THEN (m.date + 500000) / 1000000
                              ELSE CAST(round(m.date * 1000) AS INTEGER) END AS received_ms
    FROM message m LEFT JOIN handle h ON h.ROWID = m.handle_id
   WHERE m.is_from_me = 0 AND (m.date BETWEEN ? AND 1000000000000 OR m.date >= ?)
     AND coalesce(octet_length(h.id), 0) <= 512
     AND coalesce(instr(h.id, char(0)), 0) = 0
     AND coalesce(octet_length(m.text), 0) <= ${MAX_TEXT_BYTES}
     AND (octet_length(m.text) > 0 OR coalesce(octet_length(m.attributedBody), 0) <= ${MAX_BODY_BYTES})
     AND coalesce(instr(m.text, char(0)), 0) = 0
   ORDER BY received_ms DESC, m.ROWID DESC LIMIT ?`;

// A server owns its read-only connection. Each completed SELECT releases its
// snapshot so the next request sees committed WAL changes.
export function createMessagesReader() {
  let connection, emptyWindow;
  function close() {
    clearTimeout(connection?.idle);
    connection?.db.close();
    connection = undefined;
    emptyWindow = undefined;
  }
  function read({ dbPath = defaultDbPath(), sinceMs = 0, limit = 30 } = {}) {
    if (sinceMs > Date.now()) return [];
    const cutoff = Math.ceil(Math.max(0, sinceMs || 0)) - APPLE_EPOCH_MS;
    const roundedNs = BigInt(cutoff) * 1_000_000n - 500_000n;
    const nsCutoff = roundedNs > 1_000_000_000_000n ? roundedNs : 1_000_000_000_001n;
    try {
      // Preserve reopen-per-read behavior if access changes or Messages
      // replaces the database at the same path.
      fs.accessSync(dbPath, fs.constants.R_OK);
      const file = fs.statSync(dbPath, { bigint: true });
      if (!connection || connection.path !== dbPath || connection.dev !== file.dev || connection.ino !== file.ino) {
        close();
        const db = new DatabaseSync(dbPath, { readOnly: true });
        connection = { db, path: dbPath, dev: file.dev, ino: file.ino };
        connection.statement = db.prepare(RECENT);
        connection.versionQuery = db.prepare('PRAGMA data_version');
        connection.idle = setTimeout(close, 30_000).unref();
      }
      connection.idle.refresh();
      // Take the version before reading. A commit during either query makes
      // the remembered miss unusable on the next poll. No message is cached.
      const { data_version: version } = connection.versionQuery.get();
      if (emptyWindow?.version === version && cutoff >= emptyWindow.cutoff) return [];
      const rows = connection.statement.all((cutoff - 0.5) / 1000, nsCutoff, limit);
      emptyWindow = !rows.length && limit > 0 ? { version, cutoff } : undefined;
      return rows
        .map(row => ({
          source: 'messages',
          from: row.sender || 'unknown',
          text: row.text || textFromAttributedBody(row.body) || '',
          receivedAt: row.received_ms + APPLE_EPOCH_MS,
        }))
        .filter(row => row.text);
    } catch (error) {
      close();
      throw error;
    }
  }
  return { read, close };
}

// Standalone reads have no resources to dispose.
export function recentMessages(options) {
  const reader = createMessagesReader();
  try { return reader.read(options); } finally { reader.close(); }
}
