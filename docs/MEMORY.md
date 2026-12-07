# Memory use on macOS

These results cover the always-running 0.5.0 helper and an earlier notification change. See [idle memory and first fill in 0.5.1](IDLE.md) for the on-demand helper.

Quick Fill 0.5.0, revisions `beff547` and `55cfd2d`, measured December 5, 2026 on an Apple M5 Pro with 48 GiB of memory, macOS 27.2, Safari 27.2, system WebKit 22625.2.8.11.9 and Node 22.23.1.

## Updated notification on one tab

Quick Fill added an estimated **37.2 MiB before sign-in** and **39.9 MiB during the first fill**. Across five fresh runs the extension filled all 50 synthetic codes correctly. Mac authentication was simulated.

| Phase | Helper | Extension background | Other WebKit overhead | Mean total | Range of trial means | Highest sample |
|---|---:|---:|---:|---:|---:|---:|
| Idle tab | 21.6 | 11.5 | 4.1 | **37.2** | 36.8–37.7 | 38.0 |
| Waiting for a code | 21.6 | 12.2 | 4.0 | **37.8** | 37.3–39.4 | 40.7 |
| First fill | 23.9 | 12.3 | 3.8 | **39.9** | 39.1–42.0 | 42.6 |
| Next nine fills | 26.0 | 12.2 | 3.9 | **42.1** | 41.2–43.7 | 46.4 |
| 30 s after the tenth fill | 28.2 | 12.6 | 4.2 | **45.1** | 43.3–46.7 | 46.8 |

Thirty seconds after the tenth fill, the mean estimate was still 7.9 MiB above its starting point. The run covers short-term retention only.

All values are MiB (1,048,576 bytes). The 1,561 readings span all five phases. The mean gives each of the five trials equal weight. The highest sample is the largest estimate from a single sampling pass for that phase, with a target interval of 100 ms. Sampling pauses between phases, including the 30-second wait after the last fill. Brief spikes can also fall between readings.

## Effect of the notification change

With the original fixed-position fill notification, the estimated mean rose to **71.9 MiB for the first fill** and **96.2 MiB for nine more fills**. The highest sample across all five original trials was **142.1 MiB**. The corresponding maximum with the updated notification was **46.8 MiB**, a **67% decrease**.

In a separate short run, WebKit's graphics process rose from roughly 5 to 99 MiB during the first fill. Removing the notification blur alone had little effect. Switching the short-lived status message to absolute positioning avoided that spike on the test page. Quick Fill keeps the message aligned as the page scrolls. Interactive controls and pages with a positioned root retain fixed positioning. The benefit depends on the page and its graphics layers.

## What the benchmark measures

Each trial launches the production helper in its own Node process and opens two isolated, single-tab hosts in the macOS WebKit engine. One loads the extension. The other runs the same form without the extension, including focus, text entry and input/change events. The order of launch alternates across trials. Neither host opens a visible browser window or uses a Safari profile.

The benchmark samples physical footprint with macOS `proc_pid_rusage`. It measures the helper and the dedicated extension background process directly. For other WebKit overhead, it subtracts the control host and its web content, networking and graphics processes from their counterparts in the host running Quick Fill. That difference includes variation between processes. The total adds all three columns at each sample. Resident size and the helper's lifetime footprint peak are available separately in the raw data. [Apple's explanation of memory footprint](https://developer.apple.com/videos/play/wwdc2021/10180/?time=183)

1. Start with 50,000 indexed historical Messages rows and an empty Apple Mail index. Sample the idle tab for three seconds.
2. Add an empty code field and sample four seconds of active waiting on the helper.
3. Deliver a 48,473-byte HTML email to the synthetic inbox, simulate approval after one second and verify the inserted code, including its leading zero.
4. Replace the form nine times, delivering a different email and verifying each fill. Sample again after 30 seconds of inactivity. No forced garbage collection.

The temporary extension copy adds the fixture settings and reports a focused, visible tab. Its production scripts perform detection, lookup and insertion. The WebKit host supplies the native approval reply. The measurements exclude the Mac authentication dialog and native extension process, the setup app, provider apps, Gmail, optional local models and the benchmark driver. They describe one small form and one machine. More tabs, larger inboxes and longer sessions can change the result.

## Installed Safari observations

Before the notification change, a separate observation sampled the installed helper, Safari’s Quick Fill background process and the hidden setup app once a second for three minutes. The sampler read process counters only.

| Installed components | Mean footprint (MiB) |
|---|---:|
| Login helper | 26.6 |
| Safari extension background | 16.7 |
| **Helper and extension background** | **43.3** |
| Hidden setup app and its WebKit processes | 61.1 |
| **All of the above** | **104.4** |

After installing the update and closing the setup app, another three-minute observation averaged **93.1 MiB** across the helper (29.6 MiB) and Safari processes labeled Quick Fill Web Extension (63.5 MiB). The combined readings ranged from 89.6 to 103.2 MiB. Two extension processes were present during the run. The native authentication process was absent in both observations.

The installed sessions had different process counts. Tab activity was uncontrolled. These measurements describe a running Mac and cannot isolate the effect of the notification change.

Neither observation captures scripts inside shared Safari tabs. Closing the last setup window exits the companion app. The installed observations and the paired WebKit estimate overlap, so adding them would count the same work twice.

## Reproduce the paired benchmark

Use macOS 15.4 or later, the Xcode command-line tools with a macOS 15.4 or newer SDK, and Node 22.13 or later. The helper uses temporary databases, a disposable token and a random loopback port. No mail permissions or accounts are required.

```sh
npm run bench:memory
npm run --silent bench:memory -- 5 --json > memory.json
```

Five pairs take about five minutes. Pass `1` instead of `5` for a smoke test. JSON includes the environment, a summary and the per-trial samples. Raw memory values are bytes. The `ms` field measures elapsed time within each phase.

To compare the two revisions, copy this checkout's `test/memory` directory into a fresh checkout of each revision and run `node test/memory/bench.mjs 5 --json` there. The benchmark itself was committed after the notification change.
