# Changelog

All notable changes to Quick Fill are documented in this file.
For detailed verification methods and security review history, see [docs/RELEASE-STATUS.md](docs/RELEASE-STATUS.md) and [docs/SECURITY-REVIEW.md](docs/SECURITY-REVIEW.md).

## [Unreleased]

### Added
- **Trusted prompt sites (`site.hostname @ sender.domain`)** in both macOS Safari and Windows Chrome/Edge settings, stored in extension-origin IndexedDB and stripped from page-facing content scripts. Allows automatic Touch ID / Windows Hello prompts for user-chosen portals while preserving non-preview, explicit-label, and fresh-authentication requirements.
- **Expanded reviewed authentication hosts** in the built-in matcher (`helper/lib/otp.mjs`), including Cloudflare, Stripe, GitLab, Bitbucket, Discord, Slack, Atlassian, Dropbox, PayPal, LinkedIn, Reddit, npm, OpenAI, Anthropic/Claude, Linear, Notion, Vercel, and Shopify.
- **International and 8-digit grouped code matching**: added German, Portuguese, Italian, Dutch, Japanese, Chinese, and Korean verification-code labels plus `1234-5678` / `1234 5678` grouped codes with multi-group phone/card guards.
- **Live synthetic message tester** inside the zero-install offline demo (`docs/media/Quick-Fill-demo.zip`).
- Public open-source repository templates (`bug-report.yml`, `feature-request.yml`, `PULL_REQUEST_TEMPLATE.md`) and `CHANGELOG.md`.

### Changed
- Replaced the hardcoded unbound `.edu` portal exception with the general user-configured **Trusted prompt sites** mechanism.

## [0.7.2] - 2026-12-06

### Security
- Moved saved profiles, preferences, and helper pairing out of legacy storage into extension-origin IndexedDB; page scripts receive only approved values.
- Restricted direct Gmail listing and matching to Inbox messages; Windows rechecks Inbox membership after Windows Hello approval, and Mac ties receipts to continuing Inbox membership.
- Required a pinned local TLS certificate for the optional local field classifier.
- Gated public Mac and Windows release build commands on publisher signing (plus notarization and Gatekeeper checks on macOS).

## [0.7.1] - 2026-12-05

### Added
- Windows per-user installer with session-only **Use Gmail from Outlook** (classic Outlook IMAP) requiring no Google or Microsoft app registration.
- Mac direct Gmail credential isolation inside the signed `Quick Fill Mailbox.app` private Keychain access group.

## [0.7.0] - 2026-12-05

### Security
- Moved macOS code release and mailbox access into the signed `Quick Fill Mailbox.app` over code-sign-verified XPC, removing Node Full Disk Access.
- Retired browser-tab Gmail preview reading and unprompted Mac risk mode.

## [0.6.1] - 2026-12-05

### Security
- Addressed ten security review findings: constant-appearance widgets on field discovery, strict standard-port HTTPS enforcement, sender-domain sanitization, full-URL/profile fingerprint rechecks, bounded SQLite reads, and exclusive loopback OAuth reservation on Windows.

## [0.6.0] - 2026-12-05

### Security
- Replaced legacy bearer auth with AES-256-GCM authenticated/encrypted loopback pairing and single-use challenges; removed web-based helper enrollment.

## [0.5.x] - 2026-12-05

### Added
- On-demand macOS LaunchAgent helper (0 idle resident helper memory), shared dependency-free Rust WebAssembly HTML mail reader (`native/mail-text`), private extension review tab for manual approvals, and automated Playwright + native verification suites.
