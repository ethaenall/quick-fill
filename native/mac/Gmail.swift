import CryptoKit
import Foundation

@_silgen_name("qf_gmail_poll") private func pollGmail(_ input: UnsafePointer<CChar>)
  -> UnsafeMutablePointer<CChar>?
@_silgen_name("qf_gmail_free") private func freeGmail(_ output: UnsafeMutablePointer<CChar>)
private typealias OAuthEvent =
  @convention(c) (UnsafeMutableRawPointer, UnsafePointer<CChar>?) -> Bool
@_silgen_name("qf_gmail_connect") private func connectGmail(
  _ input: UnsafePointer<CChar>, _ context: UnsafeMutableRawPointer, _ event: OAuthEvent
) -> UnsafeMutablePointer<CChar>?
@_silgen_name("qf_gmail_revoke") private func revokeGmail(_ token: UnsafePointer<CChar>) -> Bool

private let gmailScope = "https://www.googleapis.com/auth/gmail.readonly"

private final class OAuthAttempt {
  let lock = NSLock()
  private var cancelled = false
  let account: String
  var announced = false  // accessed only on the mailbox work queue
  var announce: (String) -> Void = { _ in }
  init(account: String) { self.account = account }
  func cancel() { lock.withLock { cancelled = true } }
  var live: Bool { lock.withLock { !cancelled } }
}
private let oauthEvent: OAuthEvent = { context, pointer in
  let attempt = Unmanaged<OAuthAttempt>.fromOpaque(context).takeUnretainedValue()
  guard attempt.live else { return false }
  if let pointer { attempt.announce(String(cString: pointer)) }
  return true
}

struct GmailSnapshot {
  private let account: String
  private let credential: String
  private let checkedAt: ContinuousClock.Instant
  private let membership: [String: UUID]

  init(
    account: String, credential: String, checkedAt: ContinuousClock.Instant,
    messageIDs: [String], previous: GmailSnapshot?
  ) {
    self.account = account
    self.credential = credential
    self.checkedAt = checkedAt
    var membership = [String: UUID]()
    // Bind receipts to uninterrupted membership across fresh Inbox checks.
    for id in messageIDs {
      membership[id] =
        previous?.membershipID(id, account: account, credential: credential, now: checkedAt)
        ?? UUID()
    }
    self.membership = membership
  }

  func isCurrent(account: String, credential: String, now: ContinuousClock.Instant) -> Bool {
    let age = checkedAt.duration(to: now)
    return self.account == account && self.credential == credential && !credential.isEmpty
      && age >= .zero && age < .seconds(60)
  }

  func membershipID(
    _ id: String, account: String, credential: String,
    now: ContinuousClock.Instant = .now
  ) -> UUID? {
    isCurrent(account: account, credential: credential, now: now) ? membership[id] : nil
  }
}

final class GmailReader {
  private let store: GmailStorage?
  private let work: DispatchQueue
  private let now: () -> ContinuousClock.Instant
  private let poll: (Object) -> Object?
  private var attempt: OAuthAttempt?
  private var lastError: (account: String, reason: String)?
  private var cached: Object?
  private var recent: [Object] = []
  private var lastPoll: (account: String, instant: ContinuousClock.Instant, date: Date)?
  private(set) var lastCheckOK = false
  private var cachedIdentity = ""
  private(set) var snapshot: GmailSnapshot?
  init(
    store: GmailStorage?, work: DispatchQueue,
    now: @escaping () -> ContinuousClock.Instant = { .now }, poll: ((Object) -> Object?)? = nil
  ) {
    self.store = store
    self.work = work
    self.now = now
    self.poll = poll ?? Self.pollNative
  }

