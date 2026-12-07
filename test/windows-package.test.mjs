import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { publisher } from '../scripts/windows-package.mjs';
import { signingSettings } from '../scripts/sign-windows.mjs';

test('public Windows packages require an explicit publisher and HTTPS timestamp service', () => {
  const env = {QUICKFILL_WINDOWS_CERT_SHA1:'a'.repeat(40), QUICKFILL_WINDOWS_TIMESTAMP_URL:'https://tsa.example.test/stamp'};
  assert.equal(signingSettings(env).timestamp, env.QUICKFILL_WINDOWS_TIMESTAMP_URL);
  for (const value of ['', 'http://tsa.example.test', 'https://user@tsa.example.test']) {
    assert.throws(() => signingSettings({...env, QUICKFILL_WINDOWS_TIMESTAMP_URL:value}));
  }
  assert.throws(() => signingSettings({...env, QUICKFILL_WINDOWS_CERT_SHA1:''}));
});

test('classic Outlook packaging only requires store IDs; optional desktop clients are validated', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-publisher-'));
  try {
    const file = path.join(dir, 'synthetic.json');
    const google = {client_id:'fixture.apps.googleusercontent.com', client_secret:'synthetic-desktop-parameter'};
    const env = {QUICKFILL_CHROME_STORE_ID:'a'.repeat(32), QUICKFILL_EDGE_STORE_ID:'b'.repeat(32),
      QUICKFILL_GOOGLE_DESKTOP_CLIENT_FILE:file, QUICKFILL_MICROSOFT_CLIENT_ID:'00000000-0000-4000-8000-000000000001'};
    fs.writeFileSync(file, JSON.stringify({installed:google}));
    const settings = publisher(env);
    assert.deepEqual(settings.origins, ['a','b'].map(c => 'chrome-extension://' + c.repeat(32) + '/'));
    for (const key of ['QUICKFILL_CHROME_STORE_ID', 'QUICKFILL_EDGE_STORE_ID'])
      assert.throws(() => publisher({...env,[key]:''}));
    const local = publisher({...env, QUICKFILL_MICROSOFT_CLIENT_ID:'', QUICKFILL_GOOGLE_DESKTOP_CLIENT_FILE:''});
    assert.deepEqual(local.native,{QF_STORE_ORIGINS:settings.origins.join(' ')});
    assert.throws(() => publisher({...env,QUICKFILL_MICROSOFT_CLIENT_ID:'invalid'}));
    assert.throws(() => publisher({...env, QUICKFILL_CHROME_STORE_ID:'*'}));
    for (const invalid of [{web:google},{installed:{...google,client_id:'other.invalid'}},{installed:{...google,client_secret:''}}]) {
      fs.writeFileSync(file,JSON.stringify(invalid));
      assert.throws(() => publisher(env), error => !error.message.includes(google.client_secret));
    }
  } finally {
    fs.rmSync(dir,{recursive:true,force:true});
  }
});
