# Quick Fill for Windows

Windows 11 x64 · Chrome and Edge · Gmail, Outlook.com and Microsoft 365

**Availability.** The installer and connection flow are in open-source preview. Consumer installation still needs approved browser listings and a signed public installer. Gmail from classic Outlook works with Quick Fill’s local companion and requires no Google or Microsoft app registration.

## Install and connect

1. Run **Quick-Fill-Setup.exe** under your Windows account and choose Chrome or Edge. If upgrading an older preview, close both browsers first.
2. On the store page that opens, choose **Add to Chrome** or **Get** and confirm the browser prompt. Quick Fill settings opens automatically after installation.
3. Open **classic Outlook** with Gmail already syncing. In Quick Fill settings, choose **Use Gmail from Outlook**. If several Gmail inboxes qualify, choose the one that receives your codes. Leave Outlook open during the session.
4. On a supported sign-in page, check the site name in the Windows Hello prompt and approve with your face, fingerprint or PIN. If the match is uncertain, use **Review code**.

Quick Fill installs for the current Windows user. On subsequent sessions, open Quick Fill settings and choose your provider again. Google or Microsoft may remember your sign-in. **Test Windows Hello** in settings works without a mailbox.

The update preserves saved form details and moves them into private extension storage. To resume automatic fills, choose **Fill name and email automatically** under **Form preferences & profile** and enter the exact HTTPS sites you trust.

## Gmail from classic Outlook

