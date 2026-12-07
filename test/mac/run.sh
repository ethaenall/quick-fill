#!/bin/zsh
set -euo pipefail
cd "$(dirname "$0")/../.."
mkdir -p build/mailbox-tests
node scripts/embed-mailbox-rules.mjs build/mailbox-tests/EmbeddedRules.swift
xcrun swiftc -swift-version 5 native/mac/{Vault,LocalMail}.swift build/mailbox-tests/EmbeddedRules.swift test/mac/main.swift -o build/mailbox-tests/fixture
build/mailbox-tests/fixture