  private func saved(_ account: String) throws -> (Object, Data)? {
    guard let store else { throw GmailStoreError.identity }
    guard let bytes = try store.read(account) else { return nil }
    guard let record = try JSONSerialization.jsonObject(with: bytes) as? Object,
      record["provider"] as? String == "gmail", record["account"] as? String == account,
      record["clientId"] is String, record["clientSecret"] is String
    else { throw GmailStoreError.invalidRecord }
    return (record, bytes)
  }
  private func save(_ record: Object) throws {
    guard let store, let account = record["account"] as? String else {
      throw GmailStoreError.identity
    }
    try store.write(
      try JSONSerialization.data(withJSONObject: record, options: .sortedKeys), account: account)
  }
  private func hash(_ bytes: Data) -> String {
    SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
  }
  func credentialID(_ account: String) -> String {
    guard let (r, data) = try? saved(account), r["refresh"] is String else { return "" }
    return hash(data)
  }
  func clear() {
    cached = nil
    recent = []
    lastPoll = nil
    cachedIdentity = ""
    lastCheckOK = false
    snapshot = nil
  }
  func available(_ account: String, automatic: Bool) -> [Object] {
    let time = now()
    let age = lastPoll?.instant.duration(to: time)
    let throttled = lastPoll?.account == account && age.map { $0 >= .zero && $0 < .seconds(3) } == true
    if automatic && !throttled { return rows(account) }
    return snapshot?.isCurrent(account: account, credential: credentialID(account), now: time) == true
      ? recent : []
  }
  private static func nativeResult(_ raw: UnsafeMutablePointer<CChar>?) -> Object? {
    guard let raw else { return nil }
    defer { freeGmail(raw) }
    return (try? JSONSerialization.jsonObject(with: Data(bytes: raw, count: strlen(raw))))
      as? Object
  }
  private static func pollNative(_ record: Object) -> Object? {
    guard let bytes = try? JSONSerialization.data(withJSONObject: record),
      let input = String(data: bytes, encoding: .utf8)
    else { return nil }
    return nativeResult(input.withCString(pollGmail))
  }
  func rows(_ account: String) -> [Object] {
    let identity = cachedIdentity
    let previous = snapshot
    lastCheckOK = false
    cachedIdentity = ""
    snapshot = nil
    let started = now()
    lastPoll = (account, started, Date())
    recent = []
    guard let (stored, data) = try? saved(account), stored["refresh"] is String,
      stored["scope"] as? String == gmailScope
    else {
      cached = nil
      return []
    }
    let record = identity == hash(data) ? (cached ?? stored) : stored
    guard let r = poll(record), let updated = r["record"] as? Object,
      let rotated = updated["refresh"] as? String, (try? saved(account))?.1 == data
    else {
      cached = nil
      return []
    }
    if rotated != stored["refresh"] as? String {
      var next = stored
      next["refresh"] = rotated
      do { try save(next) } catch {
        clear()
        return []
      }
    }
    cached = updated
    cachedIdentity = credentialID(account)
    lastCheckOK = r["ok"] as? Bool == true
    guard lastCheckOK, !cachedIdentity.isEmpty else { return [] }
    recent = (r["rows"] as? [Object] ?? []).filter {
      $0["source"] as? String == "gmail" && ($0["messageId"] as? String)?.isEmpty == false
    }
    snapshot = GmailSnapshot(
      account: account, credential: cachedIdentity, checkedAt: started,
      messageIDs: recent.compactMap { $0["messageId"] as? String }, previous: previous)
    return recent
  }

