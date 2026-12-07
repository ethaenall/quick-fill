import Foundation
import Security

private final class FixtureStore: GmailStorage {
  var records: [String: Data] = [:]
  func read(_ account: String) throws -> Data? { records[account] }
  func write(_ bytes: Data, account: String) throws { records[account] = bytes }
}

private func require(_ valid: Bool, _ name: String) throws {
  if !valid { throw NSError(domain: "Fixture: " + name, code: 1) }
}

@main enum Fixture {
  static func main() throws {
    let home = URL(fileURLWithPath: CommandLine.arguments[1])
    try legacy(home)
    let on = SourcePolicy(appleMail: true), off = SourcePolicy(appleMail: false)
    try require(on.mail && !on.direct && !on.messages && on.account.isEmpty, "standalone reads only Apple Mail")
    try require(!off.mail && !off.direct && !off.messages && on.version != off.version, "opt-out invalidates receipts")
    try oauth()
    try snapshots()
    print(
      "PASS disposable legacy Keychain cleanup, Gmail OAuth, Inbox snapshot freshness and receipt revocation"
    )
  }

  static func legacy(_ home: URL) throws {
    let path = home.appendingPathComponent("fixture.keychain-db")
    var chain: SecKeychain?
    let password = "disposable-fixture"
    let created = SecKeychainCreate(
      path.path, UInt32(password.utf8.count), password, false, nil, &chain)
    guard created == errSecSuccess, let chain else { throw GmailStoreError.unavailable(created) }
    defer { SecKeychainDelete(chain) }
    func query(_ service: String, _ account: String) -> [String: Any] {
      [
        kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
        kSecAttrAccount as String: account, kSecUseDataProtectionKeychain as String: false,
      ]
    }
    let old = "com.ethan.quickfill.gmail"
    for (service, account) in [(old, "one"), (old, "two"), ("unrelated.fixture", "keep")] {
      var q = query(service, account)
      q[kSecUseKeychain as String] = chain
      q[kSecValueData as String] = Data("synthetic".utf8)
      let status = SecItemAdd(q as CFDictionary, nil)
      guard status == errSecSuccess else { throw GmailStoreError.unavailable(status) }
    }
    let config = home.appendingPathComponent(".safari-autofill")
    try FileManager.default.createDirectory(at: config, withIntermediateDirectories: true)
    let file = config.appendingPathComponent("gmail-client.json")
    try Data("synthetic client".utf8).write(to: file)
    func clean(_ remove: Bool) throws -> Bool {
      try LegacyGmail.clean(home: home, remove: remove, keychain: chain)
    }
    try require(try !clean(false), "legacy detected")
    try require(try clean(true), "retirement")
    try require(try clean(false) && clean(true), "repeat retirement")
    try require(!FileManager.default.fileExists(atPath: file.path), "client file removed")
    var sentinel = query("unrelated.fixture", "keep")
    sentinel[kSecMatchSearchList as String] = [chain]
    try require(
      SecItemCopyMatching(sentinel as CFDictionary, nil) == errSecSuccess, "unrelated item survives"
    )
  }