This preview supports personal `@gmail.com` and `@googlemail.com` addresses synced as IMAP accounts with their own delivery store. Custom Google Workspace domains, POP accounts and shared delivery stores are outside this preview. New Outlook does not expose the Outlook Object Model used here. [Microsoft’s feature comparison](https://support.microsoft.com/en-us/outlook/getstarted/feature-comparison-between-new-outlook-and-classic-outlook)

Choosing the source checks the running Outlook session for eligible accounts. When a sign-in needs a code, Quick Fill rechecks the selected account and store, then considers up to 30 Inbox entries in newest-first order. It reads the plain text of up to 15 likely, recent messages. Delivery depends on Outlook having already synced the email. Outlook or your organization may prompt for or restrict programmatic access. A failed read ends Quick Fill’s connection and leaves the code locked. The companion keeps only the selected address and store ID between checks. Outlook maintains its own signed-in profile when Quick Fill ends a session.

In builds configured for direct provider access, **Connect Gmail** and **Connect Outlook** remain available as separate opt-in sources.

## What gets checked

The browser starts the Rust companion over [Chrome](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) or [Edge](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/native-messaging) native messaging. The extension sends no website hostname to the email provider. Fetching is shared across waiting forms. The first 12 seconds permit one check per second, then checks slow to one every three seconds. Provider and network delays can extend those intervals. An active session keeps the companion in memory between fills, including while settings are closed. Closing the last browser window, quitting the browser, ending the session in settings, or losing the native connection ends mailbox access. An unconnected companion exits after five idle seconds.

All sources search the last ten minutes. Direct Gmail searches the Inbox by subject and excludes drafts, spam and trash. Outlook reads subjects for up to 30 recent Inbox entries. Both read up to 15 likely messages and can miss unfamiliar subjects, moved messages or oversized bodies. Cached bodies are reused only for IDs in the latest filtered listing. Recent message text goes to the trusted extension worker to find codes. Ambiguous matches cannot trigger approval. Review tickets are short-lived and kept in browser session memory. Form details and aggregate fill counts are kept in local extension storage.

A separate native process requests [Windows Hello verification](https://learn.microsoft.com/en-us/windows/win32/api/userconsentverifierinterop/nf-userconsentverifierinterop-iuserconsentverifierinterop-requestverificationforwindowasync) in the active browser window. The extension checks the URL and live field before and after instant approval. Missing, canceled or unsuccessful verification keeps the code locked.

## End a session or remove Quick Fill

Select **End session** in Quick Fill settings to forget this profile’s mailbox immediately. Direct API connections hold tokens and cached messages in process memory. The classic Outlook connection uses Outlook’s existing profile. Ending the session stops the companion, even during sign-in. Reopening the same browser profile requires a new connection. Google or Microsoft can retain your sign-in and consent independently.

To revoke the app’s permission at the provider, remove it in Google or Microsoft account settings. To remove Quick Fill, close both browsers, uninstall Quick Fill in **Windows Settings → Apps → Installed apps**, then remove the extension from each browser. An ordinary installation registers the companion only for the current user. Windows Hello gates sending a code to the site. Software already running as your Windows user can still pose a risk during an active session.

## Build and verify

### Publisher setup

Build the extension-only archive first with `npm run build:windows -- --store`. It appears in `build/windows-distribution/Quick-Fill-Extension.zip`. Create publisher-owned draft listings and use the IDs assigned by each store. This ZIP contains the extension and its license. The companion and desktop client registrations are packaged separately. [Chrome distribution](https://developer.chrome.com/docs/extensions/how-to/distribute) · [Edge publishing](https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension)

Set both store IDs for a consumer installer. The two OAuth settings are optional and enable the corresponding direct connection. Leave both unset for a classic Outlook build.

| Setting | Value |
| --- | --- |
| `QUICKFILL_CHROME_STORE_ID` | The extension ID assigned by the Chrome Web Store |
| `QUICKFILL_EDGE_STORE_ID` | The extension ID assigned by Microsoft Edge Add-ons |
| `QUICKFILL_GOOGLE_DESKTOP_CLIENT_FILE` | Path to Quick Fill’s **Desktop app** JSON from Google, with Gmail API enabled |
| `QUICKFILL_MICROSOFT_CLIENT_ID` | Quick Fill’s **public desktop** client ID for organizational and personal Microsoft accounts |

For Google, configure the Desktop app consent screen and complete the applicable production verification for the restricted `gmail.readonly` scope. Google desktop client parameters ship in the native binary and are recoverable. Use only a registration intended for distribution. For Microsoft, register the mobile/desktop redirect `http://localhost` and delegated Graph `Mail.Read` and `User.Read`. Quick Fill requests offline access for in-session renewal. Keep publisher account credentials and downloaded client files outside the repository. [Google native app flow](https://developers.google.com/identity/protocols/oauth2/native-app) · [Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes) · [Microsoft desktop registrations](https://learn.microsoft.com/en-us/entra/identity-platform/scenario-desktop-app-registration)

Build the public installer on Windows with NSIS 3 and the Windows SDK’s `signtool.exe` on PATH. Set `QUICKFILL_WINDOWS_CERT_SHA1` to the publisher certificate’s thumbprint in the Windows certificate store and `QUICKFILL_WINDOWS_TIMESTAMP_URL` to its HTTPS timestamp service. Run `npm run build:windows -- --installer`. The build signs and timestamps the host, embedded uninstaller and installer using SHA-256. It writes `build/windows-distribution/Quick-Fill-Setup.exe` after signature verification succeeds. The synthetic installer harness creates a separately named fixture in a disposable directory. [Microsoft SignTool](https://learn.microsoft.com/en-us/windows/win32/seccrypto/signtool)

The classic Outlook source uses only the two browser store IDs. The host and its native messaging manifest accept those IDs. Installation writes to the current user’s LocalAppData and HKCU and opens the selected store for browser confirmation.

### Development and synthetic checks

Use Node 22.13 or later and Rust 1.98.1. Windows builds use x64 MSVC with Visual Studio C++ Build Tools. Cross-compilation requires the x86_64-pc-windows-gnu Rust target and MinGW-w64.

```sh
npm ci --ignore-scripts
npx playwright install chromium
cargo test --locked --manifest-path native/windows/Cargo.toml
npm run build:windows
npm run test:windows
node test/windows-host.mjs
node test/windows-installer.mjs
```

The default Windows development bundle enables the classic Outlook source. Direct provider buttons appear only with the corresponding desktop registration. On macOS, also run `cargo build --locked --manifest-path native/windows/Cargo.toml` before the host test. The host test uses a separate binary with a compile-time synthetic provider. The installer test builds with temporary synthetic registrations, exercises install and removal on the disposable Windows CI runner, and discards the test installer. All browser tests use isolated profiles.

### Evidence and remaining checks

The synthetic tests cover Gmail and Outlook connections, renewal, fetching the expected message, exact code submission after idle, ending the session, and reopening the same browser profile. The native lifecycle test checks that quitting during sign-in releases the callback and that restarting after a normal exit or forced termination requires a new connection. Upgrade tests exercise old saved and temporary records, an active older host and unrelated files.

The local-reader tests use synthetic Outlook objects and mail. Before release, verify delivery from an installed copy of classic Outlook with an isolated synthetic inbox, Chrome and Edge on a physical Windows PC, the actual Hello prompt and return of focus, live provider authorization and exact sign-in acceptance. Windows memory and live fetch speed have not been measured.