  func status(_ account: String) -> Object {
    do {
      let record = account.isEmpty ? nil : try saved(account)?.0
      let connected = record?["refresh"] is String
      var data: Object = [
        "account": account, "configured": record != nil, "credentialPresent": connected,
        "connected": connected,
        "state": attempt?.account == account
          ? "connecting"
          : connected ? "connected" : record == nil ? "unconfigured" : "disconnected",
        "checkedAt": lastPoll?.account == account && lastCheckOK
          ? (lastPoll?.date.timeIntervalSince1970 ?? 0) * 1000 : 0,
      ]
      if lastError?.account == account { data["error"] = lastError?.reason }
      return data
    } catch {
      return [
        "account": account, "configured": false, "connected": false, "state": "error",
        "error": "credential-store-error",
      ]
    }
  }
  private func clientRecord(_ input: Object, account: String) -> Object? {
    guard input["web"] == nil else { return nil }
    let client = input["installed"] as? Object ?? input
    guard let id = (client["client_id"] ?? client["clientId"]) as? String,
      let secret = (client["client_secret"] ?? client["clientSecret"]) as? String,
      id.count <= 256,
      id.range(
        of: #"^[a-zA-Z0-9._-]+\.apps\.googleusercontent\.com\z"#, options: .regularExpression)
        != nil,
      secret.range(of: #"^[a-zA-Z0-9._-]{8,256}\z"#, options: .regularExpression) != nil
    else { return nil }
    return ["provider": "gmail", "account": account, "clientId": id, "clientSecret": secret]
  }
  // All credential mutations and source polls run on work, except the bounded
  // OAuth callback wait. No response to Safari contains a provider token.
  func configure(_ input: Object, account: String) throws -> Object {
    guard let next = clientRecord(input, account: account) else {
      return ["ok": false, "error": "invalid-client"]
    }
    let previous = try saved(account)?.0
    if previous?["clientId"] as? String == next["clientId"] as? String
      && previous?["clientSecret"] as? String == next["clientSecret"] as? String
    {
      return ["ok": true, "configured": true]
    }
    if attempt?.account == account { attempt?.cancel() }
    try save(next)
    clear()
    lastError = nil
    return revoke(previous, base: ["ok": true, "configured": true])
  }
  func disconnect(_ account: String) throws -> Object {
    if attempt?.account == account { attempt?.cancel() }
    let previous = try saved(account)?.0
    if var client = previous {
      client.removeValue(forKey: "refresh")
      client.removeValue(forKey: "scope")
      try save(client)
    }
    clear()
    lastError = nil
    return revoke(previous, base: ["ok": true])
  }
  private func revoke(_ record: Object?, base: Object) -> Object {
    var result = base
    if let token = record?["refresh"] as? String, !token.withCString(revokeGmail) {
      result["warning"] = "revocation-failed"
    }
    return result
  }

  func connect(
    _ account: String, stillSelected: @escaping () -> Bool, reply: @escaping (Object) -> Void,
    finished: @escaping () -> Void
  ) throws {
    guard attempt == nil else {
      reply(["ok": false, "error": "authorization-pending"])
      finished()
      return
    }
    guard let (previous, version) = try saved(account) else {
      reply(["ok": false, "error": "not-configured"])
      finished()
      return
    }
    let setup = previous.filter {
      ["account", "provider", "clientId", "clientSecret"].contains($0.key)
    }
    let input = String(decoding: try JSONSerialization.data(withJSONObject: setup), as: UTF8.self)
    let flight = OAuthAttempt(account: account)
    flight.announce = { [weak flight] url in
      guard let flight else { return }
      self.work.async {
        guard self.attempt === flight, flight.live, stillSelected(),
          let u = URLComponents(string: url), u.scheme == "https", u.host == "accounts.google.com",
          u.path == "/o/oauth2/v2/auth", u.port == nil, u.user == nil, u.password == nil
        else { return }
        flight.announced = true
        reply([
          "ok": true, "authorizationUrl": url,
          "expiresAt": (Date().timeIntervalSince1970 + 240) * 1000,
        ])
      }
    }
    attempt = flight
    lastError = nil
    DispatchQueue.global(qos: .userInitiated).async {
      let result = Self.nativeResult(
        input.withCString {
          connectGmail($0, Unmanaged.passUnretained(flight).toOpaque(), oauthEvent)
        })
      self.work.async {
        defer {
          self.attempt = nil
          finished()
        }
        let active = flight.live && stillSelected()
        var reason = result?["error"] as? String ?? "authorization-failed"
        if let record = result, let token = record["refresh"] as? String {
          if active && record["account"] as? String == account
            && record["scope"] as? String == gmailScope && (try? self.saved(account))?.1 == version
          {
            do {
              var next = setup
              next["scope"] = gmailScope
              next["refresh"] = token
              try self.save(next)
              self.clear()
              self.lastError = nil
              return
            } catch { reason = "credential-store-error" }
          }
          if self.revoke(record, base: [:])["warning"] != nil { reason = "revocation-failed" }
        }
        if active { self.lastError = (account, reason) }
        if !flight.announced {
          reply(["ok": false, "error": active ? reason : "authorization-cancelled"])
        }
      }
    }
  }
}
