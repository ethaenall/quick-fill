# How long does Quick Fill wait for email?

A site has to send the email and the provider has to accept it. Quick Fill can shorten two later waits. It can ask for new mail sooner, and it can notice the code sooner after a download. The measurements below isolate those waits. Neither measures the full time from clicking **Send code** to signing in.

## Choosing a route

- **Apple Mail** works with mailboxes that sync to the Mac. Quick Fill asks Mail to refresh when a form starts waiting. If Mail is closed, Quick Fill opens it hidden first. The Mac needs permission to read the local index, and refreshing requires permission to automate Mail. If diagnostics show a `refresh` error with reason `permission`, enable Mail under **System Settings → Privacy & Security → Automation** for the helper. A successful refresh request does not mean Mail downloaded anything.
- **Direct Gmail** checks the selected mailbox alongside local sources. It bypasses Apple Mail’s download schedule. Connect it only if the codes go to that Gmail account. It requires your own Google Desktop OAuth client and [read-only mailbox permission](https://developers.google.com/workspace/gmail/api/auth/scopes). Google grants access beyond code emails. Quick Fill limits its searches to 15 recent messages with selected subject terms, including temporary PINs. Other subjects may be missed. Each check verifies the account, repeats the [filtered search](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/list) and reuses a parsed body only if its [immutable message ID](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages) still appears.
- **Gmail in Safari** is a separate opt-in that can read dated inbox previews without an OAuth client. A short preview may leave out the code. See [installation](INSTALLATION.md) for both options.

For the first 12 seconds of a new wait, the helper can request a refresh every second. After that the interval is three seconds. Overlapping forms and immediately renewed waits share the same burst. This uses more refresh requests near the start of a sign-in. Slow requests, permission errors and provider rate limits can extend the intervals. With no waiting form there is no scheduled refresh. Explicit manual checks remain available.

The helper watches the inbox index plus the specific body files or directories needed for recent messages. Those watches close when the last form stops waiting. A periodic recheck covers missed notifications. Matching, Mac approval and experimental-mode eligibility are unchanged. When a code doesn't match the site, the helper can wait up to 20 seconds for a better match before offering review.

## Time to find mail available at the provider

December 5, 2026. Apple M5 Pro, macOS 27.2, Node 22.23.1. The baseline was `fbf8190`. All messages, providers and credentials were synthetic. Times below are medians for six arrival offsets per route per build.

| Simulated route | Previous helper | Updated helper | Exact per build |
|---|---:|---:|---:|
| Apple Mail refresh and index read | 1.586 s | 0.590 s | 6/6 |
| Direct Gmail API | 1.649 s | 0.591 s | 6/6 |

Each trial starts a fresh helper and an authenticated lookup. The inbox makes the email available 250, 750, 1,250, 1,750, 2,250 or 2,750 ms into the wait. The timer runs from availability to receipt of the helper’s response. Simulated Mail is already running, honors every refresh and writes the message to SQLite 75 ms later. The Gmail fixture spends 25 ms each on profile, list and message requests. The test checks the nine-digit PIN, its source and the requirement for approval. It cannot predict server delivery, Mail throttling, real network time or Google search indexing.

## Time to use a completed download in Safari

Safari 27.2 ran the signed extension’s scripts in an isolated frame. The test simulated extension messaging, tab focus and Mac approval. The local helper and SQLite index, file operations, Safari form and server that checked the submitted values were real. No message existed when the form asked for its code. The inbox added a matching email and a newer unrelated code. Trials covered leading zeros, mixed case, temporary PINs and split inputs. All **16/16** submissions per build matched exactly and requested approval once.

Medians start when the full body and index entry are both available. Each row except the pooled row has four trials per build.

| Arrival pattern | Previous reply | Updated reply | Previous submission | Updated submission |
|---|---:|---:|---:|---:|
| Body and index together | 1.2 ms | 2.5 ms | 12.7 ms | 15.9 ms |
| Body file created later | 638.2 ms | 14.5 ms | 648.7 ms | 27.8 ms |
| Partial file completed in place | 641.3 ms | 3.3 ms | 653.2 ms | 19.1 ms |
| Full file renamed into place | 638.4 ms | 13.8 ms | 652.1 ms | 25.0 ms |
| **All 12 late bodies** | **638.4 ms** | **13.5 ms** | **652.1 ms** | **21.5 ms** |

Late bodies followed the index update by 90, 240, 490 or 710 ms. For simultaneous arrival both builds were quick, with a slightly higher updated median in this small sample. The gain comes from avoiding the periodic recheck when only the body changes. These figures and the provider figures describe separate experiments and should not be added together.

## First fill after idle

In four separate Safari trials, the test waited 26 seconds and confirmed that the helper had exited before loading the form. The synthetic message was already on disk. The median time from script startup to the final field change was **87.5 ms** (83–90 ms). The server verified **4/4** exact submissions. This included waking the helper and simulated Mac approval. It excluded extension startup and user interaction. The installed login helper also answered a health check and exited cleanly. Total Safari memory was not remeasured.

## Reproduce the historical helper measurements

These measurements predate the signed native mailbox. The 0.7.x settings helper has no HTTP code-release route. For the original synthetic fetch comparison, run the benchmark from the two revisions it measured. Its trial processes use disposable homes and cannot launch Mail.

```sh
prior=$(mktemp -d)
measured=$(mktemp -d)
git archive fbf8190 helper extension | tar -x -C "$prior"
git archive 20e3e62 | tar -x -C "$measured"
(cd "$measured" && npm run --silent bench:mail-fetch -- "$prior") > fetch.json
```

For the current architecture, `npm run test:mac` exercises the native mailbox and `npm run test:safari` checks a matching installed extension with synthetic forms. These checks do not measure provider delivery time. See [idle measurements](IDLE.md) and [release status](RELEASE-STATUS.md).
