import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { publisher, installer, storeZip, version } from './windows-package.mjs';
import { writeNativeNotices } from './native-notices.mjs';
import { signingSettings, signWindowsFile } from './sign-windows.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const key = read('windows/public-key.txt').trim();
const id = createHash('sha256')
  .update(Buffer.from(key, 'base64'))
  .digest('hex')
  .slice(0, 32)
  .replace(/./g, (c) => String.fromCharCode(97 + parseInt(c, 16)));
export const origin = 'chrome-extension://' + id + '/';
if (origin !== read('windows/origin.txt').trim()) throw Error('Extension key and native host allowlist do not match');

export function extension(dir, { store = false } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const copy = (source, to) => fs.cpSync(path.join(root, source), path.join(dir, to), { recursive: true });
  for (const f of [
    'background.js',
    'shared.js',
    'content.js',
    'icons',
    'popup.html',
    'popup.js',
    'setup.js',
    'review.html',
    'review.js',
    'trusted.css',
  ])
    copy('extension/' + f, f);
  for (const f of ['options.html', 'options.js']) copy('windows/' + f, f);
  for (const f of ['windows/bridge.mjs', 'windows/match.mjs', 'helper/lib/otp.mjs']) copy(f, f);
  const manifest = JSON.parse(read('extension/manifest.json'));
  Object.assign(manifest, {
    key,
    name: 'Quick Fill for Windows',
    version,
    minimum_chrome_version: '123',
    description: 'Fill codes from Gmail or Outlook after approving the site with Windows Hello.',
    background: { service_worker: 'windows.mjs', type: 'module' },
    options_ui: { page: 'options.html', open_in_tab: true },
    content_scripts: [{ matches: ['https://*/*'], js: ['shared.js', 'content.js'], run_at: 'document_end' }],
    content_security_policy: {
      extension_pages:
        "default-src 'self'; connect-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    },
  });
  delete manifest.host_permissions;
  if (store) {
    delete manifest.key;
    copy('LICENSE', 'LICENSE.txt');
  }
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  fs.writeFileSync(
    path.join(dir, 'platform.mjs'),
    "import { bridge } from './windows/bridge.mjs';\nglobalThis.quickFillWindows = bridge(chrome);\n"
  );
  fs.writeFileSync(path.join(dir, 'windows.mjs'), "import './platform.mjs';\nimport './shared.js';\nimport './background.js';\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2];
  if (process.argv.length > 3 || ![undefined, '--installer', '--fixture-installer', '--store'].includes(mode)) throw Error('Unknown Windows build option');
  const release = path.resolve(process.env.QUICKFILL_WINDOWS_OUTPUT || path.join(root, 'build/windows-distribution'));
  if (mode === '--store') {
    console.log(storeZip(release, extension));
    process.exit(0);
  }
  const signed = mode === '--installer';
  if (signed) {
    if (process.platform !== 'win32') throw Error('The public installer requires a Windows signing machine.');
    signingSettings(process.env);
  }
  const config = signed || mode === '--fixture-installer' ? publisher(process.env) : null;
  const env = {...process.env};
  for (const key of ['QF_STORE_ORIGINS','QF_GOOGLE_DESKTOP_ID','QF_GOOGLE_DESKTOP_PARAMETER','QF_MICROSOFT_DESKTOP_ID'])
    delete env[key];
  Object.assign(env, config?.native);
  const folder = path.join(root, 'native/windows');
  const target = process.platform === 'win32' ? 'x86_64-pc-windows-msvc' : 'x86_64-pc-windows-gnu';
  // Panic locations can otherwise contain the builder's home and source paths.
  const flags = process.env.CARGO_ENCODED_RUSTFLAGS?.split('\x1f') ?? process.env.RUSTFLAGS?.split(/\s+/) ?? [];
  flags.push('--remap-path-prefix=' + os.homedir() + '=/home/build');
  if (process.env.CARGO_HOME) flags.push('--remap-path-prefix=' + process.env.CARGO_HOME + '=/cargo');
  flags.push('--remap-path-prefix=' + path.resolve(root) + '=/quickfill');
  if (config) fs.mkdirSync(release, { recursive: true });
  const stage = config ? fs.mkdtempSync(path.join(release, '.installer-')) : null;
  try {
    // Store IDs and provider settings are compiled into this executable.
    // A concurrent build must never substitute its differently configured host.
    const targetDir = stage ? path.join(stage, 'cargo') : path.join(folder, 'target');
    execFileSync('cargo', ['build', '--release', '--locked', '--target', target, '--target-dir', targetDir], {
      cwd: folder, stdio: 'inherit', env: { ...env, CARGO_ENCODED_RUSTFLAGS: flags.filter(Boolean).join('\x1f') }
    });
    const out = config ? path.join(stage, 'payload') : path.join(root, 'build/quickfill-windows');
    fs.mkdirSync(out, { recursive: true });
    if (!config) extension(path.join(out, 'extension'));
    fs.copyFileSync(
      path.join(targetDir, target, 'release', 'quickfill-host.exe'),
      path.join(out, 'quickfill-host.exe')
    );
    for (const script of config ? [] : ['install.cmd', 'uninstall.cmd']) {
      fs.writeFileSync(path.join(out, script), read('windows/' + script).replace(/\r?\n/g, '\r\n'));
    }
    fs.writeFileSync(
      path.join(out, 'com.ethan.quickfill.json'),
      JSON.stringify(
        {
          name: 'com.ethan.quickfill',
          description: 'Quick Fill for Windows',
          path: 'quickfill-host.exe',
          type: 'stdio',
          allowed_origins: config?.origins ?? [origin],
        },
        null,
        2
      )
    );
    writeNativeNotices(root, folder, target, out);
    fs.copyFileSync(path.join(root, 'docs/WINDOWS.md'), path.join(out, 'README.txt'));
    if (config) {
      if (signed) signWindowsFile(path.join(out, 'quickfill-host.exe'));
      const candidate = path.join(stage, 'setup.exe');
      installer(root, out, config, candidate, signed);
      if (signed) signWindowsFile(candidate);
      const destination = path.join(release, signed ? 'Quick-Fill-Setup.exe' : 'Quick-Fill-Fixture-Setup.exe');
      fs.renameSync(candidate, destination);
      console.log(destination);
    } else console.log('Development bundle:', out);
  } finally {
    if (stage) fs.rmSync(stage, {recursive:true, force:true});
  }
}
