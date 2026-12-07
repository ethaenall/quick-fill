# Release status

**Quick Fill is an open-source developer preview.** Safari 0.7.0 moves code release into a signed mailbox app and removes Node Full Disk Access. Windows 0.7.1 adds session-only Gmail from classic Outlook to the per-user installer. Consumer installation requires approved browser listings and signed public installers. Only optional direct API connections require production provider registrations. The Mac development build and unsigned Windows companion have separate installation and verification requirements. [Safari setup](INSTALLATION.md) · [Windows setup](WINDOWS.md)

The December 5 follow-up review tightened code matching, review privacy, Gmail consent and provider input handling. [Security review, verification results and remaining work](SECURITY-REVIEW.md)

## 0.7.2 private security candidate

Saved profiles and helper pairing now live in extension-origin IndexedDB. The review widget appears based on the form. Upgrading preserves the saved profile and asks users to reapprove automatic origins and local-model access. The optional classifier requires a pinned local TLS endpoint.

Direct Gmail restricts both listing and matching to Inbox messages. On Windows, approval triggers a fresh Inbox check before the code reaches the site. For advanced Mac Gmail, an explicit check makes its matches available for up to 60 seconds. A failed or superseding check invalidates removed matches, including an approval already in progress.

The Mac and Windows public build commands now enforce publisher signing. The Mac command also requires notarization and Gatekeeper acceptance. A clean Mac installation with Touch ID and password fallback, advanced Gmail’s provisioned Keychain isolation check, and installed classic Outlook with Windows Hello on a physical Windows PC remain release gates. The reproduction fixtures use synthetic messages and simulated approval.

## Mac 0.7.1 Gmail verification

The source candidate moves Gmail credentials into a private Keychain group. `npm run test:mac` exercises synthetic OAuth, mail and legacy cleanup with a disposable keychain. `npm run test:mac:keychain` additionally requires the provisioned mailbox and a logged-in Mac user. Unsigned CI cannot establish the signed app’s Keychain isolation.

## Mac 0.7.0 synthetic verification

The signed Safari extension and mailbox companion built on macOS. The installed Safari 27.2 check passed 22 scenarios, including exact values submitted to a local fixture site and two installed-extension checks. The form tests use the packaged writer, native matching and a simulated authentication decision. The separate signed XPC fixture accepted the intended client, rejected an unrelated signed executable, withheld the code on denial and enforced single use after approval. The 31 Chromium extension security scenarios exercise the shipped extension logic with a simulated native peer. Physical Touch ID, Mac password fallback, live provider delivery and user-granted mailbox permissions still require interactive verification.

The memory and latency measurements below apply to older versions. The 0.7.0 mailbox service needs a fresh benchmark before publishing comparable numbers.

## Source review for 0.6.0

The December 5, 2026 review covered the tracked source at `aec3e60`, including the browser and native approval flows, loopback service, credential storage, provider APIs, parsers and build workflows. It identified eight security issues. The updated code includes regressions for these changes.

| Area | Change |
| --- | --- |
| Local helper impersonation and pairing replacement | Rotate old credentials. Import a new key in extension settings and authenticate and encrypt requests and responses. Remove web-based enrollment. |
| Local model access | Require fresh consent for field classification and a separate helper setting for message excerpts. Limit service addresses, redirects and reply size. |
| Code-dependent timing and wrong-site matching | Exclude digit-bearing tokens from website-name hints. Reject conflicting code destinations. Unattended filling requires an exact site-bound text and a strong branded label. |
| Cleartext destinations and hidden profiles | Require HTTPS for disclosure. Limit automatic profile fills to approved origins and visible, current fields. |
| Oversized provider responses | Skip a single oversized message while retaining other candidates. Account and authorization errors still stop retrieval. |

The prior preview’s checks passed 134 Node tests, 72 Chromium/WebKit scenarios, 29 Chromium extension checks, the offline demo and Windows synthetic provider flows. The development-signed Safari 27.2 scripts submitted 16 of 16 exact codes to a local site. This fixture simulates extension messaging and approval. Its proxy talks to the real encrypted helper. In a separate disposable WebKit extension host, all three first fills after idle succeeded over the encrypted channel with simulated approval (478–624 ms, median 506 ms). The latter includes field discovery and helper startup with mail already on disk.

