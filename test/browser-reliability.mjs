// Real DOM regression checks in isolated headless browsers. All traffic and codes
// are synthetic; no user's Safari tabs, mailbox, helper or counters are touched.
import fs from 'node:fs';
import { extractCode } from '../helper/lib/otp.mjs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium, webkit } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const scripts = ['shared.js', 'content.js'].map(name => fs.readFileSync(process.env.QUICKFILL_EXTENSION_DIR ? process.env.QUICKFILL_EXTENSION_DIR + '/' + name : new URL('../extension/' + name, import.meta.url), 'utf8'));
const failures = [], results = [];
const input = '<input id="otp" autocomplete="one-time-code" maxlength="6">';
const code = { ok: true, found: true, code: '482913', source: 'messages', brandMatch: true, autoFill: true };
const profileForm = '<form><label>First name<input id="first" autocomplete="given-name"></label><label>Last name<input id="last" autocomplete="family-name"></label><label>Email<input id="email" type="email"></label></form>';
async function setup(browser, html = input, options = {}) {
  const context = await browser.newContext();
  await context.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body>' + html + '</body></html>' }));
  const page = await context.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto('https://github.com/quickfill-test');
  await page.evaluate(options => {
    const original = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (config) { return original.call(this, { ...config, mode: 'open' }); };
    window.__reviews = {}; window.__calls = []; window.__pending = []; window.__stats = []; window.__events = [];
    window.__settings = { autoOtp: true, useLocalModel: false, disabledHosts: [], profileMode: options.profileMode || 'off', autoSensitive: !!options.sensitive, passwordButton:true };
    if (!options.legacy) window.__settings.profileOrigins = options.profileOrigins || [location.origin];
    window.__profile = { firstName:'Ada', lastName:'Lovelace', email:'ada@example.com', country:'United States', username:'synthetic-user' };
    window.browser = {
      runtime: {
        id: 'test-extension',
        onMessage: { addListener(fn) { window.__message = fn; } },
        async sendMessage(m) {
          window.__calls.push(m);
          if (m.type === 'getSettings') {
            if(options.startupFailure&&!window.__startupFailed){window.__startupFailed=true;throw new Error('Synthetic background startup');}
            return window.__settings;
          }
          if (m.type === 'stat') { window.__stats.push(m); return; }
          if (m.type === 'telemetry') { window.__events.push(m); return; }
          if (m.type === 'requestProfile') {
            const reviewId = 'profile-' + m.snapshotId; window.__reviews[reviewId] = { ...m, kind: 'profile' }; return { ok: true, reviewId };
          }
          if (m.type === 'autoProfile' || m.type === 'redeemProfile') {
            const t = window.__reviews[m.reviewId];
            const fields = m.type === 'autoProfile' ? m.fields : t?.approved && t.fields;
            if (!fields) return { ok: false };
            return { ok: true, values: fields.map(field => ({ index: field.index, value: window.AF.valueFor(field.label, window.__profile, {}, field) })) };
          }
          if (m.type === 'openReview') { window.__openedReview = m.reviewId; return { ok: true }; }
          if (m.type === 'getCode') {
            if (options.offline && window.__pending.length === 0) { window.__pending.push(null); return { ok: false, reason: 'helper-offline' }; }
            return new Promise(resolve => window.__pending.push(r => {
              if (r.found && r.autoFill !== true) {
                const reviewId = 'code-' + m.snapshotId; window.__reviews[reviewId] = { ...m, ...r, kind: 'code' };
                resolve({ ok: true, found: true, reviewId, source: r.source });
              } else resolve(r);
            }));
          }
        },
      },
    };
  }, options);
  for (const content of scripts) await page.addScriptTag({ content });
  return { page, context, errors };
}
const requested = page => page.waitForFunction(() => window.__pending.length > 0, null, { timeout: 1600 });
const fill = async page => { await requested(page); await page.evaluate(code => window.__pending.findLast(x => typeof x === 'function')(code), code); };
const filled = page => page.waitForFunction(() => document.querySelector('#otp')?.value === '482913', null, { timeout: 2000 });

