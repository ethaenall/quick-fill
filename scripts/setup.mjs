#!/usr/bin/env node
// Per-user Mac installation. Build dependencies are resolved by Cargo; privacy grants are managed by macOS.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { agentPlist, buildSocketAddon } from './launch-agent.mjs';
import '../extension/channel.js';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = process.env.AUTOFILL_HOME || path.join(os.homedir(), '.safari-autofill');
const label = 'com.ethan.quickfill.helper';
const plist = path.join(os.homedir(), 'Library/LaunchAgents', label + '.plist');
const domain = `gui/${process.getuid?.()}`;
const args = new Set(process.argv.slice(2));
const run = (cmd, argv, options = {}) => {
  const r = spawnSync(cmd, argv, { cwd: root, stdio: 'inherit', ...options });
  if (r.error || r.status !== 0) throw new Error(`${path.basename(cmd)} failed. Check the message above.`);
  return r;
};
function helperNode() {
  if (process.env.QUICKFILL_NODE) return fs.realpathSync(process.env.QUICKFILL_NODE);
  return fs.realpathSync(process.execPath);
}
async function health(details = false) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
    if (cfg.channelVersion !== 1) return null;
    const r = await QuickFillChannel.request({ helperUrl: QuickFillChannel.address(cfg.port), token: cfg.channelKey },
      details ? '/settings/health' : '/ready', { signal: AbortSignal.timeout(2500) });
    if (!r.ok) return null;
    const data = await r.json();
    return data.mailboxProtocol === 3 ? { cfg, data } : null;
  } catch { return null; }
}
function checkVersion(node) {
  const r = spawnSync(node, ['-p', 'process.versions.node'], { encoding: 'utf8' });
  const [major, minor] = String(r.stdout || '').trim().split('.').map(Number);
  if (r.status !== 0 || !(major > 22 || major === 22 && minor >= 13)) throw new Error('Quick Fill needs Node 22.13 or newer. Install a current Node LTS from nodejs.org.');
}
async function doctor() {
  const node = helperNode(), h = await health(true);
  console.log(`Platform: ${process.platform}\nNode for settings: ${node}\nCheckout: ${root}\nLogin helper: ${fs.existsSync(plist) ? 'installed' : 'not installed'}\nHelper connection: ${h ? 'ready · ' + (h.data.version || 'older build') : 'unavailable; run npm run setup'}\nSafari extension: enable Quick Fill in Safari → Settings → Extensions`);
  if (h) {
    if (h.data.onDemand) console.log('Runs on demand. This check wakes the helper temporarily.');
    const modelStatus = h.data.localModel?.status;
    const model = modelStatus === 'configured' ? `${h.data.llm} configured with a pinned certificate (server connection is checked on use)`
      : modelStatus === 'needs_authenticated_setup' ? 'paused until you configure an HTTPS loopback server and its certificate (see docs/INSTALLATION.md)'
      : !modelStatus && h.data.llm ? 'update the helper with npm run setup' : 'off (optional)';
    console.log(`Message codes: ${h.data.sources.messages ? 'enabled; grant Full Disk Access only to Quick Fill Mailbox.app' : 'off'}\nApple Mail: ${h.data.sources.mail ? 'enabled' : 'off (optional)'}\nGmail: check the signed mailbox status in Safari settings\nLocal model: ${model}`);
    console.log(`Local diagnostics storage: ${h.data.diagnostics?.storageHealthy === false ? 'needs attention' : 'ready'}`);
  }
  console.log('Form filling works without the helper or mailbox permissions. Run npm run pair if the extension is not connected.');
}
async function pair() {
  const h = await health();
  if (!h) throw new Error('Helper is not running. Run npm run setup first.');
  console.log('In Safari, enable Quick Fill. Open its toolbar > Settings & profile > Connect helper.');
  console.log('In the file picker press Shift-Command-G and choose ' + path.join(home, 'config.json'));
  console.log('Only select this private file in Quick Fill settings. Keep it off websites and out of chat.');
}
const mailboxLabel = 'com.ethan.quickfill.mailbox';
const mailboxApp = path.join(os.homedir(), 'Applications/Quick Fill Mailbox.app');
const mailboxPlist = path.join(path.dirname(plist), mailboxLabel + '.plist');
const products = path.join(root, 'xcode/build/Build/Products/Debug');
const systemSafariApp = '/Applications/Quick Fill.app';
const userSafariApp = path.join(os.homedir(), 'Applications/Quick Fill.app');
function verifyMailbox(app, safariApp) {
  const expectedVersion = JSON.parse(fs.readFileSync(path.join(root, 'package.json'))).version;
  const version = target => run('/usr/bin/plutil', [
    '-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', path.join(target, 'Contents/Info.plist'),
  ], { encoding: 'utf8', stdio: 'pipe' }).stdout.trim();
  if (![app, safariApp].every(target => fs.existsSync(target) && version(target) === expectedVersion) ||
      !fs.existsSync(path.join(app, 'Contents/embedded.provisionprofile'))) {
    throw new Error('Install the current signed Quick Fill apps with npm run setup.');
  }
  const extension = path.join(safariApp, 'Contents/PlugIns/Quick Fill Extension.appex');
  const requirement = id => `anchor apple generic and identifier "${id}" and !(entitlement["com.apple.security.get-task-allow"] exists)`;
  run('/usr/bin/codesign', ['--verify', '--strict', '-R=' + requirement('com.ethan.quickfill.Extension'), extension]);
  const info = run('/usr/bin/codesign', ['-dv', extension], { encoding: 'utf8', stdio: 'pipe' }).stderr;
  const team = /^TeamIdentifier=([A-Z0-9]{10})$/m.exec(info)?.[1];
  if (!team) throw new Error('The installed Safari extension has no verified signing team.');
  const rule = requirement(mailboxLabel) + ` and certificate leaf[subject.OU] = "${team}"`;
  run('/usr/bin/codesign', ['--verify', '--strict', '-R=' + rule, app]);
  // Checks OS authorization for this specific app before retiring an old grant.
  run(path.join(app,'Contents/MacOS/QuickFillMailbox'), ['--check-gmail-protection'], {timeout:10000});
}
function installApps() {
  const built = path.join(products,'Quick Fill.app');
  let target = userSafariApp;
  try { fs.accessSync(systemSafariApp, fs.constants.W_OK); target = systemSafariApp; } catch {}
  fs.mkdirSync(path.dirname(mailboxApp), {recursive:true});
  const replace = (src,dst,id) => run(process.execPath,['scripts/install-mac-app.mjs',src,dst,id]);
  replace(path.join(products,'Quick Fill Mailbox.app'),mailboxApp,mailboxLabel);
  spawnSync('pkill',['-x','Quick Fill']);
  replace(built,target,'com.ethan.quickfill');
  spawnSync('pluginkit',['-r',path.join(built,'Contents/PlugIns/Quick Fill Extension.appex')]);
  run('pluginkit',['-a',path.join(target,'Contents/PlugIns/Quick Fill Extension.appex')]);
  return target;
}
async function registerMailbox() {
  if (!fs.existsSync(mailboxApp)) throw new Error('Install both signed apps with npm run setup first.');
  run('codesign', ['--verify', '--strict', mailboxApp]);
  const destination = path.join(mailboxApp, 'Contents/MacOS/QuickFillMailbox');
  const props = { Label: mailboxLabel, ProgramArguments: [destination], MachServices: { [mailboxLabel]: true } };
  fs.mkdirSync(path.dirname(plist), { recursive: true });
  const staging = fs.mkdtempSync(path.join(path.dirname(plist), '.quickfill-'));
  try {
    const file = path.join(staging, 'mailbox.plist');
    fs.writeFileSync(file, JSON.stringify(props), { mode: 0o600 });
    run('plutil', ['-convert', 'xml1', file]);
    fs.renameSync(file, mailboxPlist);
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
  spawnSync('launchctl', ['bootout', domain + '/' + mailboxLabel], { stdio: 'ignore' });
  for (let i = 0; i < 15; i++) {
    if (spawnSync('launchctl', ['bootstrap', domain, mailboxPlist]).status === 0) return;
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  throw new Error('Quick Fill Mailbox could not register. Run setup again.');
}
async function installHelper() {
  const node = helperNode(); checkVersion(node);
  const { loadConfig } = await import('../helper/server.mjs');
  const cfg = loadConfig();
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  fs.chmodSync(home, 0o700);
  const log = path.join(home, 'helper.log');
  const fd = fs.openSync(log, 'a', 0o600); fs.closeSync(fd); fs.chmodSync(log, 0o600);
  const content = agentPlist({ label, home, node, port: cfg.port, script: path.join(root, 'helper/server.mjs') });
  buildSocketAddon(node, home);
  fs.mkdirSync(path.dirname(plist), { recursive: true });
  const temp = plist + '.tmp';
  fs.writeFileSync(temp, content, { mode: 0o600 });
  run('plutil', ['-lint', temp]);
  fs.renameSync(temp, plist);
  const remove = () => spawnSync('launchctl', ['bootout', `${domain}/${label}`], { stdio: 'ignore' });
  async function register() {
    // bootout may return before launchd has released the name and port.
    for (let i = 0; i < 15; i++) {
      if (spawnSync('launchctl', ['bootstrap', domain, plist], { encoding: 'utf8' }).status === 0) return;
      await new Promise(resolve => setTimeout(resolve, 300));
    }
    throw new Error('Could not register the login helper. Check the port and retry setup.');
  }
  remove();
  try {
    await register();
    for (let i = 0; i < 5; i++) {
      if ((await health())?.data.onDemand) {
        console.log('Login helper installed. It wakes on demand and exits when idle.');
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    throw new Error('The updated settings helper did not answer. Quit any manually running old Quick Fill helper, then rerun setup.');
  } catch (error) {
    remove();
    fs.rmSync(plist, { force: true });
    throw error;
  }
}
try {
  const allowed = new Set(['--doctor', '--pair', '--helper-only', '--uninstall', '--help']);
  if ([...args].some(arg => !allowed.has(arg)) || args.size > 1) throw new Error('Usage: npm run setup -- [--doctor | --pair | --helper-only | --uninstall | --help]');
  if (args.has('--help')) console.log('npm run setup: build and install Quick Fill, start the login helper, then show the Safari pairing instructions. Requires macOS, Node 22.13+, Rust, Xcode and an Apple development signing identity. npm run doctor checks status; npm run pair shows how to reconnect; npm run uninstall removes the login helper and keeps private data.');
  else if (args.has('--doctor')) await doctor();
  else {
    if (process.platform !== 'darwin') throw new Error('Quick Fill installation requires macOS and Safari. Tests can run on other platforms.');
    checkVersion(helperNode());
    if (args.has('--uninstall')) {
      spawnSync('launchctl', ['bootout', `${domain}/${label}`], { stdio: 'ignore' });
      spawnSync('launchctl', ['bootout', domain + '/' + mailboxLabel], { stdio: 'ignore' });
      fs.rmSync(mailboxPlist, { force: true });
      fs.rmSync(plist, { force: true });
      fs.rmSync(path.join(home, 'launch-socket.node'), { force: true });
      console.log('Login helper removed. Disable Quick Fill in Safari and move both Quick Fill apps to Trash to finish. Your private settings and logs were kept in ~/.safari-autofill.');
    } else if (args.has('--pair')) await pair();
    else {
      let target;
      if (!args.has('--helper-only')) {
        run('zsh', ['scripts/build.sh']);
        verifyMailbox(path.join(products, 'Quick Fill Mailbox.app'), path.join(products, 'Quick Fill.app'));
        target = installApps();
      }
      verifyMailbox(mailboxApp, target || (fs.existsSync(systemSafariApp) ? systemSafariApp : userSafariApp));
      await installHelper();
      spawnSync('launchctl', ['bootout', domain + '/' + mailboxLabel], {stdio:'ignore'});
      // Only this signed companion may retire Quick Fill's legacy Keychain service.
      run(path.join(mailboxApp,'Contents/MacOS/QuickFillMailbox'), ['--retire-legacy-gmail']);
      run(path.join(mailboxApp,'Contents/MacOS/QuickFillMailbox'), ['--check-legacy-gmail']);
      await registerMailbox();
      if (target) run('open',['-g',target]);
      if (!args.has('--helper-only')) await pair();
    }
  }
} catch (error) { console.error(error.message); process.exitCode = 1; }
