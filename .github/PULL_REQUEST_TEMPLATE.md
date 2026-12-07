## Summary

- What changed and why?

## Security & privacy checklist

- [ ] Preserves top-frame, exact HTTPS origin, and stale-target checks
- [ ] Does not weaken mandatory OS approval (Touch ID / Mac password / Windows Hello) or expose secrets to page-facing scripts
- [ ] Keeps secrets, real messages, OAuth files, and personal data out of tests, logs, and commits
- [ ] If touching `helper/lib/otp.mjs`, `extension/shared.js`, or `docs/demo/`, rebuilt `docs/media/Quick-Fill-demo.zip` and verified `node test/offline-demo.mjs`
- [ ] If touching `native/mail-text`, rebuilt `helper/lib/mail-text.wasm` with the pinned Rust toolchain

## Verification

- [ ] `npm run check`
- [ ] `npm test`
- [ ] Browser / platform tests run (list below):
