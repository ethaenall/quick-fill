import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { gunzipSync } from 'node:zlib';

export function writeNativeNotices(root, folder, target, out) {
  fs.copyFileSync(path.join(root, 'LICENSE'), path.join(out, 'LICENSE'));
  fs.writeFileSync(path.join(out, 'RUST-LICENSES.html'), gunzipSync(fs.readFileSync(path.join(root, 'licenses/rust-1.98.1.html.gz'))));
  const metadata = JSON.parse(
    execFileSync('cargo', ['metadata', '--locked', '--filter-platform', target, '--format-version', '1'], {
      cwd: folder,
      maxBuffer: 16 * 1024 * 1024,
      encoding: 'utf8',
    })
  );
  const notices = metadata.packages
    .filter((p) => p.source)
    .map((p) => {
      if (!p.license) throw Error('Missing license declaration for ' + p.name);
      const dir = path.dirname(p.manifest_path);
      const files = fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((f) => f.isFile() && /^(licen[cs]e|copying|copyright|notice)/i.test(f.name));
      if (!files.length) throw Error('Missing license notice for ' + p.name);
      return [
        p.name + ' ' + p.version + ' (' + p.license + ')',
        ...files.map((f) => fs.readFileSync(path.join(dir, f.name), 'utf8')),
      ].join('\n');
    });
  fs.writeFileSync(path.join(out, 'THIRD-PARTY.txt'), notices.join('\n\n'));
}
