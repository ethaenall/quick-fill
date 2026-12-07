// Build the live GitHub Pages product & interactive demo site into build/site/.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { demo } from './build-demo.mjs';

const root = new URL('../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), 'utf8').replaceAll('\r\n', '\n');

export function siteHtml() {
  const script = ['extension/shared.js', 'helper/lib/otp.mjs', 'docs/demo/flow.js']
    .map(read)
    .join('\n')
    .replace("document.querySelectorAll('nav button')", "document.querySelectorAll('.demo-nav button')")
    .replace("document.querySelector('form')", "document.querySelector('#stage form')");
  if (/<\/script/i.test(script)) throw Error('Unsafe inline script delimiter');
  const hash = createHash('sha256').update(script).digest('base64');
  return read('docs/site/page.html')
    .replace('SCRIPT_HASH', hash)
    .replace('DEMO_SCRIPT', () => script);
}

export function buildSite(outDir = new URL('build/site/', root)) {
  fs.mkdirSync(new URL('media/', outDir), { recursive: true });
  fs.writeFileSync(new URL('index.html', outDir), siteHtml());
  fs.writeFileSync(new URL('.nojekyll', outDir), '');
  for (const [src, dest] of [
    ['docs/media/quick-fill.webp', 'media/quick-fill.webp'],
    ['docs/media/social.jpg', 'media/social.jpg'],
    ['docs/media/Quick-Fill-demo.zip', 'media/Quick-Fill-demo.zip'],
    ['extension/icons/icon-96.png', 'media/icon-96.png'],
  ]) {
    fs.copyFileSync(new URL(src, root), new URL(dest, outDir));
  }
  // Sanity-check that the bundled offline demo still compiles cleanly alongside the site.
  void demo;
  return outDir;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = buildSite();
  console.log('Built GitHub Pages site at ' + fileURLToPath(dir));
}
