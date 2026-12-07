// A unique, temporary launchd job, unrelated to the installed login helper.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { buildSocketAddon, agentPlist } from '../../scripts/launch-agent.mjs';

export async function unusedPort() {
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  return port;
}

export function testAgent({ home, script, port, env }) {
  const node = process.execPath;
  const domain = 'gui/' + process.getuid(), label = 'com.ethan.quickfill.test.' + randomUUID();
  const job = domain + '/' + label, plist = path.join(home, 'job.plist');
  const ctl = (...args) => execFileSync('launchctl', args, { encoding: 'utf8' });
  buildSocketAddon(node, home);
  fs.writeFileSync(plist, agentPlist({ node, script, home, port, label, env }));
  ctl('bootstrap', domain, plist);
  const stop = () => {
    process.off('exit', stop);
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
    ctl('bootout', job);
  };
  const cancel = () => process.exit(130);
  process.once('exit', stop);
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  return { pid: () => Number(/^\s*pid = (\d+)/m.exec(ctl('print', job))?.[1]) || 0, stop };
}
