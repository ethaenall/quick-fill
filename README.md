<p align="center"><img src="docs/media/quick-fill.webp" alt="Quick Fill. A folded paper bird delivers a sealed letter." width="100%"></p>

<h3 align="center">Stay on the sign-in page.</h3>

<p align="center">When a site asks for a verification code, Quick Fill checks your email or texts locally.<br>
If it finds a strong match, just approve the fill with Touch ID or Windows Hello.</p>

<p align="center">
  <a href="https://youtu.be/mxYQddZCnNQ"><strong>Demo video</strong></a> ·
  <a href="https://ethaenall.github.io/quick-fill/"><strong>Live demo</strong></a> ·
  <a href="docs/INSTALLATION.md"><strong>macOS</strong></a> ·
  <a href="docs/WINDOWS.md"><strong>Windows preview</strong></a> ·
  <a href="PRIVACY.md">Privacy</a> ·
  <a href="docs/SECURITY-REVIEW.md">Security review</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <picture>
    <source media="(max-width: 600px) and (prefers-reduced-motion: reduce)" srcset="docs/media/filled-small.webp">
    <source media="(max-width: 600px)" srcset="docs/media/fill-small.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/media/filled.webp">
    <img src="docs/media/fill.webp" width="700" alt="Interactive demo. A sample email arrives. After simulated approval, Quick Fill puts 047281 into six separate boxes.">
  </picture>
</p>

<p align="center">
  <a href="https://ethaenall.github.io/quick-fill/"><img src="docs/media/live-demo-button.svg" width="212" alt="Try live demo"></a>
</p>

<p align="center">
  Prefer to run it offline? <a href="docs/media/Quick-Fill-demo.zip?raw=true"><strong>Download the offline demo (ZIP)</strong></a> or run <code>npm run build:demo</code>.<br>
  Uses Quick Fill’s real <a href="helper/lib/otp.mjs">matching rules</a> and <a href="extension/shared.js">form writer</a>—no inbox, extension, or network requests.
</p>

<p align="center">
  <a href="https://youtu.be/mxYQddZCnNQ"><img src="docs/media/demo-video.jpg" width="700" alt="Watch the 2-minute Quick Fill demo video on YouTube"></a><br>
  <a href="https://youtu.be/mxYQddZCnNQ"><strong>Watch the 2-minute demo video on YouTube</strong></a>
</p>

## Try the tricky cases

Start with **Temporary PIN** in the demo, approve the fill, then choose **Applicant ID**. Same nine digits, different words around them—the ID stays out of the code field. Expand **Test your own synthetic message** to test 10 languages, grouped 8-digit codes (`1234-5678`), or custom trusted sender rules live.

## Benchmarks

Quick Fill sleeps between sign-ins instead of running a resident helper all day, and parses full HTML mail in a dependency-free [Rust WebAssembly reader](native/mail-text/).

