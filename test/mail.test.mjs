import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { textFromEmlx, readEmlx, recentMail, MAIL_LIMITS } from '../helper/lib/mail.mjs';
const emlx = msg => { const bytes = Buffer.from(msg); return bytes.length + '\n' + bytes.toString('latin1') + '\n<plist/>'; };
test('bounded Mail reader keeps ordinary plain, HTML, QP, base64 and multipart codes', () => {
  for (const msg of [
    'Content-Type: text/plain\r\n\r\nYour code is 482913. Café',
    'Content-Type: text/html\r\n\r\n<style>secret</style><p>Your code is <b>482913</b>&nbsp;&#38;</p>',
    'Content-Transfer-Encoding: base64\r\nContent-Type: text/plain\r\n\r\n' + Buffer.from('Your code is 482913').toString('base64'),
    'Content-Transfer-Encoding: quoted-printable\r\n\r\nYour code is =34=38=32=39=31=33',
    'Content-Type: multipart/alternative;\r\n boundary="abc"\r\n\r\n--abc\r\nContent-Type: text/plain\r\n\r\nYour code is 482913\r\n--abc--\r\n',
  ]) assert.match(textFromEmlx(emlx(msg)), /482913/);
});
test('Mail skips attachments, malformed byte prefixes and excessive bodies', () => {
  assert.equal(textFromEmlx(emlx('Content-Type: text/plain; name="attachment.txt"\n\n482913')), '');
  for (const raw of ['no length\n\n482913', '-1\n\n482913', '9999999999\n482913', '100\nabc']) assert.equal(textFromEmlx(raw), '');
  assert.equal(textFromEmlx(emlx('Content-Type: text/plain\n\n' + 'x'.repeat(MAIL_LIMITS.decoded + 1))), '');
});
test('deep, wide MIME and malformed HTML finish within bounded work', () => {
  let deep = 'Content-Type: text/plain\n\n482913';
  for (let i = 0; i < 100; i++) deep = `Content-Type: multipart/mixed; boundary="b${i}"\n\n--b${i}\n${deep}\n--b${i}--\n`;
  assert.equal(textFromEmlx(emlx(deep)), '');
  const wide = 'Content-Type: multipart/mixed; boundary="b"\n\n' + '--b\nContent-Type: text/plain\n\nx\n'.repeat(1000) + '--b--';
  assert.ok(textFromEmlx(emlx(wide)).length <= MAIL_LIMITS.parts * 2);
  const start = performance.now();
  textFromEmlx(emlx('Content-Type: text/html\n\n' + '<'.repeat(60_000)));
  assert.ok(performance.now() - start < 1000);
});
test('file reader bounds bytes and refreshes its bounded identity cache after changes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-mail-')); const file = path.join(dir, 'message.emlx');
  try {
    fs.writeFileSync(file, emlx('Content-Type: text/plain\n\nCode 482913'), 'latin1');
    assert.match(readEmlx(file), /482913/); assert.match(readEmlx(file), /482913/);
    fs.writeFileSync(file, emlx('Content-Type: text/plain\n\nCode 775533'), 'latin1'); assert.match(readEmlx(file), /775533/);
    fs.truncateSync(file, MAIL_LIMITS.fileBytes + 10); assert.equal(readEmlx(file), ''); assert.equal(readEmlx(file), '');
    fs.writeFileSync(file, emlx('Content-Type: text/plain\n\nCode 998877'), 'latin1'); assert.match(readEmlx(file), /998877/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('packaged HTML reader respects quotes, comments, raw text and Unicode in Apple Mail', () => {
  const body = `<style media="a>b">p{content:'hidden'}</style><!-- nested > hide -->
    <script>x < y</script><p title='a>b'>Café &#x1F512; &amp;lt; code <b>551177</b></p>`;
  const msg = 'Content-Type: text/html\r\n\r\n' + body;
  assert.equal(textFromEmlx(emlx(msg)).trim(), 'Café 🔒 &lt; code 551177');
});

test('an idle Mail body cache expires at the message age limit or after 30 seconds', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-mail-expiry-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'message.emlx');
  fs.writeFileSync(file, emlx('Content-Type: text/plain\n\nCode 551177'), 'latin1');
  const now = Date.now() + 3000;
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
  const reads = t.mock.method(fs, 'readSync');
  for (const ttl of [10, 30_000]) {
    const expiry = now + (ttl === 10 ? ttl : 60_000);
    const before = reads.mock.callCount();
    assert.equal(readEmlx(file, expiry), 'Code 551177');
    const after = reads.mock.callCount();
    assert.ok(after > before);
    assert.equal(readEmlx(file, expiry), 'Code 551177');
    assert.equal(reads.mock.callCount(), after);
    t.mock.timers.tick(ttl);
    // Rewinding the clock rules out lazy expiration on the next read.
    t.mock.timers.setTime(now);
  }
  const before = reads.mock.callCount();
  readEmlx(file);
  assert.ok(reads.mock.callCount() > before);
  t.mock.timers.tick(30_000);
});

