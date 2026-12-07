#!/bin/sh
set -eu
cd "$(dirname "$0")/../native/mail-text"
target_dir="${CARGO_TARGET_DIR:-target}"
cargo build --locked --release --target wasm32-unknown-unknown --target-dir "$target_dir"
install -m 644 "$target_dir/wasm32-unknown-unknown/release/quick_fill_mail_text.wasm" ../../helper/lib/mail-text.wasm
