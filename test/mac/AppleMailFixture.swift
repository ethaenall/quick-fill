import Foundation

@main enum AppleMailFixture {
  static func main() throws {
    precondition(MailboxPeer.embeddedMail)
    let suite = "quickfill.fixture." + UUID().uuidString
    let preferences = UserDefaults(suiteName: suite)!
    defer { preferences.removePersistentDomain(forName: suite) }
    let home = URL(fileURLWithPath: CommandLine.arguments[1])
    let profile = UUID().uuidString
    let other = UUID().uuidString
    var reads = 0
    let broker = Broker(home: home, preferences: preferences) {
      reads += 1
      return [
        [
          "source": "mail", "text": "Campus temporary PIN\nYour temporary PIN is 054719823.",
          "senderAddress": "fixture@campus.edu",
          "receivedAt": (Date().timeIntervalSince1970 * 1000 - 1000).rounded(),
        ]
      ]
    }
    func send(_ action: String, _ owner: String, _ fields: Object = [:]) throws -> Object {
      var message = fields
      message["action"] = action
      message["profile"] = owner
      var result: Object?
      broker.request(try JSONSerialization.data(withJSONObject: message)) { data in
        result = (try? JSONSerialization.jsonObject(with: data)) as? Object
      }
      let timeout = Date().addingTimeInterval(3)
      while result == nil && timeout.timeIntervalSinceNow > 0 {
        RunLoop.current.run(until: Date().addingTimeInterval(0.01))
      }
      guard let result else { throw MailboxError.unavailable }
      return result
    }
    let target: Object = [
      "host": "admissions.campus.edu", "since": Date().timeIntervalSince1970 * 1000 - 60000,
    ]
    func verify(_ condition: Bool, line: UInt = #line) { precondition(condition, "Failed check at line " + String(line)) }
    verify(try send("appleMailSetup", profile)["enabled"] as? Bool == false)
    verify(try send("lookupAppleMailCode", profile, target)["ok"] as? Bool == false)
    verify(try send("selectAppleMail", profile, ["enabled": true])["enabled"] as? Bool == true)
    verify(try send("lookupAppleMailCode", other, target)["ok"] as? Bool == false)
    for action in [
      "lookupCode", "gmailStatus", "gmailClient", "gmailConnect", "gmailDisconnect", "checkGmail",
    ] {
      verify(try send(action, profile, target)["ok"] as? Bool == false)
    }
    verify(reads == 0)
    let match = try send("lookupAppleMailCode", profile, target)
    verify(
      match["found"] as? Bool == true && match["source"] as? String == "mail"
        && match["code"] == nil)
    let metadata = try JSONSerialization.data(withJSONObject: match)
    verify(!String(decoding: metadata, as: UTF8.self).contains("054719823"))
    verify(try send("selectAppleMail", profile, ["enabled": false])["enabled"] as? Bool == false)
    verify(try send("lookupAppleMailCode", profile, target)["ok"] as? Bool == false)
    verify(reads == 1)
    print(
      "PASS bundled Apple Mail source: explicit per-profile selection, synthetic locked match, opt-out, other sources unavailable"
    )
  }
}
