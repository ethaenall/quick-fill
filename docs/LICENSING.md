# Code and artwork

Quick Fill’s project license is **GNU Affero General Public License version 3 only** (`AGPL-3.0-only`). The [license text](../LICENSE) comes from [GNU](https://www.gnu.org/licenses/agpl-3.0.txt). Copyright © 2026 Ethan Birchenall for his contributions. Third-party material retains its own terms and notices.

Quick Fill Mailbox.app includes the project license, Rust toolchain notices and the notices for its target-specific Cargo dependencies in Contents/Resources.

## What’s in the repository

| Material | Origin and terms |
| --- | --- |
| Extension, helper, native code, tests, scripts and documentation | Quick Fill project code under AGPL-3.0-only. The [Node](../package.json), [mail reader](../native/mail-text/Cargo.toml) and [Windows](../native/windows/Cargo.toml) declarations agree. |
| Mac wrapper | Xcode/Safari extension scaffolding with Quick Fill’s Swift implementation. Building uses Apple frameworks and tools governed by the [Xcode and Apple SDKs agreement](https://www.apple.com/legal/sla/docs/xcode.pdf). The repository ships project files and source. |
| Blue slash icon | [Icon generator](../scripts/make-icons.mjs) reproduces all three extension PNGs. The Mac resource icon is identical to the 128-pixel PNG. The Mac asset catalog contains resized and framed variants. |
| Bird banner and social card | [Banner](media/quick-fill.webp) and [card](media/social.jpg) generated with OpenAI image generation for Quick Fill. [OpenAI’s terms](https://openai.com/policies/terms-of-use/) describe output rights and the possibility of similar output. |
| Demo artwork and download | [HTML, drawings and sample messages](demo/), [download button](media/demo-button.svg) and [recording script](../scripts/record-demo.mjs) are project assets. The animations and stills depict the synthetic demo. Its [builder](../scripts/build-demo.mjs) includes readable code and the full license in the offline file. |
| Mail reader binary | [WebAssembly module](../helper/lib/mail-text.wasm) built from [Rust source](../native/mail-text/src/lib.rs) without external crates. CI rebuilds it with Rust 1.98.1 and compares bytes. |

The project license covers project artwork to the extent the contributor holds licensable rights. No exclusive claim is made over generated imagery or third-party names and marks. System fonts are referenced by name. There are no bundled font files.

## Third-party code

- [Node lockfile](../package-lock.json) lists Playwright and Playwright Core under Apache-2.0 for development and tests. The Mac helper uses Node built-ins and the project’s Wasm reader.
- [Windows lockfile](../native/windows/Cargo.lock) includes packages for multiple targets. The [Windows builder](../scripts/build-windows.mjs) selects the target graph and writes each external package’s name, version, declared license and notices to `THIRD-PARTY.txt`. It stops on missing declarations or notice files. Keep this file with the executable.
- For alternatives in the current graph, choose MIT where available, then Apache-2.0. Keep additional Unicode-3.0 notices where required. The lockfile includes UEFI-only `r-efi` packages with an LGPL alternative. They are outside the Windows build graph.
- [Rust library notices for 1.98.1](../licenses/rust-1.98.1.html.gz) are a compressed copy of the toolchain’s `share/doc/rust/COPYRIGHT-library.html`, including its library dependency notices. The Windows builder expands this to `RUST-LICENSES.html`. Update the copy when changing toolchains. [Rust licensing](https://rust-lang.org/policies/licenses/)

## Redistributing a build

Include the project license, applicable third-party notices and access to the corresponding source for that exact build, including build scripts and local modifications. For public downloads, make the matching source available to recipients alongside the binary. Review additional runtime, installer and signing components if you bundle them.

The 20 commits through `aec3e60` list one author and no co-author trailers. History alone cannot establish the provenance of pre-import code or exclusive rights to generated art. Contributors should identify imported material and retain its notices. [Contribution policy](../CONTRIBUTING.md) · [Commercial licensing](../COMMERCIAL-LICENSING.md)
