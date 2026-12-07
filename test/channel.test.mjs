import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { localChannel } from '../helper/lib/channel.mjs';
import '../extension/channel.js';

async function listen(t, handle) {
  const server = http.createServer(handle).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return QuickFillChannel.address(server.address().port);
}
const token = randomBytes(32).toString('base64url');

test('sensitive paths and bodies stay encrypted, replays and unpaired clients fail', async t => {
  let count = 0, last;
  const receive = localChannel(token, (req, res, send) => {
    count++;
    send(200, {url:req.url, body:req.body});
  });
  const helperUrl = await listen(t, (req, res) => {
    const parts = [];
    req.on('data', chunk => parts.push(chunk));
    req.on('end', () => { last = {url:req.url, headers:req.headers, body:Buffer.concat(parts)}; });
    receive(req, res).catch(() => res.destroy());
  });
  const url = '/code?exclude=092371', body = 'synthetic credential';
  const result = await QuickFillChannel.request({helperUrl,token},url,{method:'POST',body});
  assert.deepEqual(await result.json(),{url,body});
  const packet = last;
  for (const value of [token, '092371', body]) {
    assert.ok(!packet.body.includes(value) && !JSON.stringify([packet.url,packet.headers]).includes(value));
  }
  assert.equal((await fetch(helperUrl+packet.url,{method:'POST',body:packet.body})).status,401);
  const next = Buffer.from(await (await fetch(helperUrl+'/challenge')).arrayBuffer()).toString('hex');
  assert.equal((await fetch(helperUrl+'/rpc/'+next,{method:'POST',body:packet.body})).status,401);
  assert.equal((await QuickFillChannel.request({helperUrl,token:'wrong'},url)).status,401);
  assert.equal((await fetch(helperUrl+'/challenge',{headers:{origin:'https://attacker.invalid'}})).status,403);
  for (const origin of ['webkit-extension://test', 'safari-web-extension://test']) {
    assert.equal((await fetch(helperUrl+'/challenge',{headers:{origin}})).status,200);
    assert.equal((await fetch(helperUrl+'/code',{headers:{origin}})).status,401);
  }
  assert.equal((await fetch(helperUrl+'/challenge',{headers:{origin:'webkit-extension://test@example.org'}})).status,403);
  assert.equal((await fetch(helperUrl+'/pair',{method:'POST',body:'{}'})).status,401);
  assert.equal((await fetch(helperUrl+url,{headers:{'x-autofill-token':token}})).status,401);
  assert.equal(count,1);
});

test('a modified or substituted encrypted reply fails authentication', async t => {
  const receive = localChannel(token, (_req, _res, send) => send(200, { ok: true }));
  let previous, mode = 'normal';
  const helperUrl = await listen(t, (req, res) => {
    if (req.method === 'POST') {
      const end = res.end.bind(res);
      res.end = packet => {
        if (mode === 'substitute') return end(previous);
        if (mode === 'modify') packet[packet.length - 1] ^= 1;
        else previous = packet;
        return end(packet);
      };
    }
    receive(req, res).catch(() => res.destroy());
  });
  const request = () => QuickFillChannel.request({ helperUrl, token }, '/health');
  assert.deepEqual(await (await request()).json(), { ok: true });
  for (mode of ['substitute', 'modify']) await assert.rejects(request(), { name: 'OperationError' });
});

test('impostor, redirects and nonliteral helper addresses cannot supply authenticated results', async t => {
  let hits=0;
  const other = await listen(t, (_req,res) => { hits++; res.end(); });
  const helperUrl = await listen(t, (req,res) => {
    if (req.url === '/challenge') return res.end(randomBytes(24));
    res.end(JSON.stringify({ok:true,token,autoFill:true}));
  });
  await assert.rejects(QuickFillChannel.request({helperUrl,token},'/health'));
  const redirect = await listen(t, (_req,res) => res.writeHead(307,{location:other}).end());
  for (const address of [redirect,other+'/path',other.replace('127.0.0.1','localhost'),other.replace('127.0.0.1','127.1')]) {
    await assert.rejects(QuickFillChannel.request({helperUrl:address,token},'/health'));
  }
  assert.equal(hits,0);
});
