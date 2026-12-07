#!/bin/zsh
# Package Safari and its on-demand Apple Mail reader in one movable application.
set -euo pipefail
cd "$(dirname "$0")/.."
root="$PWD/build/mac-app"
mkdir -p "$root"
# The package is created in a temporary directory, then replaced after verification.
scratch=$(mktemp -d "$root/stage.XXXXXX")
trap 'rm -rf "$scratch"' EXIT
mode="${1:-preview}"
if (( $# > 1 )); then print -u2 'Choose one Mac build mode.'; exit 2; fi
case "$mode" in
  preview|--unsigned|--developer-id|--release) ;;
  *) print -u2 'Usage: npm run build:mac-app -- [--unsigned | --developer-id | --release]'; exit 2 ;;
esac
if [[ "$mode" == --release && -z "${QUICKFILL_NOTARY_PROFILE:-}" ]]; then
  print -u2 'Set QUICKFILL_NOTARY_PROFILE to the publisher’s notarytool Keychain profile.'; exit 1
fi
sign_args=()
identity=unsigned
team=""
if [[ "$mode" == --unsigned ]]; then
  sign_args+=(CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO)
else
  team="${DEVELOPMENT_TEAM:-}"
  identity="${QUICKFILL_SIGNING_IDENTITY:-Apple Development}"
  if [[ -z "$team" ]]; then
    if [[ -d '/Applications/Quick Fill.app' ]] && codesign --verify --strict '/Applications/Quick Fill.app' 2>/dev/null; then
      team=$(codesign -dv '/Applications/Quick Fill.app' 2>&1 | sed -n 's/^TeamIdentifier=//p')
    else
      teams=("${(@f)$(security find-identity -v -p codesigning | sed -n 's/.*Apple Development:.*(\([A-Z0-9]*\)).*/\1/p' | sort -u)}")
      if (( ${#teams} == 1 )); then team="$teams[1]"; fi
    fi
  fi
  if [[ -z "$team" ]]; then print -u2 'Set DEVELOPMENT_TEAM to the signing team.'; exit 1; fi
  if [[ "$mode" == --developer-id || "$mode" == --release ]]; then
    signer_hashes=("${(@f)$(security find-identity -v -p codesigning | awk -v team="($team)" 'index($0, "Developer ID Application:") && index($0, team) {print $2}')}")
    if [[ -z "${signer_hashes[1]}" ]]; then
      print -u2 'No valid Developer ID Application identity found for the selected Quick Fill team.'; exit 1
    fi
    identity="$signer_hashes[1]"
    if [[ -n "${QUICKFILL_SIGNING_IDENTITY:-}" ]]; then
      if (( ! ${signer_hashes[(Ie)$QUICKFILL_SIGNING_IDENTITY]} )); then
        print -u2 'Choose a Developer ID identity fingerprint belonging to DEVELOPMENT_TEAM.'; exit 1
      fi
      identity="$QUICKFILL_SIGNING_IDENTITY"
    fi
  fi
  sign_args+=("DEVELOPMENT_TEAM=$team" CODE_SIGN_STYLE=Manual "CODE_SIGN_IDENTITY=$identity")
fi
service=com.ethan.quickfill.applemail
xcodebuild -project 'xcode/Quick Fill/Quick Fill.xcodeproj' -scheme 'Quick Fill' -configuration Release \
  -destination "platform=macOS,arch=$(uname -m)" -derivedDataPath "$root/xcode" \
  CODE_SIGN_INJECT_BASE_ENTITLEMENTS=NO SWIFT_ACTIVE_COMPILATION_CONDITIONS=QUICKFILL_EMBEDDED_MAIL QF_EXTENSION_ENTITLEMENTS=AppleMail.entitlements "${sign_args[@]}" build
app="$scratch/Quick Fill.app"
ditto "$root/xcode/Build/Products/Release/Quick Fill.app" "$app"
extension="$app/Contents/PlugIns/Quick Fill Extension.appex"
reader="$extension/Contents/XPCServices/$service.xpc"
mkdir -p "${reader:h}"
zsh scripts/build-mac-mailbox.sh "$scratch/Quick Fill Mailbox.app" unsigned "$team" apple-mail
mv "$scratch/Quick Fill Mailbox.app" "$reader"
plist="$reader/Contents/Info.plist"
/usr/libexec/PlistBuddy -c 'Set :CFBundlePackageType XPC!' -c 'Delete :LSUIElement' \
  -c 'Add :XPCService dict' -c 'Add :XPCService:ServiceType string Application' \
  -c 'Add :XPCService:RunLoopType string NSRunLoop' -c 'Add :XPCService:JoinExistingSession bool true' "$plist"
if [[ "$identity" == unsigned ]]; then
  # The development/CI compiler check never produces an installable archive.
  print 'Unsigned standalone application compiled and assembled.'
  exit 0
fi
codesign -d --extract-certificates="$scratch/cert" "$app/Contents/PlugIns/Quick Fill Extension.appex"
signer=$(openssl x509 -inform DER -in "$scratch/cert0" -noout -fingerprint -sha1 | cut -d= -f2 | tr -d :)
sign=(--sign "$signer" --options runtime)
requirement="anchor apple generic and certificate leaf[subject.OU] = \"$team\" and !(entitlement[\"com.apple.security.get-task-allow\"] exists)"
archive=Quick-Fill-Mac.zip
if [[ "$mode" == --developer-id || "$mode" == --release ]]; then
  sign+=(--timestamp)
  requirement+=" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"
  archive=Quick-Fill-Mac-Candidate.zip
fi
codesign -f "${sign[@]}" --entitlements native/mac/AppleMail.entitlements "$reader"
codesign -f "${sign[@]}" --entitlements 'xcode/Quick Fill/Quick Fill Extension/AppleMail.entitlements' "$extension"
codesign -d --entitlements - --xml "$app" > "$scratch/wrapper.plist"
codesign -f "${sign[@]}" --entitlements "$scratch/wrapper.plist" "$app"
codesign --verify --deep --strict "$app"
for entry in "$reader" "$extension" "$app"; do
  id=com.ethan.quickfill
  [[ "$entry" == *.xpc ]] && id="$service"
  [[ "$entry" == *.appex ]] && id=com.ethan.quickfill.Extension
  codesign --verify --strict -R="$requirement and identifier \"$id\"" "$entry"
done
ditto -c -k --sequesterRsrc --keepParent "$app" "$scratch/candidate.zip"
if [[ "$mode" == --release ]]; then
  xcrun notarytool submit "$scratch/candidate.zip" --keychain-profile "$QUICKFILL_NOTARY_PROFILE" --wait --output-format json > "$scratch/notary.json"
  if [[ "$(plutil -extract status raw "$scratch/notary.json")" != Accepted ]]; then
    print -u2 'Apple did not accept the submitted archive.'; exit 1
  fi
  xcrun stapler staple "$app"
  archive=Quick-Fill-Mac-Release.zip
  ditto -c -k --sequesterRsrc --keepParent "$app" "$scratch/stapled.zip"
  mv "$scratch/stapled.zip" "$scratch/candidate.zip"
  ditto -x -k "$scratch/candidate.zip" "$scratch/verify"
  unpacked="$scratch/verify/Quick Fill.app"
  codesign --verify --deep --strict "$unpacked"
  xcrun stapler validate "$unpacked"
  spctl --assess --type execute "$unpacked"
fi
mv -f "$scratch/candidate.zip" "$root/$archive"
print "Signed archive: $root/$archive"
