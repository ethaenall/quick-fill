// Test the exact HTML offered by the README, with the browser offline.
import { chromium, webkit } from 'playwright';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { demo } from '../scripts/build-demo.mjs';

const zip = 'docs/media/Quick-Fill-demo.zip';
const unzip = flag => execFileSync('unzip', [flag, zip], {encoding:'utf8'});
assert.equal(unzip('-Z1').trim(), 'Quick-Fill-demo.html');
const html = unzip('-p');
assert.ok(html === demo(), 'Refresh the offline demo ZIP as described in CONTRIBUTING.md');
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'qf-demo-'));
const file = path.join(dir, 'demo.html');
fs.writeFileSync(file, html);
try {
  for (const [engine, width] of [[chromium,1024], [webkit,320]]) {
    const browser = await engine.launch();
    try {
      const p = await browser.newPage({ viewport:{width,height:850}, reducedMotion:'reduce' });
      const requests = [];
      p.on('request', r => { if (/^https?:/.test(r.url())) requests.push(r.url()); });
      await p.context().setOffline(true);
      await p.goto(pathToFileURL(file).href);
      const value = () => p.evaluate(() => new FormData(document.querySelector('form')).getAll('code').join(''));
      const button = name => p.getByRole('button',{name,exact:true});
      for (const [sample,code] of [['Six digits','047281'], ['Mixed case','k4M2xB'], ['Temporary PIN','054917328']]) {
        await button(sample).click();
        await button('Approve fill').waitFor();
        assert.equal(await value(),'');
        await button('Approve fill').click();
        await p.locator('[data-step=done]').waitFor();
        assert.equal(await value(),code);
        assert.ok(await p.evaluate(() => document.body.scrollWidth <= innerWidth));
      }
      await button('Applicant ID').click();
      await p.getByText('No code',{exact:true}).waitFor();
      assert.equal(await value(),'');
      assert.equal(await button('Approve fill').count(),0);
      await button('Six digits').click();
      await button('Cancel').click();
      assert.equal(await value(),'');
      await button('Replay').click();
      await button('Approve fill').click();
      await p.locator('[data-step=done]').waitFor();
      assert.equal(await value(),'047281');
      await p.getByText('Test your own synthetic message', { exact: true }).click();
      assert.match(await p.locator('#customResult').textContent(), /Prompt for approval.*12345678/);
      await p.locator('#customText').fill('Ihr Bestätigungscode lautet 482910.');
      assert.match(await p.locator('#customResult').textContent(), /Prompt for approval.*482910/);
      await p.locator('#customTrusted').fill('');
      assert.match(await p.locator('#customResult').textContent(), /Private review only.*482910/);
      assert.ok(await p.evaluate(() => document.body.scrollWidth <= innerWidth));
      assert.deepEqual(requests,[]);
      console.log(engine.name(), 'offline demo passed');
    } finally { await browser.close(); }
  }
} finally { fs.rmSync(dir,{recursive:true,force:true}); }