// This matrix tests DOM compatibility with a mock broker. The separate extension
// suite tests the real browser message boundary and closed-root clickjacking.
async function approveReview(page) {
  await page.waitForFunction(() => !!window.__openedReview);
  return page.evaluate(async () => {
    const reviewId = window.__openedReview; window.__openedReview = null;
    const t = window.__reviews[reviewId];
    t.approved = true;
    return await window.__message({ type: 'commitReview', reviewId, snapshotId: t.snapshotId, documentId: t.documentId, kind: t.kind, code: t.code, source: t.source, origin: location.origin }, { id: 'test-extension' });
  });
}
const cases = {
  'case-sensitive login code reaches the field intact': async browser => {
    const fixture = await setup(browser);
    const candidate = extractCode('GitHub: your login code is k4M2xB.');
    if (candidate?.confidence !== 'rule') throw new Error('Expected an explicit login code');
    await fixture.page.waitForFunction(() => window.__pending.length > 0);
    await fixture.page.evaluate(result => window.__pending[0](result), { ...code, code: candidate.code });
    await fixture.page.waitForFunction(() => document.querySelector('#otp').value === 'k4M2xB');
    return fixture;
  },
  'single input': async b => { const f = await setup(b); await fill(f.page); await filled(f.page); return f; },
  'automatic fill preserves a value restored on focus': async browser => {
    const f = await setup(browser);
    await requested(f.page);
    await f.page.locator('#otp').evaluate(el => {
      el.onfocus = () => { el.value = '943810'; };
    });
    await fill(f.page);
    await f.page.waitForFunction(() => window.__events.some(e => e.event === 'fill' && ['failed', 'cancelled'].includes(e.outcome)), null, { timeout: 2000 });
    if (await f.page.locator('#otp').inputValue() !== '943810') throw new Error('Replaced a value restored by the site');
    return f;
  },
  'automatic fill stops when focus repurposes the field': async browser => {
    const f = await setup(browser);
    await requested(f.page);
    await f.page.locator('#otp').evaluate(el => {
      el.onfocus = () => { el.autocomplete = 'postal-code'; };
    });
    await fill(f.page);
    await f.page.waitForFunction(() => window.__events.some(e => e.event === 'fill' && ['failed', 'cancelled'].includes(e.outcome)), null, { timeout: 2000 });
    if (await f.page.locator('#otp').inputValue() !== '') throw new Error('Filled a repurposed field');
    return f;
  },
  'manual fetch finds mail while automatic lookup is waiting': async browser => {
    const f = await setup(browser, '<label>Email Verification Code<input name="answer"></label>');
    await requested(f.page);
    await f.page.evaluate(() => window.__message({ type: 'getCodeNow' }, { id: 'test-extension' }));
    await f.page.waitForFunction(() => window.__pending.length === 2);
    await f.page.evaluate(() => {
      window.__pending[1]({ ok: true, found: true, source: 'mail', autoFill: false, code: '041593' });
    });
    await approveReview(f.page);
    if (await f.page.locator('[name=answer]').inputValue() !== '041593') throw new Error('Approved email code did not reach the field');
    return f;
  },
  'temporary extension startup failure recovers': async b => { const f=await setup(b,input,{startupFailure:true});await fill(f.page);await filled(f.page);return f; },
  'fill status stays visible on a scrolling page': async browser => {
    const f = await setup(browser, '<main style="padding:800px 0">' + input + '</main>');
    await f.page.evaluate(() => window.scrollTo(0, 640));
    await fill(f.page);
    await filled(f.page);
    const visible = () => {
      const rect = document.querySelector('html > div')?.getBoundingClientRect();
      return rect && Math.abs(innerHeight - rect.bottom - 16) <= 1;
    };
    await f.page.waitForFunction(visible, null, { timeout: 1000 });
    await f.page.evaluate(() => window.scrollTo(0, 0));
    await f.page.waitForFunction(visible, null, { timeout: 1000 });
    return f;
  },
  'split six digits': async b => {
    const f = await setup(b, '<div>' + Array.from({length:6}, (_, i) => `<input id="d${i}" maxlength="1" inputmode="numeric" style="width:30px">`).join('') + '</div>');
    await fill(f.page); await f.page.waitForFunction(() => [...document.querySelectorAll('input')].map(e => e.value).join('') === '482913'); return f;
  },
  'split boxes receive no more code keys after focus or keydown changes the target': async b => {
    const f = await setup(b, '<div>' + '<input maxlength="1" style="width:30px">'.repeat(6) + '</div>');
    await requested(f.page);
    await f.page.evaluate(() => {
      const first = document.querySelector('input');
      window.__keys = [];
      for (const type of ['keydown', 'keypress', 'keyup']) first.addEventListener(type, e => window.__keys.push(e.type));
      first.onfocus = () => { first.autocomplete = 'postal-code'; };
    });
    await fill(f.page);
    await f.page.waitForFunction(() => window.__events.some(e => e.event === 'fill' && e.outcome === 'failed'));
    await f.page.evaluate(() => {
      if (window.__keys.length) throw new Error('Code key sent to a repurposed field');
      const boxes = Array.from(document.querySelectorAll('input'));
      boxes[0].onfocus = null;
      boxes[0].onkeydown = () => { boxes[0].disabled = true; };
      if (AF.fillOtp(boxes, '482913') || window.__keys.join() !== 'keydown') throw new Error('Events continued after invalidation');
    });
    return f;
  },
  'late inserted field': async b => { const f = await setup(b, '<main></main>'); await f.page.evaluate(input => document.querySelector('main').innerHTML = input, input); await fill(f.page); await filled(f.page); return f; },
  'hidden field revealed': async b => { const f = await setup(b, '<div id="wrapper" style="display:none">'+input+'</div>'); await f.page.waitForTimeout(100); await f.page.locator('#wrapper').evaluate(el => el.style.display = 'block'); await fill(f.page); await filled(f.page); return f; },
  'disabled field enabled': async b => { const f = await setup(b, input.replace('<input', '<input disabled')); await f.page.waitForTimeout(100); await f.page.locator('#otp').evaluate(el => el.disabled = false); await fill(f.page); await filled(f.page); return f; },
  'existing field gains OTP attributes': async b => { const f = await setup(b, '<input id="plain">'); await f.page.waitForTimeout(100); await f.page.locator('#plain').evaluate(el => { el.id = 'otp'; el.autocomplete = 'one-time-code'; el.maxLength = 6; }); await fill(f.page); await filled(f.page); return f; },
  'late shadow-root input': async b => {
    const f = await setup(b, '<div id="component"></div>'); await f.page.waitForTimeout(100);
    await f.page.evaluate(input => document.querySelector('#component').attachShadow({mode:'open'}).innerHTML = input, input);
    await fill(f.page); await f.page.waitForFunction(() => document.querySelector('#component').shadowRoot.querySelector('input').value === '482913', null, {timeout:2000}); return f;
  },
  'temporary helper outage recovers': async b => { const f = await setup(b, input, { offline:true }); await f.page.waitForFunction(() => window.__pending.length >= 2, null, {timeout:5000}); await fill(f.page); await filled(f.page); return f; },
  'replacement starts a fresh lookup promptly': async b => {
    const f = await setup(b); await requested(f.page); await f.page.locator('#otp').evaluate(el => { const replacement=el.cloneNode(); el.replaceWith(replacement); });
    await f.page.waitForFunction(() => window.__pending.length >= 2, null, {timeout:1600});
    await f.page.evaluate(code => window.__pending[1](code), code); await filled(f.page); return f;
  },
  'existing user code is preserved': async b => { const f = await setup(b, input.replace('<input','<input value="998877"')); await f.page.waitForTimeout(250); await f.page.evaluate(code => window.__pending[0]?.(code), code); await f.page.waitForTimeout(100); if(await f.page.locator('#otp').inputValue()!=='998877') throw new Error('overwrote an existing code'); return f; },
  'cleared code box rearms without another focus': async b => {
    const f = await setup(b); await fill(f.page); await filled(f.page);
    await f.page.locator('#otp').evaluate(el => { el.value=''; el.dispatchEvent(new InputEvent('input', {bubbles:true})); });
    await f.page.waitForFunction(() => window.__pending.length >= 2, null, {timeout:2000});
    await f.page.evaluate(code => window.__pending[1]({...code,code:'775533'}), code);
    await f.page.waitForFunction(() => document.querySelector('#otp').value==='775533'); return f;
  },
  'resend replaces a stale confirmation': async b => {
    const f=await setup(b,input+'<button id="resend">Resend code</button>');await requested(f.page);
    const review = f.page.getByRole('button', { name: 'Review code', exact: true });
    await review.click();
    await f.page.evaluate(code => window.__pending.at(-1)({ ...code, autoFill: false }), code);
    await f.page.waitForFunction(() => !!window.__openedReview);
    await f.page.locator('#resend').click();
    if ((await approveReview(f.page)).ok) throw new Error('Resend kept the old approval');
    await review.click();
    await f.page.evaluate(code => window.__pending.at(-1)({ ...code, code: '775533', autoFill: false }), code);
    await approveReview(f.page);
    await f.page.waitForFunction(()=>document.querySelector('#otp').value==='775533');return f;
  },
  'promo code is not treated as OTP': async b => { const f = await setup(b, '<input name="promo_code" placeholder="Promo code">'); await f.page.waitForTimeout(250); if(await f.page.evaluate(() => window.__pending.length)) throw new Error('promo field requested a code'); return f; },
  'profile fills from explicit button': async b => {
    const f=await setup(b,profileForm,{profileMode:'chip'});
    await f.page.getByRole('button',{name:'Review my info',exact:true}).click();await approveReview(f.page);
    await f.page.waitForFunction(()=>document.querySelector('#first').value==='Ada'&&document.querySelector('#email').value==='ada@example.com');return f;
  },
  'popup fill command opens review before filling profile fields': async b => {
    const f=await setup(b,profileForm,{profileMode:'chip'});
    const result=await f.page.evaluate(()=>window.__message({type:'fillNow'},{id:'test-extension'}));
    if(!result?.ok||await f.page.locator('#email').inputValue()!=='')throw new Error('manual fill bypassed review');await approveReview(f.page);if(await f.page.locator('#email').inputValue()!=='ada@example.com')throw new Error('approved fill failed');return f;
  },
  'filled profile fields do not block the OTP fill shortcut': async b => {
    const f=await setup(b,profileForm.replace('id="first"','id="first" value="Ada"').replace('id="last"','id="last" value="Lovelace"').replace('id="email"','id="email" value="ada@example.com"')+input,{profileMode:'chip'});
    const r=await f.page.evaluate(()=>window.__message({type:'fillNow'},{id:'test-extension'}));
    if(!r?.ok) throw new Error('populated profile blocked OTP request'); await fill(f.page);await filled(f.page);return f;
  },
  'login form offers profile fill without touching its password': async b => {
    const f=await setup(b,'<form><input id="email" type="email"><input id="current" type="password" autocomplete="current-password" value="existing-password"></form>',{profileMode:'chip'});
    await f.page.getByRole('button',{name:'Review my info',exact:true}).click();await approveReview(f.page);
    if(await f.page.locator('#email').inputValue()!=='ada@example.com'||await f.page.locator('#current').inputValue()!=='existing-password')throw new Error('login fields were not safely handled');return f;
  },
  'profile fills a hidden form when revealed': async b => {
    const f=await setup(b,'<section id="wrapper" hidden>'+profileForm+'</section>',{profileMode:'auto'});
    await f.page.waitForTimeout(100);await f.page.locator('#wrapper').evaluate(el=>el.hidden=false);
    await f.page.waitForFunction(()=>document.querySelector('#first').value==='Ada',null,{timeout:1800});return f;
  },
  'unapproved and legacy automatic profiles require explicit review': async b => {
    const f = await setup(b, profileForm, { profileMode: 'auto', sensitive: true, legacy: true });
    const review = f.page.getByRole('button', { name: 'Review my info' });
    await review.waitFor({ timeout: 1600 });
    await f.page.evaluate(() => {
      window.__settings.profileOrigins = ['http://github.com', 'https://github.com:8443', 'https://login.github.com'];
      window.__message({ type: 'settingsChanged' }, { id: 'test-extension' });
    });
    await review.click();
    if (await f.page.locator('#email').inputValue()) throw new Error('Unapproved origin received an automatic fill');
    await approveReview(f.page);
    if (await f.page.locator('#email').inputValue() !== 'ada@example.com') throw new Error('Manual review failed');
    return f;
  },
  'revoking a profile origin protects the next form in an open tab': async b => {
    const html = profileForm + '<input autocomplete="country-name">';
    const f = await setup(b, '<main>' + html + '</main>', { profileMode: 'auto', sensitive: true });
    await f.page.waitForFunction(() => document.querySelector('[autocomplete=country-name]').value === 'United States');
    await f.page.evaluate(html => {
      window.__settings = { ...window.__settings, profileOrigins: [] };
      window.__message({ type: 'settingsChanged' }, { id: 'test-extension' });
      document.querySelector('main').innerHTML = html;
    }, html);
    await f.page.getByRole('button', { name: 'Review my info' }).waitFor({ timeout: 1600 });
    if (await f.page.evaluate(() => [...document.querySelectorAll('input')].some(el => el.value))) {
      throw new Error('Revoked origin received profile data');
    }
    return f;
  },
  'approved name and email mode skips username, hidden ancestors and offscreen fields': async b => {
    const f = await setup(b, profileForm + '<input autocomplete="username"><div style="opacity:0"><input type="email"></div>' +
      '<div style="margin-top:200vh"><input id="below" type="email"></div>', { profileMode: 'auto' });
    await f.page.waitForFunction(() => document.querySelector('#first').value === 'Ada');
    const leaked = await f.page.evaluate(() => [...document.querySelectorAll('input')].slice(3).some(el => el.value));
    if (leaked) throw new Error('Unapproved or invisible field received profile data');
    await f.page.locator('#below').scrollIntoViewIfNeeded();
    await f.page.waitForFunction(() => document.querySelector('#below').value === 'ada@example.com', null, { timeout: 2200 });
    return f;
  },
  'profile focus cannot restore a value or hide the field before an automatic write': async b => {
    const html = profileForm.replace('id="email"', 'id="email" onfocus="this.parentElement.style.opacity = 0"')
      .replace('id="last"', 'id="last" onfocus="this.value = &quot;Existing&quot;"');
    const f = await setup(b, html, { profileMode: 'auto' });
    await f.page.waitForFunction(() => document.querySelector('#first').value === 'Ada');
    if (await f.page.locator('#email').inputValue() || await f.page.locator('#last').inputValue() !== 'Existing') {
      throw new Error('Profile write ignored a change during focus');
    }
    return f;
  },
  'profile fills second SPA form': async b => {
    const f=await setup(b,'<main>'+profileForm+'</main>',{profileMode:'auto'});
    await f.page.waitForFunction(()=>document.querySelector('#first').value==='Ada');
    await f.page.evaluate(html=>document.querySelector('main').innerHTML=html,profileForm);
    await f.page.waitForFunction(()=>document.querySelector('#first').value==='Ada',null,{timeout:1800});return f;
  },
  'SPA reuses the same inputs for different fields': async b => {
    const f=await setup(b,profileForm,{profileMode:'auto'});await f.page.waitForFunction(()=>document.querySelector('#first').value==='Ada');
    await f.page.evaluate(()=>{
      const first=document.querySelector('#first'),last=document.querySelector('#last');
      first.value='';last.value='';first.autocomplete='family-name';last.autocomplete='given-name';
    });
    await f.page.waitForFunction(()=>document.querySelector('#first').value==='Lovelace'&&document.querySelector('#last').value==='Ada',null,{timeout:1800});return f;
  },
  'profile changes reach an already-open tab': async b => {
    const f=await setup(b,profileForm,{profileMode:'chip'});
    await f.page.evaluate(()=>{window.__profile.firstName='Grace';window.__message({type:'profileChanged'},{id:'test-extension'});});
    await f.page.getByRole('button',{name:'Review my info',exact:true}).click();await approveReview(f.page);
    await f.page.waitForFunction(()=>document.querySelector('#first').value==='Grace',null,{timeout:1800});return f;
  },
  'profile in a late custom component': async b => {
    const f=await setup(b,'<div id="component"></div>',{profileMode:'auto'});await f.page.waitForTimeout(100);
    await f.page.evaluate(html=>document.querySelector('#component').attachShadow({mode:'open'}).innerHTML=html,profileForm);
    await f.page.waitForFunction(()=>document.querySelector('#component').shadowRoot.querySelector('#first').value==='Ada',null,{timeout:2200});return f;
  },
  'automatic profile preserves a selected country': async b => {
    const html=profileForm.replace('</form>','<select autocomplete="country"><option value="CA" selected>Canada</option><option value="US">United States</option></select></form>');
    const f=await setup(b,html,{profileMode:'auto',sensitive:true});await f.page.waitForFunction(()=>document.querySelector('#first').value==='Ada');
    if(await f.page.locator('select').inputValue()!=='CA')throw new Error('overwrote selected country');return f;
  },
  'password and confirmation respect different length limits': async b => {
    const f=await setup(b,profileForm.replace('</form>','<input id="pw" type="password" autocomplete="new-password" maxlength="12"><input id="confirm" type="password" autocomplete="new-password" maxlength="16"></form>'),{profileMode:'chip'});
    await f.page.getByRole('button',{name:'Strong password',exact:true}).click();
    const values=await f.page.locator('input[type="password"]').evaluateAll(els=>els.map(el=>el.value));
    if(values[0].length!==12||values[0]!==values[1])throw new Error('password fields do not match their length limits');return f;
  },
  'password generation preserves existing and focus-restored values': async b => {
    const f = await setup(b, '<input type="password" autocomplete="new-password" value="existing">' +
      '<input type="password" autocomplete="new-password" onfocus="this.value = &quot;restored&quot;">', { profileMode: 'chip' });
    await f.page.getByRole('button', { name: 'Strong password' }).click();
    const values = await f.page.locator('input').evaluateAll(els => els.map(el => el.value).join());
    if (values !== 'existing,restored') throw new Error('Replaced an existing password');
    return f;
  },
};

for (const [engine, type] of Object.entries({ chromium, webkit })) {
  const executablePath = engine === 'webkit' ? process.env.PLAYWRIGHT_WEBKIT_EXECUTABLE : undefined;
  const browser = await type.launch({ headless:true, ...(executablePath ? { executablePath } : {}) });
  try {
    for (let repetition=1;repetition<=Math.max(1,Number(process.env.QUICKFILL_REPEAT)||1);repetition++) for (const [name, run] of Object.entries(cases)) {
      let f;
      try { f = await run(browser); if(f.errors.length) throw new Error(f.errors.join('; ')); results.push({engine,name,repetition,pass:true}); }
      catch(e) { const failure={engine,name,repetition,pass:false,error:e.message.split('\n')[0]}; failures.push(failure); results.push(failure); }
      finally { await f?.context.close(); for(const context of browser.contexts()) await context.close(); }
    }
  } finally { await browser.close(); }
}
console.log(JSON.stringify({passed:results.length-failures.length,total:results.length,results},null,2));
if(failures.length) process.exitCode=1;
