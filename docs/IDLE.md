# Idle memory and first fill in Quick Fill 0.5.1

December 5, 2026 · Apple M5 Pro · 48 GiB · macOS and Safari 27.2 · WebKit 22625.2.8.11.9 · Node 22.23.1

Compared 0.5.0 (`452301a`) with 0.5.1 build 7 (`14ba3cf`). The updated login agent keeps a local socket available while Node exits between requests. The extension stops reporting routine page scans and starts the first scan after a quiet period without a timer. These changes leave the code matching, authentication and destination checks in place.

## Installed Safari

Each version had two three-minute observations. The test opened a local page with a new-password field, verified that the installed extension displayed its widget, then sampled macOS physical footprint once a second. The password field stayed empty. No lookup, message or credential was needed for the memory test. The setup app stayed closed.

| Mean physical footprint | 0.5.0 | 0.5.1 |
|---|---:|---:|
| Login helper | 33.2 MiB | 0.0 MiB |
| Safari processes named Quick Fill Web Extension | 10.8 MiB | 28.7 MiB |
| **Combined** | **43.9 MiB** | **28.7 MiB** |
| Individual run means | 47.1, 40.8 MiB | 29.8, 27.6 MiB |
| Samples with a running helper | 360 / 360 | 0 / 360 |

The helper was already running before the original observations and used an average of 33.2 MiB. When it exits there is no Node process to count. Safari can keep one or more Web Extension processes running independently. The combined mean was 35% lower in these sessions. That comparison includes variation in the number of Safari processes, other open tabs and tab visibility. The fixture reported visible for 47 of 360 readings before and 0 after. Safari can throttle the visibility reports while hidden. The raw records include the age of each report. The second benchmark below controls for tab count.

These observations exclude scripts inside shared tabs and the small operating-system cost of maintaining the socket. They do not measure the entire Safari application. In two earlier sessions with the on-demand helper, before the final scan scheduling change, the same dedicated processes averaged 4.6 MiB. During the upgrade an older tab continued to send scan reports. That transitional observation is separate from both versions.

The updated observations overlapped a separate Safari fixture that used an isolated helper. Its helper and frame were excluded from the process totals. In a separate one-minute follow-up with no other benchmark running, the helper stayed asleep and Safari's Quick Fill processes averaged 34.2 MiB. The tab opened in front but reported visible for only one of the 60 samples. A subsequent `doctor` check woke the installed helper, which returned to sleep with exit code 0.

## One tab in system WebKit

For each version, five fresh pairs of invisible WebKit hosts loaded the same page with and without the extension. The helper received a health check. After 45 seconds of inactivity the benchmark sampled each pair every 100 ms for three seconds. It subtracts the control host, web content, networking and graphics costs from the corresponding processes with the extension, then adds dedicated helper and extension background memory. Trial means have equal weight. This estimates the extra cost of Quick Fill including tab overhead. It overlaps with the Safari figures above.

| Mean extra footprint | 0.5.0 | 0.5.1 |
|---|---:|---:|
| Helper | 20.8 MiB | 0.0 MiB |
| Extension background | 11.0 MiB | 0.0 MiB |
| Remaining WebKit difference | 4.2 MiB | 2.6 MiB |
| **Total** | **36.0 MiB** | **2.6 MiB** |

This was a **93% reduction** on the sample page. In the updated trials, both dedicated processes exited. The content script could still detect the new field. Subtracting processes in two separate hosts introduces some measurement noise. All memory columns use MiB (1,048,576 bytes) and macOS `ri_phys_footprint`.

## First fill after idle

| Timing scope | 0.5.0 median (range) | 0.5.1 median (range) | Exact per version |
|---|---:|---:|---:|
| Safari with simulated extension APIs | 82 ms (19–125) | 136 ms (89–180) | 12 / 12 |
| WebKit with real extension messaging | 102 ms (41–861) | 306 ms (273–438) | 5 / 5 |

**Safari.** The browser ran the signed build's scripts in an isolated frame with synthetic extension APIs. The baseline ran matching scripts from the previous checkout. Each pair waited 26 seconds, confirmed the test agent had no PID, and placed two HTML messages in a temporary Apple Mail index. The first had a matching .edu sender. The newer one contained an unrelated code. The two builds took turns going first. The timer started when the script took over the form and stopped on the final change event. A local server checked every submitted character and exactly one simulated unlock. Cases covered leading zeros, mixed case, nine-digit temporary PINs and six separate inputs. This measurement includes a real wake of the isolated login agent but excludes Safari extension process startup. Safari reported 0 baseline and 0 updated frames visible. The fixture simulates an active, focused HTTPS tab regardless of visibility.

**WebKit.** Each idle memory trial then delivered a 48,473-byte HTML email to a temporary inbox alongside 50,000 synthetic historical Messages rows. The timer ran from inserting a code field to its change event. The system WebKit extension controller handled real tab and background messages. Each trial checked the leading-zero field value again after 300 ms. The updated timings include waking both the extension background and Node. An intermediate build (`ad43c0c`) that still scheduled the first scan on a timer had a 658 ms median and a 1,128 ms maximum in a separate five-trial run. The final build uses a microtask for the first scan while still coalescing changes on busy pages.

Two additional Safari pairs checked a single leading-zero code outside the main timing series. With both frames visibly in front, the baseline took 38 ms and the updated build took 130 ms. With both frames hidden, the times were 63 ms and 135 ms. All four submissions were exact.

Both tests used synthetic messages already present at the time of lookup. Native approval returned immediately. Times exclude delivery, Touch ID or password entry and real provider acceptance. These small samples cannot establish a worst-case response time.

In the separate installed Safari regression suite, the focus-restoration case failed once. The full suite then passed twice with the same code, including that case. The cause of the first failure is unconfirmed. One timing attempt also timed out before completing its first trial. The reported timing series is the complete rerun.

## Reproduce on macOS

Install the signed extension and on-demand agent. Enable Quick Fill on the local test site and leave the password suggestion on for the Safari idle test. Close setup and avoid other extension activity. Keep Safari visible for the timing and focus tests. The WebKit harness needs macOS 15.4 or later.

```sh
npm run --silent bench:safari-idle > safari-idle.json
npm run --silent bench:safari-wake -- 12 > safari-wake.json
npm run --silent bench:memory -- 5 --idle --json > webkit-idle.json
```

For a short foreground check, run `npm run bench:safari-idle -- 60 --foreground` or `QF_BENCH_FOREGROUND=1 npm run bench:safari-wake -- 1`. The recorded visibility flag indicates whether the fixture was actually visible.

To compare Safari fill times, pass the path to an extracted copy of `452301a` after the trial count. For the old WebKit run, copy the current `test/memory` directory into that copy and run `node test/memory/bench.mjs 5 --idle-resident --json`. To observe the old installed Safari memory cost, run the idle script against the older installed version. The two timing tests create unique temporary launch agents, private test folders and disposable credentials. Their helper paths never point to a personal inbox.

## When the helper stays awake

macOS owns the loopback listener. Node closes its copy after 15 seconds without connections. HTTP keep-alive can add a few seconds. Active requests, model work, Gmail authorization and unexpired Gmail rows keep the process available. Status checks also wake it. Running the helper manually bypasses this idle behavior. See [installation](INSTALLATION.md) for upgrades and [the previous benchmark](MEMORY.md) for the notification memory change and active fills.
