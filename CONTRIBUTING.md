# Contributing

Quick Fill is an open-source developer preview. Please open an issue to discuss substantial architecture or security changes before implementing them.

For a suspected disclosure or approval bypass, use the [private security contact](SECURITY.md). For code or artwork from another source, include its origin, license and required notices. See the [license inventory](docs/LICENSING.md).

For a compatibility report, include macOS/Safari versions, the action attempted, expected and actual behavior, and a minimal synthetic HTML example when possible. Never include real verification codes, passwords, helper tokens, OAuth client files or mailbox contents.

Run `npm ci --ignore-scripts`, `npm run check` and `npm test` before a pull request. For browser changes install the pinned runtimes with `npx playwright install chromium webkit`, then run `npm run test:browser` and `npm run test:extension`. Changes to detection, insertion, retry state or browser messaging should include a focused regression and a browser case. Keep tests isolated from real Messages/Mail databases, Keychain items and production usage counters.

On a Mac with a signed installation matching the checkout, run `npm run test:safari`. The command opens one loopback tab in the installed Safari. Enable Quick Fill for that site, with profile suggestions and the strong-password button enabled, to run the installed-widget check. Set `QUICKFILL_APP` if the app is in a custom location. The test runs the real helper against temporary Messages and Apple Mail indexes, including synthetic HTML email files. Safari runs the installed form writer inside a separate frame. A local server accepts an exact synthetic code and checks the resulting session. The top frame checks the installed extension independently. The fixture does not exercise the extension’s approval tab or use a provider account.


Preserve the top-frame, requesting-origin, exact-host and stale-target controls. A text match is not authorization to disclose a code. Keep secrets out of logs and reject unbounded message inputs.

Public-source contributions must be compatible with AGPLv3 and include the original author's notices where relevant. Do not submit code you lack permission to contribute. This project is considering commercial dual licensing; a standard contribution does not transfer copyright or grant automatic rights to relicense someone else's work commercially. Separate permission must be resolved before a contribution enters any commercial edition.

## Working on the mail reader

Apple Mail and direct Gmail share a text scanner in `native/mail-text`. Its only input is a bounded HTML string. It runs synchronously inside the Node helper as WebAssembly. The checked-in module is ready to use on Intel and Apple Silicon Macs. Rust is required only to change or rebuild the scanner.

To reproduce the module with the compiler used in CI, run these commands from the repository root:

```sh
rustup toolchain install 1.98.1 --profile minimal --target wasm32-unknown-unknown
RUSTUP_TOOLCHAIN=1.98.1 cargo test --locked --manifest-path native/mail-text/Cargo.toml
RUSTUP_TOOLCHAIN=1.98.1 npm run build:mail-text
git diff --exit-code -- helper/lib/mail-text.wasm
```

After editing the scanner, include both the Rust source and rebuilt module in your change. `npm test` exercises the packaged module through the mail integrations.

## Refresh the offline demo

After editing the matcher, shared form writer or demo, update the small download linked in the README. From the checkout on macOS or Linux, run

```sh
npm run build:demo
(cd build && zip -X -9 ../docs/media/Quick-Fill-demo.zip Quick-Fill-demo.html)
node test/offline-demo.mjs
```

CI checks the archive against the source and opens the HTML offline in Chromium and WebKit. Run `node scripts/record-demo.mjs` if the interaction or layout changed. It needs Playwright Chromium and the WebP tools `img2webp` and `cwebp`.

## Measuring changes

The HTTP mailbox benchmark applies through 0.6.1. To reproduce those historical numbers, run `npm run bench` on each historical revision with the same Node version and machine. The benchmark creates and removes a temporary 50,000-row SQLite database and private helper configuration. It reports median and p95 timings for indexed and unindexed HTTP lookups, repeated empty responses, delivery to an already-waiting request after a WAL commit, and parsing a 52 KB HTML email. Each fixture checks the result before reporting. For a comparison against an older revision, use the same version of `test/bench.mjs` in both checkouts. Provider delivery, Safari insertion and website acceptance are outside these measurements.

Mac security regression checks use `npm run test:mac`, then `npm run build && npm run test:mac:xpc` for signed peer checks. `npm run test:safari` verifies the installed signed resources and uses only local synthetic messages.
