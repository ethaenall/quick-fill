# Set up Quick Fill

## Apple Mail preview

If you receive the private Mac archive, unzip it, move **Quick Fill.app** to Applications and open it. Choose **Open Safari Settings**, then enable Quick Fill in Safari Settings → Extensions. In Safari’s Quick Fill toolbar button, choose **Use Apple Mail**. Allow Quick Fill on the websites where you want to fill codes. When a sign-in first needs a code, macOS may ask permission to control Mail.

The app uses verification emails already downloaded to Apple Mail, including Gmail accounts added to Mail. Selection applies to the current Safari profile. **Stop using Apple Mail** turns it off in that profile. Form filling works independently. Direct Google sign-in, Messages, the local model and helper diagnostics belong to the advanced source build.

This is a development-signed source preview. The archive is built for the maintainer’s Mac architecture. A public binary still needs distribution signing, notarization and a fresh-user installation check. Existing advanced installations should use their normal update path to retire legacy Gmail credentials before switching apps.

### Build the private archive

Run `npm ci --ignore-scripts`, then `npm run build:mac-app` on a development Mac with Xcode, Rust and a signing identity. The command verifies all three signatures and creates `build/mac-app/Quick-Fill-Mac.zip`. The recipient needs only the app. Its mailbox runs on demand. The standalone mailbox has its own signing identifier and no Gmail Keychain group. For an unsigned compile check, run `npm run build:mac-app -- --unsigned`.

### Build for public distribution

Use the Quick Fill publisher's team and a Developer ID Application certificate for that team. `npm run build:mac-app -- --developer-id` creates `Quick-Fill-Mac-Candidate.zip` for local inspection. An explicit `DEVELOPMENT_TEAM` selects the publisher. When the team has multiple valid identities, `QUICKFILL_SIGNING_IDENTITY` can select the certificate by its fingerprint.

For a distribution build, set `QUICKFILL_NOTARY_PROFILE` to the name of the publisher's existing notarytool Keychain profile. Running `npm run build:mac-app -- --release` submits the signed app to Apple. It writes `Quick-Fill-Mac-Release.zip` only after acceptance, stapling, and signature, ticket and Gatekeeper checks against the app extracted from the finished ZIP. Test that ZIP on a clean Mac with a synthetic inbox before distributing it. [Apple notarization workflow](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow)

## Advanced source build

Building the Mac mailbox service also requires Rust and Cargo. Use the toolchain pinned in the CI workflow.

This is an open-source developer preview. The current setup is for people who can build a Safari extension; a signed public installer is still a release task. Do not bypass Gatekeeper or turn on unsigned extensions for normal use.

## What you need

- A Mac with Safari. The wrapper targets macOS 14 or newer; current macOS/Safari is recommended. Older Safari versions have not been validated.
- Node **22.13 or newer**, including its `include/node` headers. Setup uses Xcode's compiler to build a small socket adapter locally.
- Xcode, opened once to finish its first-run setup, and an Apple Development signing identity. In Xcode → Settings → Accounts, sign in and select your team. Apple controls certificate/provisioning availability.

## Install from your checkout

Keep the checkout somewhere permanent: the login helper runs from it. Moving or deleting it stops code lookup until you run setup from the new location.

```sh
npm ci --ignore-scripts
npm test
npm run setup
```

Setup builds the checked-in Safari wrapper, installs it in `~/Applications` (or updates an existing writable `/Applications/Quick Fill.app`), installs the signed Quick Fill Mailbox companion in your home Applications folder and registers both per-user services, and prints the path of your private helper settings. It never changes macOS privacy settings.

The login agent reserves a TCP port on `127.0.0.1`. macOS starts Node when a connection arrives. Node exits 15 seconds after the last connection closes, after pending settings and consent requests finish. HTTP keep-alive may add a few seconds. The toolbar, setup page, diagnostics and `doctor` also wake it. A missing idle Node process is expected. The adapter in `~/.safari-autofill/launch-socket.node` accepts only the loopback listener.