| Measurement | Before | After | Change / Notes |
| :-- | --: | --: | :-- |
| [Idle tab footprint (WebKit)](docs/IDLE.md#one-tab-in-system-webkit) | 36.0 MiB | **2.6 MiB** | **-93%** · helper asleep in **360 / 360** Safari idle samples (0.0 MiB) |
| [Peak fill memory (WebKit)](docs/MEMORY.md#effect-of-the-notification-change) | 142.1 MiB | **46.8 MiB** | **-67%** · removed WebKit fixed-layer graphics spike (50/50 exact) |
| [Late email pickup (Safari)](docs/MAIL-LATENCY.md#time-to-use-a-completed-download-in-safari) | 638.4 ms | **13.5 ms** | **47× faster** · median after body hits disk (**21.5 ms** to submit; 16/16 exact) |
| [Simulated provider pickup](docs/MAIL-LATENCY.md#time-to-find-mail-available-at-the-provider) | 1.59–1.65 s | **0.59 s** | **2.7× faster** · synthetic Apple Mail & Direct Gmail arrival |
| [HTML mail parse (52.6 KB, 0.7.2)](native/mail-text/) | — | **0.12 ms** | `p50` (`0.22 ms` p95) in Rust Wasm · 0 external crates |
| [Code extraction + origin check (0.7.2)](helper/lib/otp.mjs) | — | **4.2 µs** | `p50` (`5.0 µs` p95) · 10 languages, 102/102 unit tests passing |

<sub>Apple M5 Pro · macOS · Node 22.23.1 · Rust 1.98.1. The top four rows are 0.5.x Safari/WebKit benchmarks predating the 0.7.0 signed mailbox rewrite and exclude provider transit and human approval time; parser and matcher timings are measured on 0.7.2. Live sign-in acceptance and Windows Hello on physical hardware still need verification. <a href="docs/RELEASE-STATUS.md">Test methods and release status →</a></sub>

<details>
<summary>How the toolbar estimates time saved</summary>

At three successful code fills a day and 20 seconds of manual work per code, the estimate is **1 minute a day, 30 minutes a month and 6 hours 5 minutes a year**. Your actual savings depend on how often you’d have copied the code yourself and how long approval takes.

The toolbar uses local fill counts. It also assumes 4 seconds per profile field and 15 seconds per generated password. After the first day it averages over all elapsed days, including idle days. A filled field does not confirm a successful sign-in.

</details>

## How it works & security model

Raw mail, credentials, and your trusted-site list never enter the web page. Every code stays locked inside a signed native process until you approve the exact HTTPS hostname:

```mermaid
flowchart LR
  Page["HTTPS sign-in page<br/>(constant Review widget)"] --> BG["Extension background<br/>(IndexedDB settings)"]
  BG --> Native["Signed native mailbox<br/>(macOS XPC / Windows Rust)"]
  Native -->|"opaque handle only"| OS["Touch ID / Mac password<br/>or Windows Hello"]
  OS -->|"rechecks DOM, URL & Inbox"| Fill["Fills 1 box or 4–8 split boxes<br/>(never clicks Submit)"]
```

- **Strict, multi-language matching:** Extracts 4–8 character alphanumeric codes, grouped `123-456` / `1234-5678` codes, and 9-digit temporary PINs across English, Spanish, French, German, Portuguese, Italian, Dutch, Japanese, Chinese, and Korean labels—while rejecting promo codes, order/tracking numbers, card numbers, phone numbers, and expired codes.
- **Reviewed auth hosts + custom trusted prompt sites:** Prompts automatically on major sign-in hosts (Google, GitHub, GitLab, Apple, Microsoft, Amazon, Cloudflare, Stripe, Discord, Slack, Atlassian, Dropbox, PayPal, LinkedIn, Reddit, npm, OpenAI, Claude, Linear, Notion, Vercel, Shopify, Meta, X) and origin-bound `@host #code` `.edu` portals. Add any custom portal in settings as `site.hostname @ sender.domain`—fresh OS approval is still required every time.
- **Private review fallback & form helpers:** Unrecognized sites stay behind a private extension review tab (**Review code**). Also includes opt-in profile autofill (exact HTTPS origins you approve) and a strong password generator.

[Permissions and data flow](PRIVACY.md) · [Security review](docs/SECURITY-REVIEW.md) · [Report a security issue privately](SECURITY.md)

## Set up Quick Fill

**Open-source developer preview.** These are source builds—signed public installers and browser store listings are pending.

| Platform | Browsers | Verification-code sources | OS approval | Guide |
| :-- | :-- | :-- | :-- | :-- |
| **macOS 14+** | Safari | Apple Mail (`Quick Fill.app`); Messages & Direct Gmail (advanced build) | Touch ID or Mac password | [macOS setup →](docs/INSTALLATION.md) |
| **Windows 11 x64** | Chrome, Edge | Gmail from classic Outlook (zero API registration); optional direct Gmail / Outlook OAuth | Windows Hello | [Windows setup →](docs/WINDOWS.md) |

```sh
git clone https://github.com/ethaenall/quick-fill.git && cd quick-fill
npm ci --ignore-scripts
npm run check && npm test
```

## Help improve accuracy

[Report a missed code →](https://github.com/ethaenall/quick-fill/issues/new?template=missed-code.yml) Replace the sender, site and code with invented values. Keep the wording and field layout that caused the miss. **Never post real messages, secrets or codes.**

[Contribute](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [CI results](https://github.com/ethaenall/quick-fill/actions/workflows/ci.yml) · [Rust HTML reader](native/mail-text/) · [Rust Windows companion](native/windows/)

## License & disclaimer

Copyright © 2026 Ethan Birchenall. Quick Fill is licensed under [GNU AGPL version 3 only](LICENSE). See [artwork and dependency licenses](docs/LICENSING.md). [Commercial licensing plans](COMMERCIAL-LICENSING.md) are separate; no paid license is currently offered.

**Use at your own risk.** Quick Fill is provided **"AS IS"**, without warranty of any kind—express or implied—including merchantability, fitness for a particular purpose, accuracy, security, or non-infringement. To the maximum extent permitted by applicable law, the author and contributors are not liable for any direct, indirect, incidental, special, consequential, or other damages or losses arising from the use of or inability to use this software (including missed, delayed, or misdirected verification codes, account lockouts, or unauthorized access). You are solely responsible for reviewing every prompt, destination hostname, and filled value before signing in or submitting a form. See [LICENSE](LICENSE) (GNU AGPLv3 Sections 15 and 16).
