// Produce a single offline HTML file. No dependency install, extension or
// separate web server is required to open the finished file.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
const root = new URL('../', import.meta.url);
const read = path => fs.readFileSync(new URL(path, root), 'utf8').replaceAll('\r\n','\n');
export function demo() {
  const script = ['extension/shared.js','helper/lib/otp.mjs','docs/demo/flow.js'].map(read).join('\n');
  if (/<\/script/i.test(script)) throw Error('Unsafe inline script delimiter');
  const hash = createHash('sha256').update(script).digest('base64');
  const icon = fs.readFileSync(new URL('extension/icons/icon-96.png',root)).toString('base64');
  const license = read('LICENSE').replaceAll('&', '&amp;').replaceAll('<', '&lt;');
  return read('docs/demo/page.html').replace('ICON_DATA', icon)
    .replace('LICENSE_TEXT', () => license)
    .replace('SCRIPT_HASH', hash).replace('DEMO_SCRIPT', () => script);
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  fs.mkdirSync(new URL('build/',root), {recursive:true});
  const file = new URL('build/Quick-Fill-demo.html',root);
  fs.writeFileSync(file,demo());
  console.log('Open ' + fileURLToPath(file));
}
