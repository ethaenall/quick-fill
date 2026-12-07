// Publisher inputs never come from extension messages or the Windows user's environment.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

export const version = '0.7.2';
const idPattern = /^[a-p]{32}$/;
const googleId = /^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,227}\.apps\.googleusercontent\.com$/;
const parameter = /^[a-zA-Z0-9._-]{8,256}$/;
const guid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export function publisher(env) {
  const chrome = env.QUICKFILL_CHROME_STORE_ID || '';
  const edge = env.QUICKFILL_EDGE_STORE_ID || '';
  if (![chrome, edge].every(id => idPattern.test(id)))
    throw Error('Set QUICKFILL_CHROME_STORE_ID and QUICKFILL_EDGE_STORE_ID to the publisher listing IDs.');
  const ms = env.QUICKFILL_MICROSOFT_CLIENT_ID || '';
  if (ms && !guid.test(ms)) throw Error('Invalid QUICKFILL_MICROSOFT_CLIENT_ID.');
  const origins = [...new Set([chrome, edge])].map(id => 'chrome-extension://' + id + '/');
  const native = { QF_STORE_ORIGINS: origins.join(' ') };
  if (ms) native.QF_MICROSOFT_DESKTOP_ID = ms;
  if (env.QUICKFILL_GOOGLE_DESKTOP_CLIENT_FILE) {
    let google;
    try {
      const data = JSON.parse(fs.readFileSync(env.QUICKFILL_GOOGLE_DESKTOP_CLIENT_FILE, 'utf8'));
      if (!data.web) google = data.installed;
    } catch { /* Report the setting name only. */ }
    if (!googleId.test(google?.client_id || '') || !parameter.test(google?.client_secret || ''))
      throw Error('Set QUICKFILL_GOOGLE_DESKTOP_CLIENT_FILE to a Google Desktop app registration.');
    native.QF_GOOGLE_DESKTOP_ID = google.client_id;
    native.QF_GOOGLE_DESKTOP_PARAMETER = google.client_secret;
  }
  return { chrome, edge, origins, native };
}

export function storeZip(dir, extension) {
  fs.mkdirSync(dir, {recursive: true});
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'quickfill-store-'));
  const archive = path.resolve(dir, 'Quick-Fill-Extension.zip');
  const temporary = fs.mkdtempSync(path.join(dir, '.archive-'));
  const output = path.resolve(temporary, 'extension.zip');
  try {
    extension(stage, { store: true });
    // bsdtar ships with Windows and macOS. Info-ZIP is used on Linux.
    if (process.platform === 'linux') execFileSync('zip', ['-qr', output, '.'], { cwd: stage });
    else execFileSync('tar', ['-a', '-cf', output, ...fs.readdirSync(stage).sort()], { cwd: stage });
    fs.renameSync(output, archive);
  } finally {
    fs.rmSync(stage, {recursive:true, force:true});
    fs.rmSync(temporary, {recursive:true, force:true});
  }
  return archive;
}

export function installer(root, payload, config, destination, signed) {
  const windows = process.platform === 'win32';
  const nsis = windows ? path.join(process.env['ProgramFiles(x86)'], 'NSIS', 'makensis.exe') : 'makensis';
  const prefix = windows ? '/D' : '-D';
  execFileSync(nsis, Object.entries({ PAYLOAD: payload + path.sep, OUTPUT: destination,
    CHROME_ID: config.chrome, EDGE_ID: config.edge, VERSION: version,
    ...(signed ? { SIGN_NODE: process.execPath, SIGN_SCRIPT: path.join(root, 'scripts/sign-windows.mjs') } : {}),
  }).map(([key,value]) => prefix + key + '=' + value).concat(path.join(root, 'windows/installer.nsi')),
  { stdio: 'inherit' });
}
