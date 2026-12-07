// Measure dedicated installed processes only. Never open a mailbox or an empty code field.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8' });
const seconds = Number(process.argv[2] || 180);
if (!Number.isInteger(seconds) || seconds < 30 || seconds > 3600) throw new Error('Expected 30–3600 seconds');
const foreground = process.argv.includes('--foreground');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-idle-'));
const sample = path.join(dir, 'sample');
const route = '/' + randomUUID();
const samples = [];
let url, version, visible, lastReport, widget;
const server = http.createServer((req, res) => {
  const safari = /Version\/([\d.]+).* Safari\//.exec(req.headers['user-agent'] || '');
  if (!safari || req.headers.host !== new URL(url).host) return res.writeHead(403).end();
  if (req.url === route && req.method === 'GET') {
    version = safari[1];
    res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    res.end(`<!doctype html><meta charset="utf-8"><title>Quick Fill idle benchmark</title>
      <h1>Measuring idle memory</h1><p>This local check takes ${seconds} seconds. Leave the field empty.</p>
      <label>Test field <input type="password" autocomplete="new-password"></label>
      <script>
        function report() {
          const widget = [...document.documentElement.children].some(el =>
            el.tagName === 'DIV' && el.style.zIndex === '2147483647' && el.style.position === 'fixed');
          fetch(location.href + '/' + Number(!document.hidden) + Number(widget), {method:'POST'}).catch(() => clearInterval(timer));
        }
        const timer = setInterval(report, 1000);
        document.addEventListener('visibilitychange', report);
        report();
      </script>`);
  } else if (req.method === 'POST' && req.headers.origin === new URL(url).origin &&
      req.url.startsWith(route + '/') && /^[01]{2}$/.test(req.url.slice(route.length + 1))) {
    visible = req.url.at(-2) === '1';
    widget = req.url.at(-1) === '1';
    lastReport = Date.now();
    res.writeHead(204).end();
  } else res.writeHead(404).end();
});

function measure() {
  const job = run('launchctl', ['print', 'gui/' + process.getuid() + '/com.ethan.quickfill.helper']);
  const pid = Number(/^\s*pid = (\d+)/m.exec(job)?.[1]);
  const groups = { helper: pid ? [pid] : [], extension: [], other: [] };
  for (const app of run('lsappinfo', ['list']).split(/(?=^ *\d+\) ")/m)) {
    const name = /^ *\d+\) "(Quick Fill[^"]*)"/.exec(app)?.[1];
    if (!name) continue;
    const id = Number(/\bpid = (\d+)/.exec(app)?.[1]);
    groups[name === 'Quick Fill Web Extension' ? 'extension' : 'other'].push(id);
  }
  if (groups.other.length) throw new Error('Close the Quick Fill setup app and native prompts before sampling');
  const footprint = ids => ids.length ? run(sample, ids.map(String)).trim().split('\n')
    .reduce((sum, row) => sum + Number(row.split(' ')[1]), 0) : 0;
  return { visible, widget, lastReportMs: Date.now() - lastReport, extensions: groups.extension.length,
    helper: footprint(groups.helper), extension: footprint(groups.extension) };
}

try {
  run('xcrun', ['clang', '-O2', 'test/memory/sample.c', '-o', sample]);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = 'http://127.0.0.1:' + server.address().port + route;
  run('open', [...(foreground ? [] : ['-g']), '-b', 'com.apple.Safari', url]);
  for (let n = 0; !widget && n < 40; n++) await sleep(1000);
  if (!widget) throw new Error('Safari must allow Quick Fill on 127.0.0.1 and offer new passwords.');
  const started = performance.now();
  for (let n = 0; n < seconds; n++) {
    await sleep(Math.max(0, started + n * 1000 - performance.now()));
    let row;
    try { row = measure(); } catch { row = measure(); } // Process may have exited mid-sample.
    samples.push({ ms: Math.round(performance.now() - started), ...row });
    if (n % 30 === 0) console.error(n, row);
  }
  console.log(JSON.stringify({ version, macOS: run('sw_vers', ['-productVersion']).trim(),
    cpu: os.cpus()[0].model, units: 'physical footprint in bytes', samples }));
} finally {
  if (url) {
    try { run('osascript', ['-e', 'tell application "Safari" to close (every tab of every window whose URL is "' + url + '")']); } catch {}
  }
  server.closeAllConnections();
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
