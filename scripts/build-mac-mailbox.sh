#!/bin/zsh
set -euo pipefail
cd "$(dirname "$0")/.."
dest="$1"
[[ "${dest:t}" == 'Quick Fill Mailbox.app' ]]
mkdir -p build/mailbox-swift build/mailbox-resources
node scripts/embed-mailbox-rules.mjs build/mailbox-swift/EmbeddedRules.swift
cargo build --release --locked --manifest-path native/windows/Cargo.toml --example mailbox_gmail
node --input-type=module - "$(rustc -vV | sed -n 's/^host: //p')" <<'JS'
import {writeNativeNotices} from './scripts/native-notices.mjs';
writeNativeNotices(process.cwd(), 'native/windows', process.argv[2], 'build/mailbox-resources');
JS
args=()
derived=build/mailbox-xcode
if [[ "${4:-}" == apple-mail ]]; then
  derived=build/embedded-mailbox-xcode
  args+=(PRODUCT_BUNDLE_IDENTIFIER=com.ethan.quickfill.applemail
    CODE_SIGN_ENTITLEMENTS=AppleMail.entitlements SWIFT_ACTIVE_COMPILATION_CONDITIONS=QUICKFILL_EMBEDDED_MAIL)
fi
if [[ "$2" == unsigned ]]; then
  args+=(CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO)
else
  args+=("DEVELOPMENT_TEAM=$3" -allowProvisioningUpdates)
fi
xcodebuild -project native/mac/Mailbox.xcodeproj -scheme Mailbox -configuration Release \
  -destination "platform=macOS,arch=$(uname -m)" -derivedDataPath "$derived" \
  "CONFIGURATION_BUILD_DIR=${dest:h}" "${args[@]}" build
if [[ "$2" != unsigned ]]; then
  codesign --verify --strict "$dest"
  if [[ "${4:-}" != apple-mail ]]; then [[ -s "$dest/Contents/embedded.provisionprofile" ]]; fi
fi
