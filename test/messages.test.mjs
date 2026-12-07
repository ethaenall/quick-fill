import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createMessagesReader, recentMessages, textFromAttributedBody } from '../helper/lib/messages.mjs';

const epoch = 978307200000;
const ns = ms => BigInt(ms - epoch) * 1_000_000n;
function store(file) {
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE handle(id TEXT);
    CREATE TABLE message(text TEXT, attributedBody BLOB, date INTEGER, is_from_me INTEGER, handle_id INTEGER);
    CREATE INDEX by_date ON message(date);`);
  return db;
}

test('Messages orders mixed timestamp units before limiting and honors the millisecond cutoff', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-dates-'));
  const dbPath = path.join(dir, 'store');
  const db = store(dbPath);
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const start = Math.floor(Date.now() / 1000) * 1000 - 5000;
  const put = db.prepare('INSERT INTO message(text,date,is_from_me) VALUES(?,?,?)');
  put.run('excluded', ns(start) - 500_001n, 0);
  put.run('boundary', ns(start) - 500_000n, 0);
  put.run('modern', ns(start + 100), 0);
  put.run('legacy', (start + 1000 - epoch) / 1000, 0);
  put.run('outgoing', ns(start + 2000), 1);
  const read = limit => recentMessages({ dbPath, sinceMs: start, limit }).map(m => [m.text, m.receivedAt]);
  assert.deepEqual(read(30), [['legacy', start + 1000], ['modern', start + 100], ['boundary', start]]);
  assert.deepEqual(read(1), [['legacy', start + 1000]]);
});

test('an empty WAL lookup sees later commits and a wider time window', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-wal-'));
  const dbPath = path.join(dir, 'store');
  const db = store(dbPath);
  db.exec('PRAGMA journal_mode=WAL');
  const reader = createMessagesReader();
  t.after(() => { reader.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const now = Date.now() - 1000;
  const put = db.prepare('INSERT INTO message(text,date,is_from_me) VALUES(?,?,0)');
  const read = (sinceMs, limit = 30) => reader.read({ dbPath, sinceMs, limit }).map(m => m.text);
  put.run('previous', ns(now - 2000));
  assert.deepEqual(read(now), []);
  assert.deepEqual(read(now + 1), []);
  assert.deepEqual(read(now - 3000, 0), []);
  assert.deepEqual(read(now - 3000), ['previous']);
  assert.deepEqual(read(now), []);
  db.exec('BEGIN');
  put.run('fresh', ns(now));
  assert.deepEqual(read(now), []);
  db.exec('COMMIT');
  assert.deepEqual(read(now), ['fresh']);
});

test('reader follows a replaced database and recovers after a missing path', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-replace-'));
  const dbPath = path.join(dir, 'store');
  const reader = createMessagesReader();
  t.after(() => { reader.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const read = () => reader.read({ dbPath, sinceMs: Date.now() - 60_000 }).map(m => m.text);
  store(dbPath).close();
  assert.deepEqual(read(), []);
  const next = store(dbPath + '.new');
  next.prepare('INSERT INTO message(text,date,is_from_me) VALUES(?,?,0)').run('replacement', ns(Date.now()));
  next.close();
  fs.renameSync(dbPath + '.new', dbPath);
  assert.deepEqual(read(), ['replacement']);
  fs.renameSync(dbPath, dbPath + '.moved');
  assert.throws(read);
  fs.renameSync(dbPath + '.moved', dbPath);
  assert.deepEqual(read(), ['replacement']);
});

test('truncated attributed strings do not interrupt reads of other messages', () => {
  for (const bytes of [[0x81], [0x82, 4, 0], [4, 65]]) {
    assert.equal(textFromAttributedBody(Buffer.concat([Buffer.from('NSString+'), Buffer.from(bytes)])), null);
  }
});

test('Messages rejects oversized text, senders and blobs before limiting results', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-messages-size-'));
  const dbPath = path.join(dir, 'store');
  const db = store(dbPath);
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  db.prepare('INSERT INTO handle VALUES (?)').run('a'.repeat(513));
  const put = db.prepare('INSERT INTO message VALUES (?, ?, ?, 0, ?)');
  const time = ns(Date.now() - 1000);
  const blob = Buffer.concat([Buffer.from('NSString+\x05hello'), Buffer.alloc(65536)]);
  put.run('Code 482913', blob, time, null); // plain text makes the blob unnecessary
  put.run('Code 551177 ' + 'é'.repeat(8192), null, time, null);
  put.run(null, blob, time, null);
  put.run('Code 123456', null, time, 1);
  put.run('Code 901234\0\n@login.fixture.edu #901234', null, time, null);
  assert.equal(textFromAttributedBody(blob), null);
  assert.deepEqual(recentMessages({ dbPath, limit: 1 }).map(row => row.text), ['Code 482913']);
});