  static func oauth() throws {
    let store = FixtureStore()
    let work = DispatchQueue(label: "fixture.mailbox")
    let reader = GmailReader(store: store, work: work)
    let account = "tester@example.test"
    let client: Object = [
      "installed": [
        "client_id": "synthetic.apps.googleusercontent.com", "client_secret": "fixture-secret",
      ]
    ]
    let sealed = GmailReader(store: nil, work: work)
    try require(
      sealed.status(account)["error"] as? String == "credential-store-error", "unavailable keychain"
    )
    do {
      _ = try sealed.configure(client, account: account)
      throw MailboxError.invalid
    } catch GmailStoreError.identity {}
    try require(
      try reader.configure(["web": [:]], account: account)["ok"] as? Bool == false,
      "reject web clients")
    try require(try reader.configure(client, account: account)["ok"] as? Bool == true, "configured")
    func authorize(_ email: String, cancel: Bool = false, changeSelection: Bool = false) throws {
      let announced = DispatchSemaphore(value: 0)
      let done = DispatchSemaphore(value: 0)
      var reply: Object = [:]
      var selected = true
      try work.sync {
        try reader.connect(
          email, stillSelected: { selected },
          reply: {
            reply = $0
            announced.signal()
          }, finished: { done.signal() })
      }
      try require(announced.wait(timeout: .now() + 4) == .success, "consent reply")
      let value = work.sync { reply }
      try require(Set(value.keys) == ["ok", "authorizationUrl", "expiresAt"], "URL-only reply")
      guard let link = value["authorizationUrl"] as? String, let url = URLComponents(string: link),
        url.host == "accounts.google.com", let items = url.queryItems,
        let target = items.first(where: { $0.name == "redirect_uri" })?.value,
        let state = items.first(where: { $0.name == "state" })?.value,
        var callback = URLComponents(string: target), callback.host == "127.0.0.1"
      else { throw MailboxError.invalid }
      try require(
        work.sync { reader.status(email)["state"] as? String == "connecting" }, "pending state")
      if cancel {
        _ = try work.sync { try reader.disconnect(email) }
      } else {
        if changeSelection { work.sync { selected = false } }
        // The sole socket used in this test is Rust's loopback callback.
        func send(_ nonce: String, expected: String) throws {
          callback.path = "/"
          callback.queryItems = [
            URLQueryItem(name: "state", value: nonce), URLQueryItem(name: "code", value: "code"),
          ]
          let proc = Process()
          let pipe = Pipe()
          proc.executableURL = URL(fileURLWithPath: "/usr/bin/curl")
          proc.arguments = [
            "-q", "--noproxy", "*", "--max-time", "3", "--silent", "-o", "/dev/null", "-w",
            "%{http_code}", callback.url!.absoluteString,
          ]
          proc.standardOutput = pipe
          try proc.run()
          proc.waitUntilExit()
          let status = String(
            decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
          try require(proc.terminationStatus == 0 && status == expected, "loopback callback status")
        }
        try send("invalid-state", expected: "400")
        try send(state, expected: "200")
      }
      try require(done.wait(timeout: .now() + 4) == .success, "OAuth finished")
    }
    try authorize(account, cancel: true)
    try require(reader.credentialID(account).isEmpty, "canceled consent")
    try authorize(account, changeSelection: true)
    try require(reader.credentialID(account).isEmpty, "selection change")
    try authorize(account)
    let saved = try JSONSerialization.jsonObject(with: store.records[account]!) as! Object
    try require(
      Set(saved.keys) == ["provider", "account", "clientId", "clientSecret", "scope", "refresh"],
      "persist only setup and refresh")
    try require(saved["refresh"] as? String == "issued-token", "saved refresh")
    let status = reader.status(account)
    try require(
      status["connected"] as? Bool == true
        && Set(status.keys).isDisjoint(with: saved.keys.filter { $0 != "account" }),
      "status metadata")
    let rows = reader.rows(account)
    let rotated = try JSONSerialization.jsonObject(with: store.records[account]!) as! Object
    try require(
      rotated["refresh"] as? String == "rotated-token" && Set(rotated.keys) == Set(saved.keys),
      "rotated token persisted without access token")
    try require(
      rows.count == 1 && rows[0]["messageId"] as? String == "verified"
        && (rows[0]["text"] as? String)?.contains("054719823") == true,
      "Inbox message returned and moved-out message discarded")
    let other = "different@example.test"
    _ = try reader.configure(client, account: other)
    try authorize(other)
    try require(
      reader.status(other)["error"] as? String == "account-mismatch"
        && reader.credentialID(other).isEmpty, "wrong Gmail account")
    try require(try reader.disconnect(account)["warning"] == nil, "revoke")
    try require(
      reader.credentialID(account).isEmpty && reader.rows(account).isEmpty, "disconnected")
  }

  static func snapshots() throws {
    let store = FixtureStore()
    let work = DispatchQueue(label: "fixture.mailbox.snapshots")
    let account = "fixture@example.test", host = "admissions.campus.edu"
    let start = ContinuousClock.now
    var now = start
    let received: Double = 1_800_000_000_000
    let first: Object = ["source": "gmail", "messageId": "first", "receivedAt": received]
    let second: Object = ["source": "gmail", "messageId": "second", "receivedAt": received]
    var inbox = [first, second]
    var polls = 0, success = true
    let reader = GmailReader(store: store, work: work, now: { now }) { record in
      polls += 1
      return ["ok": success, "record": record, "rows": inbox]
    }
    try store.write(
      JSONSerialization.data(withJSONObject: [
        "provider": "gmail", "account": account, "clientId": "synthetic.apps.googleusercontent.com",
        "clientSecret": "fixture-secret", "refresh": "fixture-refresh",
        "scope": "https://www.googleapis.com/auth/gmail.readonly",
      ]), account: account)
    let vault = CodeVault(now: { received + 1_000 + Double(start.duration(to: now).components.seconds) * 1_000 })
    func binding(_ match: CodeMatch) -> String? {
      guard let id = match.metadata["messageId"] as? String else { return nil }
      return reader.snapshot?.membershipID(
        id, account: account, credential: reader.credentialID(account), now: now)?.uuidString
    }
    func issue(_ row: Object) throws -> String {
      // The two fixtures share a timestamp and code. Their message IDs separate them.
      let match = CodeMatch(code: "005719823", source: "gmail", received: received, metadata: row)
      guard let policy = binding(match) else { throw MailboxError.invalid }
      let receipt = vault.issue(match, profile: "fixture", host: host, policy: policy)
      try require(receipt["messageId"] == nil && receipt["code"] == nil, "receipt keeps mail identity private")
      guard let handle = receipt["handle"] as? String else { throw MailboxError.invalid }
      return handle
    }
    func redeem(_ handle: String) -> Object {
      var result = Object()
      vault.release(handle, profile: "fixture", host: host, policy: binding, authenticate: { $0(true) }) {
        result = $0
      }
      return result
    }

    try require(reader.available(account, automatic: false).isEmpty && polls == 0, "manual lookup does not poll")
    try require(reader.rows(account).count == 2 && polls == 1, "explicit check reads synthetic Inbox")
    try require(reader.available(account, automatic: false).count == 2 && polls == 1, "manual uses fresh snapshot")

    let continuous = try issue(second)
    now = now.advanced(by: .seconds(3))
    try require(reader.available(account, automatic: true).count == 2 && polls == 2, "routine passive check")
    try require(redeem(continuous)["code"] as? String == "005719823", "routine check preserves live receipt")

    let dropped = try issue(first), retained = try issue(second), pending = try issue(first)
    var complete: ((Bool) -> Void)?, result: Object?
    vault.release(pending, profile: "fixture", host: host, policy: binding, authenticate: { complete = $0 }) {
      result = $0
    }
    try require(complete != nil && result == nil, "authorization pending")
    inbox = [second]
    now = now.advanced(by: .seconds(3))
    try require(reader.available(account, automatic: true).count == 1 && polls == 3, "latest Inbox drops first message")
    try require(redeem(dropped)["reason"] as? String == "expired", "dropped message cannot start approval")
    try require(redeem(retained)["code"] as? String == "005719823", "same-code message retains its receipt")
    inbox = [first, second]
    now = now.advanced(by: .seconds(3))
    _ = reader.rows(account)
    complete?(true)
    try require(result?["reason"] as? String == "expired" && result?["code"] == nil, "reappearance cannot restore pending approval")
    try require(try redeem(issue(first))["code"] as? String == "005719823", "reintroduced mail can get a new receipt")

    let stale = try issue(first)
    now = now.advanced(by: .seconds(60))
    try require(reader.available(account, automatic: false).isEmpty && polls == 4, "stale snapshot requires a new explicit check")
    try require(redeem(stale)["reason"] as? String == "expired", "snapshot expires before receipt lifetime")

    _ = reader.rows(account)
    let failed = try issue(first)
    success = false
    now = now.advanced(by: .seconds(3))
    try require(reader.available(account, automatic: true).isEmpty, "failed check cannot return prior rows")
    try require(redeem(failed)["reason"] as? String == "expired", "failed check revokes prior receipt")
  }
}
