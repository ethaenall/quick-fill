import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
let checked = 0;
for (const directory of ['extension', 'helper', 'scripts', 'test', 'windows']) {
  for (const file of fs.readdirSync(path.join(root, directory), { recursive: true })) {
    if (!/\.(?:mjs|js)$/.test(file)) continue;
    const result = spawnSync(process.execPath, ['--check', path.join(root, directory, file)], { stdio: 'inherit' });
    if (result.status !== 0) process.exit(result.status || 1);
    checked++;
  }
}
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'extension/manifest.json'), 'utf8'));
if (pkg.version !== manifest.version) throw new Error('Package and extension versions must match');
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
if (pkg.license !== 'AGPL-3.0-only' || lock.packages[''].license !== pkg.license ||
    ['windows', 'mail-text'].some(dir => !fs.readFileSync(path.join(root,'native',dir,'Cargo.toml'),'utf8').includes('license = "' + pkg.license + '"'))) {
  throw new Error('Quick Fill package license declarations differ');
}
const project = fs.readFileSync(path.join(root, 'xcode/Quick Fill/Quick Fill.xcodeproj/project.pbxproj'), 'utf8');
for (const file of fs.readdirSync(path.join(root, 'extension')).filter(file => /\.(js|html|css|txt|json)$/.test(file))) {
  if (!project.includes(`../../../extension/${file}`)) throw new Error(`Safari project is missing ${file}`);
}
console.log(`Checked ${checked} JavaScript files and project manifests.`);