Setup reuses the installed app’s signing team or detects a single available development identity. You can select a team explicitly.

```sh
DEVELOPMENT_TEAM=YOUR_TEAM_ID npm run setup
```

1. Safari → Settings → Extensions → enable **Quick Fill**.
2. Open the Quick Fill toolbar button → **Settings & profile → Connect helper**. Press **Shift-Command-G** in the file picker and enter `~/.safari-autofill/config.json`. Choose the file and wait for **Connected securely to this Mac**. Only select this file inside the extension settings.
3. Open Quick Fill’s toolbar button → Settings and save your name/email. The setup checklist and connection check are linked there.
4. Allow Quick Fill on your chosen websites and reload an existing page after enabling it.

**Start here:** profile filling works without a helper connection, mailbox access, Gmail credentials or a model. Manual fills open a separate Quick Fill review tab. Check the website and values, then approve. Existing values are preserved. Forms are never submitted automatically.

With automatic lookup on, a strong match on a focused HTTPS sign-in page opens the Mac prompt automatically. Check the hostname before approving. **Review code** appears as soon as Quick Fill finds an empty code field, even before a message arrives. Select it to look for a weaker match privately or retry after canceling. Check the destination and source, then choose **Unlock and fill**. Use Touch ID or your Mac login password. **Settings & profile → Test Mac authentication** exercises the same prompt without accessing messages.

Automatic lookup can start the system prompt as soon as a strong match appears. Every fill or manual copy needs fresh Touch ID or your Mac login password.

If a sign-in form uses an unfamiliar field, open the toolbar and choose **Use a code manually → Find a matching code**. Check the site and source in the private review tab. Choose **Unlock and show code**, authenticate, then choose **Copy code** and paste it into the form. If no recent message matches the site, open the original message in Mail or Messages.

## Reconnect or diagnose

```sh
npm run pair
npm run doctor
```

Upgrading from 0.5.x rotates the old credential when the updated helper starts. Run `npm run setup` and reconnect once in Quick Fill settings. Older extension builds cannot connect to the new helper.

When upgrading from before 0.7.0, quit any manually started old helper, run setup from the new checkout, and reload existing Quick Fill tabs. In System Settings → Privacy & Security → Full Disk Access, turn off the Node entry previously added for Quick Fill. The installer cannot revoke an existing macOS grant. Previous risk-mode and Gmail-tab preferences are retired.

The update moves saved profile details, preferences and the helper pairing to private extension storage. Saved details and the current pairing are preserved. In **Settings & profile**, re-enable automatic profile filling and enter the exact HTTPS sites you trust. Re-enable the local model there if you still want to use it.

`npm run pair` checks the helper and prints the config path. `doctor` verifies its encrypted reply. For custom ports, use an integer from 1024 to 65535 in the config, run setup again and reconnect. To rotate a compromised key, stop the helper, remove `channelVersion` from the private config, then run setup and reconnect each browser profile.

## Add verification-code sources (optional)

**Messages.** Enable iPhone text forwarding to this Mac. If you use this source, add **Quick Fill Mailbox.app** from your home Applications folder to System Settings → Privacy & Security → Full Disk Access. Run setup again after changing access to restart the companion. Node needs no Full Disk Access.

**Apple Mail.** Set `sources.mail` to `true` in `~/.safari-autofill/config.json`. When macOS asks, allow Quick Fill Mailbox to control Mail under Privacy & Security → Automation. The companion reads recent downloaded inbox messages through Mail.

**Gmail direct:** optional advanced setup. Set `sources.gmail` to `true`, `gmail.mode` to `direct` and `gmail.account` to the exact selected email address in the private config; restart the helper. Create your own Google Desktop OAuth client with Gmail API enabled, download its JSON, then use **Choose OAuth client JSON → Connect Gmail** in Quick Fill settings. No shared Google client is bundled. Google account, consent and verification requirements may affect availability. A configured client is different from a connected account.

