#!/bin/zsh
set -euo pipefail
cd "$(dirname "$0")/../.."
# Use the signing certificate from the supplied app. The fixture has its own
# bundle IDs and service name and never starts the supplied application.
built="${1:-$PWD/xcode/build/Build/Products/Debug/Quick Fill Mailbox.app}"
dir=$(mktemp -d)
label="com.ethan.quickfill.fixture.job.$(uuidgen)"
domain="gui/$(id -u)"
trap 'launchctl bootout "$domain/$label" 2>/dev/null || true; rm -rf "$dir"' EXIT
codesign --verify --strict "$built"
codesign -d --extract-certificates="$dir/cert" "$built"
signer=$(openssl x509 -in "$dir/cert0" -inform DER -noout -fingerprint -sha1 | cut -d= -f2 | tr -d :)
xcrun swiftc native/mac/{Peer,Vault}.swift test/mac/XPCFixture.swift -o "$dir/object"
for role in server client unrelated; do
  cp "$dir/object" "$dir/$role"
  codesign -f --options runtime -s "$signer" -i "com.ethan.quickfill.fixture.$role" "$dir/$role"
done
node --input-type=module - "$dir" "$label" <<'JS'
import fs from 'node:fs';
const [dir,label] = process.argv.slice(2);
fs.writeFileSync(dir+'/job.plist', JSON.stringify({Label:label,MachServices:{[label]:true},ProgramArguments:[dir+'/server','serve',label]}),{mode:0o600});
JS
plutil -convert xml1 "$dir/job.plist"
launchctl bootstrap "$domain" "$dir/job.plist"
"$dir/client" check "$label"
"$dir/unrelated" expect-rejection "$label"
print 'PASS signed XPC fixture: matching client accepted, unrelated client rejected, denial withheld code, approval released once'
