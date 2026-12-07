#!/bin/zsh
set -euo pipefail
cd "$(dirname "$0")/../.."
app="${1:-$PWD/xcode/build/Build/Products/Debug/Quick Fill Mailbox.app}"
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
codesign --verify --strict "$app"
[[ -s "$app/Contents/embedded.provisionprofile" ]]
team=$(codesign -dvv "$app" 2>&1 | sed -n 's/^TeamIdentifier=//p')
codesign -d --extract-certificates="$dir/cert" "$app"
identity=$(openssl x509 -in "$dir/cert0" -inform DER -noout -fingerprint -sha1 | cut -d= -f2 | tr -d :)
xcrun swiftc test/mac/GmailDenied.swift -o "$dir/reader"
codesign -f --options runtime -s "$identity" -i com.ethan.quickfill.fixture.unrelated "$dir/reader"
python3 - "$app/Contents/MacOS/QuickFillMailbox" "$dir/reader" "$team" <<'PY'
import select, subprocess, sys, uuid
owner, reader, team = sys.argv[1:]
with subprocess.Popen([owner,'--hold-gmail-probe'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as app:
    try:
        if not select.select([app.stdout],[],[],10)[0]:
            raise RuntimeError('Mailbox timed out creating its synthetic item')
        account = app.stdout.readline().strip()
        uuid.UUID(account)
        subprocess.run([reader,team,account], check=True, timeout=8)
        cli = subprocess.run(['/usr/bin/security','find-generic-password','-s','com.ethan.quickfill.mailbox.synthetic-probe',
                              '-a',account,'-w'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5)
        if cli.returncode != 44:  # errSecItemNotFound
            raise RuntimeError('Unexpected result from file-based Keychain lookup')
    finally:
        app.stdin.close()
    if app.wait(timeout=10) != 0:
        raise RuntimeError('Mailbox failed its final read and removal check')
print('PASS signed owner wrote and read the synthetic credential, sibling and CLI denied, owner deleted it')
PY