**Upgrading direct Gmail to 0.7.1.** Sign in to the intended development team in Xcode Settings → Accounts so Xcode can provision the mailbox app’s private Keychain group. Quit any manually started old helper and run `npm run setup`. Setup checks that the signed mailbox can save and read a synthetic credential. It removes Quick Fill’s old local Gmail entries and cached client setup. Reimport your Desktop OAuth JSON and connect Gmail again. To invalidate a grant that may have been copied before this upgrade, remove the old app connection in your Google Account before reconnecting.

**Migrating from Gmail tab reading.** Select direct Gmail as described above or enable Apple Mail. Existing browser-mode configurations stay inactive until you select a source.

### Optional local model

Quick Fill can ask a local model to classify unfamiliar form fields. Quick Fill verifies the model server’s pinned TLS certificate before sending descriptors such as labels and placeholders. Code matching runs inside Quick Fill Mailbox. Existing plaintext model settings pause classification until you configure an authenticated endpoint.

Use a model server that handles TLS itself. An OpenSSL-enabled `llama-server` accepts the local chat requests shown below. The helper also supports `/api/chat` on TLS-enabled Ollama-compatible services with `"api": "ollama"`. Every hop to the model must be authenticated, including upstream connections when using proxies. [llama.cpp server setup](https://github.com/ggml-org/llama.cpp/tree/master/tools/server#build-with-ssl)

```sh
model_dir="$HOME/.safari-autofill/model"
mkdir -p -m 700 "$model_dir"
(umask 077; openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 \
  -nodes -days 365 -subj '/CN=Quick Fill local model' -addext 'subjectAltName=IP:127.0.0.1' \
  -keyout "$model_dir/server.key" -out "$model_dir/server.crt")
llama-server --model /absolute/path/to/your-model.gguf --alias quick-fill \
  --host 127.0.0.1 --port 11443 \
  --ssl-key-file "$model_dir/server.key" --ssl-cert-file "$model_dir/server.crt"
```

Set `ollama` in `~/.safari-autofill/config.json`. Use the actual absolute path to the public certificate file and keep the certificate and private key in a directory controlled by your macOS user. The helper needs only the public certificate.

```json
"ollama": {
  "enabled": true,
  "api": "openai",
  "url": "https://127.0.0.1:11443",
  "model": "quick-fill",
  "certificateFile": "/Users/yourname/.safari-autofill/model/server.crt"
}
```

Restart the settings helper and enable **Use the configured local model for unfamiliar fields** in Quick Fill settings. `npm run doctor` checks whether the helper loaded a valid certificate. Quick Fill verifies the server when a classification runs. Restart the helper after renewing the certificate.

Never commit the helper config, tokens, downloaded OAuth JSON, real mailbox data or diagnostic exports containing personal notes. See [privacy](../PRIVACY.md).

## Update and remove

After pulling changes, run `npm ci --ignore-scripts`, the tests and `npm run setup` again. Existing private configuration, profile and usage history are preserved. An invalid helper config stops setup with an error rather than replacing credentials.

If Safari still runs an old script in an open tab, reload that tab when convenient. To update just the login agent, or after changing the configured port, run `npm run setup -- --helper-only`. An older agent or a manually started `npm run helper` stays resident. Update both the extension and agent to get the idle memory savings.

```sh
npm run uninstall
```

Uninstall stops both per-user agents. Disconnect Gmail first to remove and revoke its saved credential. Disable Quick Fill in Safari and move Quick Fill.app and Quick Fill Mailbox.app to Trash. Your private configuration and diagnostics remain in `~/.safari-autofill`.

## Development checks

```sh
npm run check
npm test
npx playwright install chromium webkit
npm run test:browser
npm run test:extension
npm run build -- --unsigned
```

The unsigned build is only a compiler/resource check; it is never installed by the build command. `npm run build` builds a signed app without installing; add `-- --install` for a local install. Signing and public distribution are separate steps. Real provider flows and fresh-machine permission prompts still require manual validation.
