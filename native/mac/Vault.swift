import Foundation

typealias Object = [String: Any]

struct CodeMatch {
  let code: String
  let source: String
  let received: Double
  let metadata: Object
}

// Access is confined to the main queue. The public receipt contains no message,
// sender-controlled strings or code. The secret never enters browser storage.
final class CodeVault {
  struct Entry {
    let profile: String, host: String, policy: String
    let match: CodeMatch
    let expires: Double
  }
  private var entries = [String: Entry]()
  private let now: () -> Double
  init(now: @escaping () -> Double = { Date().timeIntervalSince1970 * 1000 }) { self.now = now }
  private var generation: UInt64 = 0
  func invalidate() {
    generation &+= 1
    entries.removeAll()
  }

  func prune() { entries = entries.filter { $0.value.expires > now() } }
  func issue(_ m: CodeMatch, profile: String, host: String, policy: String) -> Object {
    prune()
    let expiry = min(now() + 120_000, m.received + 600_000)
    guard expiry > now(), m.received <= now(),
      m.code.range(of: "^(?:[a-zA-Z0-9]{4,8}|[0-9]{9})$", options: .regularExpression) != nil
    else { return ["found": false] }
    if entries.count >= 64, let oldest = entries.min(by: { $0.value.expires < $1.value.expires }) {
      entries.removeValue(forKey: oldest.key)
    }
    let id = UUID().uuidString
    entries[id] = Entry(profile: profile, host: host, policy: policy, match: m, expires: expiry)
    var result: Object = [
      "found": true, "handle": id, "length": m.code.count, "source": m.source,
      "receivedAt": m.received,
    ]
    for key in ["brandMatch", "promptFill", "passiveMatch", "browserPreview"] {
      if let value = m.metadata[key] as? Bool { result[key] = value }
    }
    if m.metadata["boundHost"] as? String == host { result["boundHost"] = host }
    return result
  }
  func release(
    _ handle: String, profile: String, host: String, policy: @escaping (CodeMatch) -> String?,
    authenticate: (@escaping (Bool) -> Void) -> Void, reply: @escaping (Object) -> Void
  ) {
    prune()
    guard let e = entries.removeValue(forKey: handle), e.host == host, e.profile == profile,
      e.policy == policy(e.match)
    else {
      reply(["ok": false, "reason": "expired"])
      return
    }
    // Claim first. Cancellation, expiry, config changes and replay all fail closed.
    let version = generation
    authenticate { verified in
      guard version == self.generation, self.now() < e.expires, e.policy == policy(e.match)
      else {
        reply(["ok": false, "reason": "expired"])
        return
      }
      guard verified else {
        // A deliberate retry in the same review must verify again.
        // Rotate the handle without extending the original deadline.
        let retry = UUID().uuidString
        self.prune()
        if self.entries.count < 64 { self.entries[retry] = e }
        reply(["ok": false, "reason": "auth-cancelled", "retryHandle": retry])
        return
      }
      reply(["ok": true, "authorized": true, "code": e.match.code])
    }
  }
}
