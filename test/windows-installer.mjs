// Build only with synthetic public-client settings. On a disposable Windows CI
// account also install, query the real native host, and remove the same payload.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { origin } from '../scripts/build-windows.mjs';

const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-installer-'));
const chromeId = new URL(origin).hostname;
const edgeId = 'a'.repeat(32);
const args = [path.resolve('scripts/build-windows.mjs')];
const env = {...process.env, QUICKFILL_WINDOWS_OUTPUT: stage, QUICKFILL_CHROME_STORE_ID: chromeId,
  QUICKFILL_EDGE_STORE_ID: edgeId, QUICKFILL_MICROSOFT_CLIENT_ID: '00000000-0000-4000-8000-000000000001',
  QUICKFILL_GOOGLE_DESKTOP_CLIENT_FILE: path.join(stage, 'synthetic.json')};
const google = {client_id: 'fixture.apps.googleusercontent.com', client_secret:'synthetic-desktop-parameter'};

async function firstReply(exe, caller, action, fields = {}) {
  const child = spawn(exe, [caller], {windowsHide:true, timeout:5000, env:{...env, LOCALAPPDATA:stage}});
  const ended = once(child, 'close');
  const output = [];
  child.stdout.on('data', bytes => {
    output.push(bytes);
    const data = Buffer.concat(output);
    if (data.length >= 4 && data.length === 4 + data.readUInt32LE()) child.stdin.end();
  });
  child.stdin.on('error', e => { if (!['EPIPE','EOF'].includes(e.code)) throw e; });
  const data = Buffer.from(JSON.stringify({action, ...fields, profile:crypto.randomUUID(), id:'fixture'}));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(data.length);
  child.stdin.write(Buffer.concat([header, data]));
  assert.equal((await ended)[0], 0);
  const bytes = Buffer.concat(output);
  return bytes.length ? JSON.parse(bytes.subarray(4)) : null;
}

async function installedWindows(direct) {
  assert.equal(process.env.GITHUB_ACTIONS, 'true', 'installation test requires a disposable runner');
  const target = path.join(process.env.LOCALAPPDATA, 'Programs', 'Quick Fill');
  const keys = ['Google\\Chrome','Microsoft\\Edge'].map(browser =>
    'HKCU\\Software\\' + browser + '\\NativeMessagingHosts\\com.ethan.quickfill');
  const removeKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\QuickFill';
  const query = key => execFileSync('reg.exe', ['query', key, '/reg:64'], {encoding:'utf8',stdio:['ignore','pipe','ignore']});
  assert.ok(!fs.existsSync(target) && !fs.existsSync(path.join(process.env.LOCALAPPDATA, 'QuickFill', 'Connections')));
  for (const key of [...keys, removeKey]) assert.throws(() => query(key));
  try {
    execFileSync(path.join(stage, 'Quick-Fill-Fixture-Setup.exe'), ['/S'], {timeout:30000});
    for (const key of keys) assert.ok(query(key).toLowerCase().includes(path.join(target,'com.ethan.quickfill.json').toLowerCase()));
    assert.ok(query(removeKey).includes('Quick Fill'));
    const expected = [origin, 'chrome-extension://' + edgeId + '/'];
    const manifest = JSON.parse(fs.readFileSync(path.join(target,'com.ethan.quickfill.json')));
    assert.deepEqual(manifest.allowed_origins, expected);
    const host = path.join(target, manifest.path);
    for (const caller of expected) {
      const reply = await firstReply(host, caller, 'session.status');
      assert.deepEqual(reply.providers, direct ? ['classic','gmail','outlook'] : ['classic']);
      assert.equal(reply.connected, false);
    }
    assert.equal(await firstReply(host, 'chrome-extension://' + 'b'.repeat(32) + '/', 'session.status'), null);
    // Inspect the installed host's first reply, then close the pipe without visiting the provider.
    for (const [i, provider] of (direct ? ['gmail', 'outlook'] : []).entries()) {
      const reply = await firstReply(host, expected[i], 'session.connect', {provider});
      const consent = new URL(reply.url);
      assert.equal(consent.origin, i === 0 ? 'https://accounts.google.com' : 'https://login.microsoftonline.com');
      assert.equal(consent.searchParams.get('client_id'), i === 0 ? google.client_id : env.QUICKFILL_MICROSOFT_CLIENT_ID);
      assert.equal(consent.searchParams.get('code_challenge_method'), 'S256');
      assert.equal(consent.searchParams.has('client_secret'), false);
    }
    execFileSync(process.execPath, ['test/windows-extension.mjs','--native'], {stdio:'inherit'});
  } finally {
    const uninstaller = path.join(target, 'Uninstall.exe');
    if (fs.existsSync(uninstaller)) {
      // _?= runs in place so the test can wait for the actual uninstall to finish.
      execFileSync(uninstaller, ['/S','_?=' + target], {timeout:30000, windowsVerbatimArguments:true});
      fs.rmSync(uninstaller, {force:true});
      if (fs.existsSync(target) && !fs.readdirSync(target).length) fs.rmdirSync(target);
    }
  }
  for (const key of [...keys, removeKey]) assert.throws(() => query(key));
  assert.ok(!fs.existsSync(target));
}

try {
  fs.writeFileSync(env.QUICKFILL_GOOGLE_DESKTOP_CLIENT_FILE, JSON.stringify({installed:google}));
  execFileSync(process.execPath, [...args,'--store'], {env, stdio:'inherit'});
  const zip = path.join(stage,'Quick-Fill-Extension.zip');
  const linux = process.platform === 'linux';
  const entries = linux ? execFileSync('unzip', ['-Z1',zip]) : execFileSync('tar',['-tf',zip]);
  const list = entries.toString().split(/\r?\n/);
  assert.ok(list.includes('manifest.json') && list.includes('LICENSE.txt'));
  assert.ok(!list.some(name => /\.exe$|synthetic|\.cmd$|^\.\//.test(name)));
  const manifest = JSON.parse(linux ? execFileSync('unzip',['-p',zip,'manifest.json']) :
    execFileSync('tar',['-xOf',zip,'manifest.json']));
  assert.equal(manifest.key, undefined);
  assert.throws(() => execFileSync(process.execPath, [...args,'--installer'], {env:{...env, QUICKFILL_WINDOWS_CERT_SHA1:''}, stdio:'pipe'}));
  assert.equal(fs.existsSync(path.join(stage,'Quick-Fill-Setup.exe')), false);
  execFileSync(process.execPath, [...args,'--fixture-installer'], {env, stdio:'inherit'});
  assert.equal(fs.readFileSync(path.join(stage,'Quick-Fill-Fixture-Setup.exe')).toString('ascii',0,2),'MZ');
  if (process.platform === 'win32') await installedWindows(true);
  delete env.QUICKFILL_MICROSOFT_CLIENT_ID;
  delete env.QUICKFILL_GOOGLE_DESKTOP_CLIENT_FILE;
  execFileSync(process.execPath, [...args,'--fixture-installer'], {env, stdio:'inherit'});
  if (process.platform === 'win32') await installedWindows(false);
  console.log(process.platform === 'win32' ? 'PASS per-user installation, both allowed callers, browser connection and uninstall' :
    'PASS cross-built synthetic installer and store archive');
} finally {
  fs.rmSync(stage,{recursive:true,force:true,maxRetries:5});
}