test('Mail bounds indexed fields and prefers complete bodies to coded previews', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-envelope-'));
  const dbPath = path.join(root, 'MailData', 'Envelope Index');
  const bodies = path.join(root, 'fixture', 'INBOX.mbox', crypto.randomUUID(), 'Data', 'Messages');
  fs.mkdirSync(path.dirname(dbPath));
  fs.mkdirSync(bodies, { recursive: true });
  const db = new DatabaseSync(dbPath);
  t.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  db.exec([
    'CREATE TABLE addresses (address, comment)',
    'CREATE TABLE subjects (subject)',
    'CREATE TABLE summaries (summary)',
    'CREATE TABLE mailboxes (url)',
    'CREATE TABLE messages (date_received, deleted, sender, subject, summary, mailbox)',
    "INSERT INTO addresses VALUES ('login@fixture.edu', 'Your code is 551177')",
    "INSERT INTO subjects VALUES ('Verification code')",
    "INSERT INTO summaries VALUES ('Your code is 482913'), ('No verification requested.')",
    "INSERT INTO mailboxes VALUES ('imap://fixture/INBOX')",
  ].join(';'));
  db.prepare('INSERT INTO summaries VALUES (?)').run('é'.repeat(8193));
  db.prepare('INSERT INTO summaries VALUES (?)').run('Code 901234\0\n@login.fixture.edu #901234');
  db.prepare('INSERT INTO addresses VALUES (?, NULL)').run('a'.repeat(513));
  const put = db.prepare('INSERT INTO messages VALUES (?, 0, ?, 1, ?, 1)');
  const now = Math.floor(Date.now() / 1000) - 5;
  put.run(now, 1, 1);
  put.run(now + 1, 1, 2);
  for (let i = 0; i < 20; i++) put.run(now + 2, 1, 3);
  put.run(now + 3, 2, 1);
  put.run(now + 3, 1, 4);
  const full = path.join(bodies, '1.emlx');
  const partial = path.join(bodies, '1.partial.emlx');
  const body = 'Your code is 482913\n@login.fixture.edu #482913';
  const raw = emlx('Content-Type: text/plain\n\n' + body);
  const cut = raw.indexOf('@login');
  fs.writeFileSync(partial, raw.slice(0, cut), 'latin1');
  assert.equal(recentMail({ dbPath }).length, 1);
  fs.appendFileSync(partial, raw.slice(cut), 'latin1');
  assert.equal(recentMail({ dbPath })[1].text, 'Verification code\n' + body);
  fs.renameSync(partial, full);
  const rows = recentMail({ dbPath });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].senderAddress, 'login@fixture.edu');
  assert.equal(rows[0].mailPreview, true);
  assert.equal(rows[1].mailPreview, false);
  assert.equal(rows[0].from, 'Your code is 551177');
  assert.equal(rows[0].text, 'Verification code\nNo verification requested.');
  assert.equal(rows[1].text, 'Verification code\n' + body);
  fs.writeFileSync(full, emlx('Content-Type: text/plain\n\nYour code is 482913\n' + 'x'.repeat(MAIL_LIMITS.output) + '\n@login.fixture.edu #482913'), 'latin1');
  assert.equal(recentMail({ dbPath }).length, 1);
});
