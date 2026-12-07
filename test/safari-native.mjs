// Launch the installed Safari, without WebDriver or browser permission changes.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { cases } from './safari/fixtures.mjs';

if (process.platform !== 'darwin') throw new Error('The native Safari test requires macOS.');
const packaged = process.argv.includes('--build-fixture');
const systemApp = '/Applications/Quick Fill.app';
const app = process.env.QUICKFILL_APP || (packaged ? path.resolve('xcode/build/Build/Products/Debug/Quick Fill.app') : fs.existsSync(systemApp) ? systemApp : path.join(os.homedir(), 'Applications/Quick Fill.app'));
execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
const resources = path.join(app, 'Contents/PlugIns/Quick Fill Extension.appex/Contents/Resources');
const source = new URL('../extension/', import.meta.url);
function verifyFiles(dir, relative = '') {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const name = relative + entry.name;
    if (entry.isDirectory()) verifyFiles(new URL(entry.name + '/', dir), name + '/');
    else assert.ok(fs.readFileSync(new URL(name, source)).equals(fs.readFileSync(path.join(resources, name))),
      'Installed extension differs from checkout: ' + name);
  }
}
verifyFiles(source);
console.log('PASS ' + (packaged ? 'Built' : 'Installed') + ' Safari signature and extension resource comparison');
execFileSync('zsh', ['test/mac/run.sh']);
const engine = path.resolve('build/mailbox-tests/fixture');
const prefix = '/' + randomUUID() + '/';
const files = new Map([
  ['', ['text/html', 'page.html']], ['page.js', ['text/javascript', 'page.js']],
  ['fixtures.mjs', ['text/javascript', 'fixtures.mjs']], ['popup-fixture.js', ['text/javascript', 'popup-fixture.js']],
]);
let site, timer;
try {
  const completed = Promise.withResolvers();
  const sessions = new Map();
  let index = 0, origin, safariVersion;
  site = http.createServer(async (req, res) => {
    const send = (type, body, status = 200) => {
      res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
        'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; form-action 'none'; base-uri 'none'" });
      res.end(body);
    };
    try {
      if (req.headers.host !== new URL(origin).host || !req.url.startsWith(prefix)) return send('text/plain', '', 404);
      const ua = req.headers['user-agent'] || '';
      const match = ua.match(/Version\/([\d.]+).* Safari\//);
      if (!match || /Chrome|Chromium|Firefox|Edg\//.test(ua)) return send('text/plain', 'Use native Safari.', 403);
      const route = req.url.slice(prefix.length);
      const challenge = /^challenge\/(\d+)\/(submit|account)$/.exec(route);
      if (challenge) {
        const caseIndex = Number(challenge[1]);
        if (caseIndex >= index) return send('text/plain', '', 404);
        const cookiePath = prefix + 'challenge/' + caseIndex + '/';
        const cookieOptions = '; Path=' + cookiePath + '; HttpOnly; SameSite=Strict';
        if (req.method === 'POST' && challenge[2] === 'submit' && req.headers.origin === origin) {
          let body = '';
          for await (const chunk of req) {
            body += chunk;
            if (body.length > 128) return send('text/plain', '', 413);
          }
          const submitted = [...new URLSearchParams(body).values()].join('');
          if (!cases[caseIndex].expected || submitted !== cases[caseIndex].expected) return send('text/plain', '', 403);
          const session = randomUUID();
          sessions.set(caseIndex, session);
          res.setHeader('set-cookie', 'qf_fixture=' + session + cookieOptions + '; Max-Age=60');
          return send('text/plain', 'Accepted');
        }
        if (req.method === 'GET' && challenge[2] === 'account') {
          const session = sessions.get(caseIndex);
          const cookies = (req.headers.cookie || '').split(/;\s*/);
          if (!session || !cookies.includes('qf_fixture=' + session)) return send('text/plain', '', 403);
          sessions.delete(caseIndex);
          res.setHeader('set-cookie', 'qf_fixture=' + cookieOptions + '; Max-Age=0');
          return send('text/plain', 'Signed in');
        }
        return send('text/plain', '', 403);
      }
      if (req.method === 'GET') {
        if (!route && !safariVersion) {
          safariVersion = match[1];
          console.log('Safari ' + safariVersion + ' loaded the verification page');
        }
        if (route === 'page.js') {
          return send('text/javascript', 'const verifyInstalled = ' + !packaged + ';\n' + fs.readFileSync(new URL('./safari/page.js',import.meta.url),'utf8'));
        }
        if (files.has(route)) {
          const [type, name] = files.get(route);
          return send(type, fs.readFileSync(new URL('./safari/' + name, import.meta.url)));
        }
        if (route === 'toolbar') {
          const html = fs.readFileSync(path.join(resources, 'popup.html'), 'utf8');
          return send('text/html', html.replace('<script src="setup.js">', '<script src="popup-fixture.js"></script><script src="setup.js">'));
        }
        if (route === 'setup.js') return send('text/javascript', fs.readFileSync(path.join(resources,'setup.js')));
        if (route === 'popup.js') return send('text/javascript', fs.readFileSync(path.join(resources, 'popup.js')));
        if (route === 'form') return send('text/html', '<!doctype html><meta charset=utf-8><title>Local verification code</title><form></form><script src="shared.js"></script>');
        if (route === 'shared.js') return send('text/javascript', fs.readFileSync(path.join(resources, 'shared.js')));
      }
      if (req.method !== 'POST' || req.headers.origin !== origin) return send('text/plain', '', 403);
      if (route === 'lookup/' + index && index < cases.length) {
        const fixture = cases[index++];
        const now = Date.now();
        // Mail automation delivers rendered plain text. These fixtures contain
        // simple markup; the actual Mail app is never contacted by this test.
        const rows = fixture.mail ? [{
          source:'mail', senderAddress:fixture.mail.sender, receivedAt:now-1000,
          text: fixture.mail.subject + '\n' + fixture.mail.body.replace(/<[^>]*>/g,'').replaceAll('&nbsp;', ' '),
        }] : fixture.messages.map((text,i)=>({source:'messages',receivedAt:now-1000+i,text}));
        const host = fixture.host || 'firgrove.test';
        const run = approved => JSON.parse(execFileSync(engine,['--fixture'],{input:JSON.stringify({rows,host,approved})}));
        assert.equal(run(false).code, undefined, 'denied approval released a value');
        const result = run(true);
        assert.deepEqual(result.errors || [], []);
        if (fixture.mail && fixture.expected) {
          assert.equal(result.source, 'mail');
          assert.equal(result.autoFill, false, 'unrecognized hosts must require review');
          assert.equal(result.brandMatch, true);
          assert.equal(result.promptFill, !!fixture.mail.sender, 'only the synthetic school mailbox can offer instant unlock');
        }
        return send('application/json', JSON.stringify({ found: result.found, code: result.code, autoFill: result.autoFill }));
      }
      if (route === 'results') {
        let body = '';
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 12000) return send('text/plain', '', 413);
        }
        const results = JSON.parse(body);
        send('text/plain', 'Received');
        completed.resolve(results);
        return;
      }
      send('text/plain', '', 404);
    } catch (error) {
      if (!res.headersSent) send('text/plain', 'Fixture error', 500);
      completed.reject(error);
    }
  }).listen(0, '127.0.0.1');
  await once(site, 'listening');
  origin = 'http://127.0.0.1:' + site.address().port;
  execFileSync('/usr/bin/open', ['-g', '-b', 'com.apple.Safari', origin + prefix]);
  timer = setTimeout(() => completed.reject(new Error('No complete report from native Safari within 60 seconds')), 60000);
  const results = await completed.promise;
  for (const row of results) console.log((row.pass === true ? 'PASS ' : 'FAIL ') + row.name);
  assert.deepEqual(results.map(row => row.name), [...cases.map(c => c.title), ...(!packaged ? ['Installed extension displays its widget on this site',
    'Installed extension preserves an existing code on the page'] : []), 'Toolbar projects time savings from synthetic fill counts',
    'Toolbar offers manual recovery for an unfamiliar form']);
  assert.equal(index, cases.length);
  if (!results.every(row => row.pass === true)) process.exitCode = 1;
  else {
    // Remove only this run's disposable tab. Leave any failed report visible.
    try {
      execFileSync('/usr/bin/osascript', ['-e',
        'tell application "Safari" to close (every tab of every window whose URL is "' + origin + prefix + '")']);
    } catch {}
  }
} finally {
  clearTimeout(timer);
  if (site) {
    site.closeAllConnections();
    await new Promise(resolve=>site.close(resolve));
  }
}
