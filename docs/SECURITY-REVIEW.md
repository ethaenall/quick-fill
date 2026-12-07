# Quick Fill security review

## Privacy fixes in 0.7.2

The extension background owns the saved profile, pairing key and site grants. On unapproved sites the widget depends only on the detected form. A manual review checks the originating document and fields before redeeming the approved values. Upgrading preserves saved details and clears earlier automatic-fill and model grants.

Direct Gmail checks the Inbox label when listing messages and when parsing newly fetched details. Windows rechecks the selected Inbox after Hello and can cancel a pending fill if the message moved. Advanced Mac Gmail ties each receipt to continuing Inbox membership and a recent successful check. The optional classifier verifies a pinned local TLS certificate before writing any form descriptors.

The release builds also check publisher signatures. See the [candidate verification and remaining device checks](RELEASE-STATUS.md#072-private-security-candidate).

## Mac code release and mailbox access in 0.7.0

| Finding | Change and evidence |
|---|---|
| A loopback pairing key could retrieve codes before approval | The settings server has no code lookup, intake or release endpoint. The native mailbox returns an opaque handle. A successful, fresh system authentication is required to redeem it. Native tests cover cancellation, replay, expiry, revocation and host/profile changes. |
| A general-purpose Node executable needed Full Disk Access | The signed mailbox reads Messages itself. Apple Mail uses fixed Apple Events, and direct Gmail runs in the mailbox process. In 0.7.0 Node handled settings and OAuth administration. Upgraders must remove their old Node grant in System Settings. |

The browser Gmail preview reader and unprompted Mac risk mode have been retired. Physical Touch ID, password fallback, fresh-install TCC prompts and real provider behavior still need interactive verification. The 0.7.0 settings helper could read the saved direct Gmail credential.

## Mac Gmail credential isolation in 0.7.1

The signed mailbox app owns the loopback OAuth callback, PKCE verifier, refresh, revocation and its device-only Keychain item. It requests its own provisioned application identifier as the sole Keychain access group. Safari receives the consent URL and connection status. The helper has no Gmail credential routes. A locked, unavailable or unprovisioned store fails closed.

The installer requires a successful synthetic Keychain round trip in the signed mailbox before retiring old entries by reference and verifying their removal. An existing Google grant can be revoked separately in Google Account connections. The standalone signed-build check compares an authorized read with reads from a different same-team executable and the system Keychain CLI. Run `npm run test:mac:keychain` after signing. Apple's provisioning authority and the team's signing credentials are part of this trust boundary. [Apple Keychain access groups](https://developer.apple.com/documentation/security/sharing-access-to-keychain-items-among-a-collection-of-apps)

## Previous preview review


December 5, 2026 · Reviewed 0.6.0 at `5b34b41` · Fixes in the private 0.6.1 preview

**The largest remaining privacy risk is other software running as the signed-in user.** The extension asks for OS approval before releasing codes by default. The native helpers can read mailbox data before approval. A program with access to their credentials may be able to do the same. A website can read whatever you approve for insertion.

## Changes in 0.6.1

The review covered the versioned browser scripts, Safari wrapper, Mac helper, Windows companion, provider clients, parsers, diagnostics, build scripts and CI. Ten findings led to these changes.

| Risk in 0.6.0 | Protection in 0.6.1 |
| --- | --- |
| Websites could infer words in recent code mail from button timing. | Mount the button on field discovery. Keep weak matches in a private tab. Skip background mailbox reads for sites outside the prompt policy. |
| Unrelated campus subdomains inherited prompt eligibility. | Require a same-institution sender and an exact destination in the message. Unbound portals require an explicit user-configured trusted prompt rule. School codes always require OS authentication. |
| A second service on the same hostname could receive a code after manual approval. | Require standard-port HTTPS for every code path and reject destinations containing credentials. |
| Completed reviews retained profile details and full URLs. | Show only the origin, recheck full-URL and profile fingerprints and clear details after use, cancellation or expiry. Suppress discarded messages by arrival time. |
| Sender names could reveal grouped code digits before unlock. | Show only a validated sender domain when available. Keep sender metadata out of extraction. |
| Account changes and preview opt-out could leave Gmail data eligible. | Check the account before transfer and pin it to the checked helper. Stop the reader, invalidate pending approvals and exclude disabled previews. Surface provider revocation failures. |
| Model guesses persisted across sites and could enter automatic profile fills. | Require review. Keep guesses in the current document and discard them on consent changes. Remove the legacy label cache on update. |
| Outlook’s redirect could resolve to an unreserved loopback address. | Reserve both available loopbacks on one port before sign-in. Request exclusive use on Windows. Check OAuth state and PKCE. |
| Large Mac mailbox rows could stall lookups. | Bound reads in SQLite and reject incomplete records. Prefer complete downloaded bodies and expire cached text. |
| Truncating a sender header could change its apparent domain. | Reject oversized or ambiguous sender headers before using them for destination checks. |

Strong matches can prompt without a click. **Review code** searches for weaker matches after a user action. Previews can omit part of a message. A name or sender address can be forged. Missing or contradictory destination evidence can prevent a fill. [Matching rules](../helper/lib/otp.mjs) · [Data access and retention](../PRIVACY.md)

## Encryption and credentials

The Windows 0.6.2 companion holds mailbox credentials in memory until the native connection ends. The per-user installer removes earlier saved credentials. Other software running as the same Windows user remains a risk while the mailbox is connected. [Windows session lifecycle and tests](WINDOWS.md)

The paired Mac channel uses a generated 256-bit secret, AES-256-GCM with a 128-bit tag, random 96-bit IVs, single-use challenges and replies authenticated against their request. Tests reject a wrong key, reused requests, substituted or modified replies, redirects and nonliteral helper addresses. No cipher failure was observed. Timing and packet sizes remain visible locally. Possession of the pairing key permits authenticated requests and decryption of previously recorded traffic.

NIST’s post-quantum guidance discusses the strength of AES separately from public-key algorithms. GCM requires unique IVs for each key. Provider TLS, OS credential storage and the optional local model each have separate trust requirements. [NIST post-quantum FAQ](https://csrc.nist.gov/projects/post-quantum-cryptography/faqs) · [NIST GCM specification](https://csrc.nist.gov/pubs/sp/800/38/d/final) · [Channel tests](../test/channel.test.mjs)

## Verification

- Local testing passed 150 Node tests, 72 Chromium/WebKit form scenarios, 32 Chromium extension checks and 11 Windows companion Rust tests. Messages, accounts and credentials were synthetic. Native message framing was exercised with simulated provider and approval replies.
- Safari 27.2 submitted 16 of 16 exact values across four Apple Mail delivery patterns. Median time from the complete body reaching disk to receipt by the local site was 37 ms. This test uses scripts from a development-signed app, a real helper and simulated extension messaging and approval. Email transit and human approval time are excluded.
- A disposable WebKit extension host filled the first field after idle in all three trials with a 48 KB synthetic HTML email on disk. Timings were 648, 924 and 937 ms including startup and simulated approval. The 0.6.0 median was 506 ms in a separate run. Idle helper and background processes used 0 MiB. WebKit averaged 3.27 MiB more than the paired control. These small runs cannot isolate the cause of the timing difference.
- npm and OSV returned no known advisories for the locked npm dependencies and 152 external Rust packages. Gitleaks found no matching credentials in the 21 commits through `5b34b41`. Project license declarations agree. The icon generator reproduced the three extension PNGs. [Code and artwork inventory](LICENSING.md)

## Work identified in the earlier reviews

| Priority | Work | Completion check |
| --- | --- | --- |
| Before public source | Verify confidential reporting and redistribution rights. | Confirm the inbox is monitored and original contributions cleared. At publication, enable GitHub’s private form and check it from a non-admin account. [Reporting](../SECURITY.md) |
| Before wider installation | Move mailbox access and approval into an isolated, signed companion. Remove general-purpose Node Full Disk Access. Keep credentials and raw mail inside the companion. | An unapproved local client receives neither mail nor a code. Approval is bound to a browser profile, exact destination and single-use request. Verify credential deletion, key rotation and upgrades. |
| Before wider installation | Restrict profile and pairing storage to trusted extension contexts. Send only approved values to a frame. | Browser tests confirm no pairing key reaches a content script and profile values cross only after approval. Test disabled sites, storage change notifications, worker restarts and revocation. |
| Before claiming platform support | Test fresh installs, unlock, cancel, sleep and updates on Safari with Touch ID/password and Windows Chrome/Edge with Hello. | The installed extension fills an isolated form exactly once after approval and stays empty after cancellation or navigation. Verify live provider acceptance separately with explicit authorization. |
| Next hardening pass | Strengthen sender and account evidence. Authenticate the optional model service. | Test forwarded mail, conflicting MIME parts and multiple accounts. An untrusted local listener receives no excerpts. |
| Performance | Investigate the first fill after idle. | Alternate the two versions under matched conditions. Measure helper startup, complete-body parsing and extension startup separately. Keep exact form receipt and cancellation checks. |
| Ongoing | Automate dependency and secret checks. Test channel key changes. | CI rejects known disallowed dependencies and synthetic leaked-key markers. A revoked pairing fails on every path. Document per-key usage limits and a rotation procedure. |

Real inboxes, provider acceptance, physical authentication and independent security certification remain outside this review.
