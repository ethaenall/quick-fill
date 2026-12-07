# Privacy and permissions

Quick Fill has no hosted account service or bundled analytics collector. The extension, helper and enabled source integrations have different data access.

## Windows preview

When you choose **Use Gmail from Outlook**, the companion identifies eligible Gmail accounts in the running classic Outlook profile. It remembers the selected address and store ID in memory. It checks that Inbox for recent verification emails when a sign-in needs a code. Outlook handles Gmail credentials and sync. Closing the last browser window or choosing **End session** forgets the selection.

The extension detects forms on HTTPS pages. For direct API connections, a native companion queries one selected Gmail or Microsoft inbox when a field on a site eligible for prompts waits or the user requests a code. The companion keeps the access token, refresh token and primary address in memory for this browser session. The companion uses Quick Fill’s desktop client registration and obtains the primary address from the provider. It sends recent message text to the extension worker for matching. Each fill or copy requires Windows Hello. Quitting the browser or selecting **End session** forgets the mailbox connection. Upgrading removes earlier saved connections for this Windows user. Provider grants must be revoked separately. See [Windows setup, data access and removal](docs/WINDOWS.md).

## Safari on macOS

The single-app preview reads Apple Mail only after you choose it in your Safari profile. It saves the source choice locally. Its bundled reader has a separate signed identity and no Gmail Keychain access group. It searches recent downloaded messages when a code lookup runs. Turning the source off invalidates pending matches. The table below also describes the optional integrations in the advanced source build.

| Data | Location / recipient | Notes |
|---|---|---|
| Saved profile, settings and helper pairing key | Extension-origin IndexedDB, managed by the background script | Upgrades migrate earlier local-storage records. The page-facing script receives only the values selected for an approved review or a permitted automatic fill |
| Helper configuration | `~/.safari-autofill/config.json` | Contains the pairing key and source preferences. Keep this file private |
| Messages | Local read-only Messages database | Requires macOS access; iPhone texts must be forwarded to the Mac |
| Apple Mail | Signed mailbox app via Apple Events | Optional. Recent downloaded inbox messages only; requires permission to control Mail |
| Gmail OAuth client and refresh credential | Signed Quick Fill Mailbox app’s private macOS Data Protection Keychain group | Available while this Mac is unlocked. The entry stays on this device. Access tokens and recent messages stay in mailbox process memory |
| Gmail request data | Google OAuth/Gmail endpoints | Read-only mailbox permission; recent-message filtering is an application restriction |
| Optional model input | A local HTTPS inference service with a pinned certificate | Off by default. Unknown-field descriptors require opt-in in both the extension and the helper |
| Diagnostic events | Helper's private diagnostics directory | Fixed metadata and timing values, with bounded retention; no message bodies or credentials |

For Safari, Quick Fill Mailbox holds matches in native memory. Its first reply contains a random handle and limited matching metadata. Before it releases one code, it checks the destination host, Safari profile, current source configuration and expiry, then asks macOS for fresh Touch ID or the login password. A canceled prompt releases no code. The extension and mailbox check each other’s code signatures over a per-user XPC connection.

On both platforms, only standard-port HTTPS sites can receive codes. Reviewed sign-in hosts can prompt for strongly labeled codes. School prompts require a same-institution sender and a labeled code explicitly bound to the exact host (`@hostname #code`). For any other portal, you can add an exact `site.hostname @ sender.domain` pair under **Trusted sites for automatic code prompts** in extension settings; those rules stay in extension-origin IndexedDB, are never exposed to web pages, and still require non-preview mail, explicit code evidence, a matching sender domain, and fresh OS authentication. Check the hostname in the OS prompt. A sender address or destination line can be forged.

**Review code** appears on detection of an empty code field, even with an empty inbox. A private lookup can find a site-name hint in the sender or message. Hints alone never trigger an automatic prompt. If the message explicitly names a different destination, or has no matching hint, the extension withholds it.

The loopback pairing key authorizes settings and diagnostics. Safari sends the selected Desktop client setup to the signed mailbox app through authenticated XPC. That app handles Google consent, refresh, and revocation. The settings helper receives source preferences and an account address. Upgrading from 0.7.0 or earlier removes the old local Quick Fill Gmail credential and client configuration. Direct Gmail users must import their Desktop OAuth client and connect again.

Native receipts expire within two minutes and cannot outlive the ten-minute message window. An OTP review stays in worker memory and expires on restart. Session storage can retain destination, source and arrival metadata to suppress repeat prompts. After approval, a page’s isolated extension script remembers recently inserted values for up to ten minutes to avoid filling twice.

To connect, select the helper config inside the extension’s own settings. It imports only the local port, channel version and key. It verifies a protected health response before saving the connection.

The helper normally binds to `127.0.0.1:47632`. Each request gets a fresh single-use challenge. AES-256-GCM protects its path, body and reply. A process at the same address can observe timing and packet size or interrupt service. Upgrading from 0.5.x replaces the old bearer credential.

Automatic profile fills require an exact HTTPS origin you add in settings and visible fields in a focused tab. Review remains the default. An approved site controls the page and can read every value it receives. Remove an origin in settings to revoke automatic access.

The optional classifier verifies the local inference service’s TLS identity before sending bounded form descriptors. Entered values and mailbox text are excluded from classification requests. The default form rules run entirely in the extension.

Messages requires Full Disk Access for the signed Quick Fill Mailbox app. Apple Mail uses Automation permission. On upgrade, remove the older Node grant from System Settings → Privacy & Security → Full Disk Access.

Once Quick Fill inserts a value into a website, that website can read it. For manual use, the toolbar opens a private review tab for a recent site-matched code. After unlocking, the code clears on copy, tab hide or timeout. Choosing **Copy code** or copying a generated password puts that value on the system clipboard. Quick Fill does not verify that a website accepted a login or saved a password.

The product supports top-level documents and open shadow roots. Cross-origin frames, closed shadow roots, unsupported website widgets, provider changes and missing OS permissions can prevent filling.

For removal, first disconnect direct Gmail in Quick Fill, disable the Safari extension, remove the login helper, and remove its private state if you want to erase local settings and diagnostics. Disconnect attempts Google revocation and deletes the local refresh credential. Removing the repository alone does not remove an installed LaunchAgent or a Keychain item.
