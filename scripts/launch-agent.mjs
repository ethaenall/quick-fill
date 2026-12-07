import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../native/launch-socket.c', import.meta.url));
const xml = value => String(value).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const string = value => '<string>' + xml(value) + '</string>';

export function buildSocketAddon(node, home) {
  const include = [node, process.execPath].map(exe => path.resolve(path.dirname(exe), '../include/node'))
    .find(dir => fs.existsSync(path.join(dir, 'node_api.h')));
  if (!include) throw new Error('Install Node with its include/node headers to build the on-demand login helper.');
  const temp = fs.mkdtempSync(path.join(home, '.build-'));
  try {
    const addon = path.join(temp, 'launch-socket.node');
    const arch = execFileSync(node, ['-p', 'process.arch'], { encoding: 'utf8' }).trim();
    execFileSync('xcrun', ['clang', '-arch', arch === 'arm64' ? 'arm64' : 'x86_64',
      '-O2', '-Wall', '-Wextra', '-bundle', '-undefined', 'dynamic_lookup', '-I', include, source, '-o', addon]);
    fs.chmodSync(addon, 0o700);
    fs.renameSync(addon, path.join(home, 'launch-socket.node'));
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}

export function agentPlist({ node, script, home, port, label, env = {} }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Expected a numeric helper port from 1 to 65535.');
  const argv = [node, '--no-warnings', script, '--launchd'];
  const environment = Object.entries({ ...env, AUTOFILL_HOME: home }).map(([k, v]) => '<key>' + xml(k) + '</key>' + string(v));
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key>${string(label)}
  <key>StandardErrorPath</key>${string(path.join(home, 'helper.log'))}
  <key>ProgramArguments</key><array>${argv.map(string).join('')}</array>
  <key>EnvironmentVariables</key><dict>${environment.join('')}</dict>
  <key>Sockets</key><dict><key>QuickFill</key><dict>
    <key>SockFamily</key><string>IPv4</string>
    <key>SockNodeName</key><string>127.0.0.1</string>
    <key>SockServiceName</key>${string(port)}
  </dict></dict>
</dict></plist>`;
}
