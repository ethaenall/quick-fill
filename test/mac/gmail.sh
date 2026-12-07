#!/bin/zsh
set -euo pipefail
cd "$(dirname "$0")/../.."
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
# Build the final crate with its test-only, in-process fake HTTP provider.
# Use a separate target directory so no shipping build can link the fixture.
CARGO_TARGET_DIR="$PWD/build/mailbox-fixture-rust" cargo rustc --manifest-path native/windows/Cargo.toml \
  --locked --example mailbox_gmail -- --cfg test >"$dir/rust.log" 2>&1 || { cat "$dir/rust.log"; exit 1; }
xcrun swiftc -swift-version 5 -suppress-warnings native/mac/{Peer,Vault,SourcePolicy,GmailStore,Gmail}.swift \
  test/mac/GmailFixture.swift build/mailbox-fixture-rust/debug/examples/libmailbox_gmail.a \
  -framework SystemConfiguration -o "$dir/test"
"$dir/test" "$dir"
node scripts/embed-mailbox-rules.mjs "$dir/EmbeddedRules.swift"
xcrun swiftc -swift-version 5 -suppress-warnings -D QUICKFILL_EMBEDDED_MAIL \
  native/mac/{Peer,Vault,SourcePolicy,LocalMail,GmailStore,Gmail,Broker}.swift \
  "$dir/EmbeddedRules.swift" test/mac/AppleMailFixture.swift build/mailbox-fixture-rust/debug/examples/libmailbox_gmail.a \
  -framework SystemConfiguration -o "$dir/apple-mail"
"$dir/apple-mail" "$dir"
