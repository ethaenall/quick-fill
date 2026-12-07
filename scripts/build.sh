#!/bin/zsh
# Build the checked-in project; never regenerate or overwrite native sources.
set -euo pipefail
cd "$(dirname "$0")/.."
INSTALL=0
UNSIGNED=0
for arg in "$@"; do
  case "$arg" in
    --install) INSTALL=1 ;;
    --unsigned) UNSIGNED=1 ;;
    *) print -u2 "Usage: npm run build -- [--install | --unsigned]"; exit 2 ;;
  esac
done
if (( UNSIGNED && INSTALL )); then print -u2 'Unsigned builds are for build verification only.'; exit 2; fi
if (( INSTALL )); then exec node scripts/setup.mjs; fi
if ! xcrun --find xcodebuild >/dev/null 2>&1; then print -u2 'Install Xcode and open it once before building Quick Fill.'; exit 1; fi
ARGS=()
if (( UNSIGNED )); then
  ARGS+=(CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO)
else
  TEAM="${DEVELOPMENT_TEAM:-}"
  if [[ -z "$TEAM" ]]; then
    TEAMS=("${(@f)$(security find-identity -v -p codesigning | sed -n 's/.*Apple Development:.*(\([A-Z0-9]*\)).*/\1/p' | sort -u)}")
    for installed in "/Applications/Quick Fill.app" "$HOME/Applications/Quick Fill.app"; do
      if [[ -d "$installed" ]] && codesign --verify --strict "$installed" 2>/dev/null; then
        TEAM=$(codesign -dv "$installed" 2>&1 | sed -n 's/^TeamIdentifier=\([A-Z0-9]\{10\}\)$/\1/p')
        [[ -n "$TEAM" ]] && break
      fi
    done
    if [[ -z "$TEAM" ]] && (( ${#TEAMS} == 1 )); then TEAM="$TEAMS[1]"; fi
  fi
  if [[ -z "$TEAM" ]]; then print -u2 'Choose your Apple development team: DEVELOPMENT_TEAM=YOUR_TEAM_ID npm run setup. See docs/INSTALLATION.md.'; exit 1; fi
  ARGS+=("DEVELOPMENT_TEAM=$TEAM" CODE_SIGN_STYLE=Automatic -allowProvisioningUpdates)
fi
xcodebuild -project 'xcode/Quick Fill/Quick Fill.xcodeproj' -scheme 'Quick Fill' -configuration Debug \
  -derivedDataPath xcode/build build "${ARGS[@]}"
BUILT="$PWD/xcode/build/Build/Products/Debug/Quick Fill.app"
mailbox="$PWD/xcode/build/Build/Products/Debug/Quick Fill Mailbox.app"
signer=unsigned
if (( !UNSIGNED )); then
  certdir=$(mktemp -d)
  trap 'rm -rf "$certdir"' EXIT
  codesign -d --extract-certificates="$certdir/cert" "$BUILT/Contents/PlugIns/Quick Fill Extension.appex"
  signer=$(openssl x509 -in "$certdir/cert0" -inform DER -noout -fingerprint -sha1 | cut -d= -f2 | tr -d :)
fi
zsh scripts/build-mac-mailbox.sh "$mailbox" "$signer" "${TEAM:-}"
if (( !UNSIGNED )); then
  # Test the same requirement string that the XPC peers will install.
  checkdir=$(mktemp -d "$certdir/peer.XXXXXX")
  cat > "$checkdir/main.swift" <<'SWIFT'
import Foundation
guard CommandLine.arguments.count == 2,
      let rule = MailboxPeer.requirement(for: CommandLine.arguments[1]) else { exit(1) }
print(rule)
SWIFT
  xcrun swiftc native/mac/Peer.swift "$checkdir/main.swift" -o "$checkdir/check"
  codesign -s "$signer" --options runtime "$checkdir/check"
  for target in "$mailbox" "$BUILT/Contents/PlugIns/Quick Fill Extension.appex"; do
    id=$(codesign -dvv "$target" 2>&1 | sed -n 's/^Identifier=//p')
    rule=$("$checkdir/check" "$id")
    codesign --verify --strict -R="$rule" "$target"
    if codesign --verify -R="$rule" "$checkdir/check" 2>/dev/null; then
      print -u2 "Peer requirement accepted an unrelated process"; exit 1
    fi
  done
fi
print "Built: $BUILT"
