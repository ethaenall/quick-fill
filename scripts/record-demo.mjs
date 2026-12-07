// Optional asset build. Requires Playwright Chromium and the WebP CLI tools.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { demo } from './build-demo.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-record-'));
const file = path.join(dir, 'sample.html');
fs.writeFileSync(file, demo());
const browser = await chromium.launch();
try {
  for (const [width, scale, suffix] of [[1056, 1.6, ''], [406, 2.5, '-small']]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: scale });
    await page.addInitScript(() => {
      const delay = window.setTimeout;
      // Drive the two demo timers and CSS animations explicitly for stable captures.
      window.setTimeout = (fn, ms, ...args) => {
        if (ms === 1100 || ms === 460) { window.advance = fn; return 0; }
        return delay(fn, ms, ...args);
      };
    });
    await page.goto(pathToFileURL(file).href);
    await page.addStyleTag({ content: `
      :root,body { background:transparent }
      #secondary { visibility:hidden; position:absolute }
      #go { transition:none }
      #seal { margin-bottom:16px }
      @media(max-width:700px) {
        aside { height:88px; flex-direction:row }
        #seal { margin:0 12px 0 0; width:48px }
        #verdict { padding-inline:3px }
        form { padding-block:19px }
      }` });
    const args = [];
    const snap = async duration => {
      const frame = path.join(dir, String(args.length) + '.png');
      await page.locator('#stage').screenshot({ path: frame, omitBackground:true });
      args.push('-lossless','-d',String(duration),frame);
    };
    async function sequence(action, frames, hold) {
      await page.evaluate(action => {
        if (action === 'start') document.querySelector('nav button').click();
        if (action === 'advance') window.advance();
        if (action === 'press') document.querySelector('#go').click();
        window.anims = document.querySelector('#stage').getAnimations({ subtree:true });
        for (const a of window.anims) { a.pause(); a.currentTime = 0; }
      }, action);
      for (let i = 1; i <= frames; i++) {
        await page.evaluate(t => window.anims.forEach(a => { a.currentTime = t; }), i * 50);
        await snap(i === frames ? hold : 50);
      }
    }
    await sequence('start', 9, 720);
    await sequence('advance', 8, 1010);
    await page.evaluate(() => { document.querySelector('#go').style.transform = 'scale(.955)'; });
    await snap(155);
    await sequence('press', 10, 80);
    await sequence('advance', 11, 1950);
    if (await page.locator('#verdict').textContent() !== 'Code filled') throw Error('No fill');
    execFileSync('img2webp',['-loop','2','-min_size','-o','docs/media/fill'+suffix+'.webp',...args]);
    execFileSync('cwebp',['-quiet','-lossless',args.at(-1),'-o','docs/media/filled'+suffix+'.webp']);
    await page.close();
  }
} finally {
  await browser.close();
  fs.rmSync(dir, {recursive:true, force:true});
}