The Windows helper replaced the unmaintained Chrono dependency. An [OSV](https://osv.dev/) check of 152 locked external Rust packages and an npm audit returned no advisories on the review date. Gitleaks 8.30.1 found no credential matches in the 20 commits through `aec3e60`. These checks cover known signatures. [Code and artwork sources](LICENSING.md) · [Confidential reporting](../SECURITY.md)

For the public source preview, confirm the contact inbox is monitored and the original contributions are cleared for redistribution. On the visibility change, enable GitHub private vulnerability reporting in repository security settings and verify the report form from a non-admin account. The email route also works independently of GitHub settings. [GitHub instructions](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/configure-vulnerability-reporting/configure-for-a-repository)

## Historical results for 0.5.x

The December 5 build uses an on-demand login helper and keeps idle field discovery inside each tab. The signed update passed 121 unit/integration tests, 60 browser scenarios and 28 Chromium extension checks. See the [Safari and WebKit idle benchmarks](IDLE.md) for memory, first-fill timing, exact-value checks and limitations.

Implemented:

- Manual OTP and profile approvals moved out of page-owned widgets into a private extension review page. Background tickets are bounded, expiring and single use; commits validate the document, full URL, field descriptors, values and current policy, including after synchronous focus/keyboard callbacks.
- Optional Apple Mail body reads are limited to 1 MiB, MIME depth 12, 64 parts, aggregate text 64 KiB and 49,152 output characters. Incomplete and oversized bodies are skipped. Index-only previews require private review. The cache keeps at most 20 bodies for up to 30 seconds.
- Automatic helper pairing, setup checklist, a read-only doctor, safe configuration preservation, explicit uninstall and a build command that does not overwrite native source or install unsigned output.
- Existing form/SPA detection, transient-failure retries, consumed-code exclusions and private local timing/source diagnostics retained.
- Pinned development dependencies, Node-version checks, native resource checks and CI for unit/browser/native build validation.

The 0.5.0 preview passed 100 unit/integration tests and 16 Chromium-extension checks. The synthetic DOM matrix runs 25 scenarios across Chromium/WebKit; three repetitions produce 150 checks. The native wrapper builds locally. These are insertion and boundary checks, not proof of successful external sign-ins or support for every website.

### Earlier helper changes

The [mail timing tests](MAIL-LATENCY.md) cover newly arriving codes and late downloads. The helper update passed 125 unit and integration tests, 60 browser scenarios, 28 extension checks and 23 native Safari checks. The arrival benchmark separately verified 16 exact Safari submissions per build with simulated Mac approval.

The helper shares a dependency-free Rust HTML reader between Apple Mail and direct Gmail. Messages reads apply the requested time window in SQLite, reuse a read-only connection during activity and release it after 30 seconds idle. Waiting forms share file watches until the final request ends. The contributor guide covers rebuilding the bundled module and running the synthetic benchmarks.

## Native Safari verification

On December 4, 2026, the signed development build ran on Safari 27.2 and macOS 27.2. The installed extension paired with the running helper, displayed its form widget and preserved an existing code. The packaged extension resources matched the checkout.

The native Safari suite passed 18 synthetic form scenarios. The helper read isolated Messages and Apple Mail indexes, including HTML email bodies. Safari ran the installed form writer, and a loopback sign-in server verified submitted values and session cookies. Eight valid codes established sessions, including a mixed-case code and a code split across eight boxes. Ten cases verified rejection, review policy or preservation of existing values. Two of these cases reproduced overwrites in the previous build when a site populated a field during focus or keydown. The current build preserves those values and rechecks the target before an automatic write. Run `npm run test:safari` to repeat the test.

Safari displayed the manual recovery option when the packaged toolbar received an unrecognized-field response from a synthetic extension API. A separate Chromium extension test exercised the full toolbar lookup and explicit copy action using an in-memory clipboard. The helper test suite checks mixed-case values, promotional numbers, expired codes and conflicting codes across 18 punctuation and spacing combinations.

The build with automatic unlock prompts passed 117 unit/integration tests, 58 Chromium/WebKit scenarios and 27 Chromium extension checks. Synthetic campus portal mail qualified for a prompt while retaining mandatory authentication. The browser extension checks covered filling without a click, canceling across a reload, switching tabs during authentication and changing the destination field. The extension tests simulate native replies, including cancellation, failure and invalid responses. Safari reached the signed native extension during pairing and reported that Mac authentication was available. Separate noninteractive macOS checks refused silent authorization for both the Touch ID/password and password-only access controls.

Before release, verify both live authentication methods using **Settings & profile → Test Mac authentication**, then confirm a real provider accepts the code after an authenticated Safari fill. Third-party delivery and first-time setup on another Mac also need live verification.

## Before distributing the app

- Validate fresh Messages, Apple Mail and Gmail login flows on a separate Mac/account, including Safari permission and keychain prompts. The developer's installed permissions do not prove first-time setup.
- Package, sign and notarize a public installer (or complete an App Store distribution path). Current setup still requires Node, Xcode and an Apple development identity.
- Verify pairing with the installed 0.7.0 Safari extension and complete the [Windows hardware and provider checks](WINDOWS.md#evidence-and-remaining-checks).
- Choose a public commercial contact and obtain any necessary contributor relicensing permissions before offering paid agreements. No commercial licensing purchase is active.

AGPLv3 warranty/liability disclaimers are included in the license. They are not a promise of immunity from liability.
