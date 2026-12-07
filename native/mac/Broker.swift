import AppKit
import JavaScriptCore
import LocalAuthentication
import Security

final class Broker: NSObject, NSXPCListenerDelegate, MailboxProtocol {
  private let vault = CodeVault()
  private let home: URL
  private let preferences: UserDefaults
  private let inbox: () -> [Object]
  private let gmail: GmailReader
  // Publish completed Inbox checks on the main queue that owns the vault.
  private var gmailSnapshot: GmailSnapshot?
  private var adminOperations = 0
  private var revision = UUID()
  private var reading = false
  private var lastActivity = Date()
  func reap() {
    vault.prune()
    if !reading && adminOperations == 0 && active == nil
      && Date().timeIntervalSince(lastActivity) > 125
    {
      exit(0)
    }
  }
  private var active: (String, String, LAContext)?
  private let work: DispatchQueue
  init(
    home: URL = FileManager.default.homeDirectoryForCurrentUser,
    preferences: UserDefaults = .standard,
    inbox: @escaping () -> [Object] = LocalMail.inbox
  ) {
    self.home = home
    self.preferences = preferences
    self.inbox = inbox
    let queue = DispatchQueue(label: "quickfill.mailbox.sources", qos: .userInitiated)
    work = queue
    gmail = GmailReader(store: try? GmailStore(), work: queue)
    super.init()
  }
  private lazy var rules: JSContext = {
    let context = JSContext()!
    context.evaluateScript(embeddedRules)
    return context
  }()
  func listener(_ listener: NSXPCListener, shouldAcceptNewConnection c: NSXPCConnection) -> Bool {
    #if QUICKFILL_EMBEDDED_MAIL
      // The singleton service listener requires the pin on each incoming
      // connection. Set it before exporting or accepting any messages.
      guard let rule = MailboxPeer.requirement(for: MailboxPeer.client) else { return false }
      c.setCodeSigningRequirement(rule)
    #endif
    c.exportedInterface = NSXPCInterface(with: MailboxProtocol.self)
    c.exportedObject = self
    c.resume()
    return true
  }
  func request(_ data: Data, withReply send: @escaping (Data) -> Void) {
    func reply(_ obj: Object) { send((try? JSONSerialization.data(withJSONObject: obj)) ?? Data()) }
    guard data.count <= 100000,
      let msg = (try? JSONSerialization.jsonObject(with: data)) as? Object,
      let profile = msg["profile"] as? String,
      profile == "default" || UUID(uuidString: profile) != nil,
      let action = msg["action"] as? String
    else {
      reply(["ok": false])
      return
    }
    DispatchQueue.main.async {
      self.lastActivity = Date()
      let key = "appleMailOnly." + profile
      // The bundled reader handles only explicitly enabled Apple Mail. It has
      // no route to developer-configured sources or Gmail administration.
      if MailboxPeer.embeddedMail
        && [
          "lookupCode", "checkGmail", "gmailStatus", "gmailClient", "gmailConnect",
          "gmailDisconnect",
        ].contains(action)
      {
        reply(["ok": false, "reason": "unsupported"])
        return
      }
      let policy = self.sourcePolicy(profile)
      switch action {
      case "appleMailSetup", "selectAppleMail":
        if action == "selectAppleMail" {
          guard let enabled = msg["enabled"] as? Bool else {
            reply(["ok": false])
            return
          }
          self.preferences.set(enabled, forKey: key)
          if let (_, owner, ctx) = self.active, owner == profile {
            self.active = nil
            ctx.invalidate()
          }
          self.revision = UUID()
          self.gmailSnapshot = nil
          self.work.async { self.gmail.clear() }
          self.vault.invalidate()
        }
        reply([
          "ok": true, "enabled": self.preferences.bool(forKey: key),
          "embedded": MailboxPeer.embeddedMail,
        ])
      case "getCodePolicy":
        reply(["ok": true, "available": Self.access(LAContext()) != nil, "riskMode": false])
      case "testCodeUnlock":
        self.approve("test Quick Fill code protection", id: UUID().uuidString, profile: profile) {
          ok in
          reply(["ok": ok, "tested": ok, "reason": ok ? "" : "auth-cancelled"])
        }
      case "cancelFill":
        if let (id, owner, auth) = self.active, id == msg["id"] as? String, owner == profile {
          self.active = nil
          auth.invalidate()
        }
        reply(["ok": true])
      case "invalidateCodes":
        if let (_, owner, ctx) = self.active, owner == profile {
          self.active = nil
          ctx.invalidate()
        }
        self.revision = UUID()
        self.gmailSnapshot = nil
        self.work.async { self.gmail.clear() }
        self.vault.invalidate()
        reply(["ok": true])
      case "gmailStatus", "gmailClient", "gmailConnect", "gmailDisconnect":
        let account = policy.account
        if action != "gmailStatus"
          && (account.isEmpty || account.count > 254
            || (!policy.direct && action != "gmailDisconnect"))
        {
          reply(["ok": false, "error": "invalid-account"])
          return
        }
        if action != "gmailStatus" {
          self.revision = UUID()
          self.gmailSnapshot = nil
          self.vault.invalidate()
        }
        self.adminOperations += 1
        let finish = { DispatchQueue.main.async { self.adminOperations -= 1 } }
        self.work.async {
          do {
            switch action {
            case "gmailStatus": reply(["ok": true, "api": self.gmail.status(account)])
            case "gmailClient":
              reply(try self.gmail.configure(msg["client"] as? Object ?? [:], account: account))
            case "gmailDisconnect": reply(try self.gmail.disconnect(account))
            default:
              try self.gmail.connect(
                account,
                stillSelected: {
                  let p = self.sourcePolicy(profile)
                  return p.direct && p.account == account && p.version == policy.version
                }, reply: reply, finished: finish)
              return
            }
          } catch { reply(["ok": false, "error": "credential-store-error"]) }
          finish()
        }
      case "checkGmail":
        guard policy.direct, !self.reading else {
          reply(["ok": false])
          return
        }
        self.reading = true
        let version = self.revision
        self.work.async {
          _ = self.gmail.rows(policy.account)
          let ok = self.gmail.lastCheckOK
          let snapshot = self.gmail.snapshot
          DispatchQueue.main.async {
            self.reading = false
            guard version == self.revision else {
              reply(["ok": false, "state": "unavailable"])
              return
            }
            self.gmailSnapshot = snapshot
            reply([
              "ok": ok, "state": ok ? "ready" : "unavailable",
              "checkedAt": Date().timeIntervalSince1970 * 1000,
            ])
          }
        }
      case "lookupCode", "lookupAppleMailCode", "unlockForFill", "authorizeCode":
        guard let host = msg["host"] as? String, !host.isEmpty, host.utf8.count <= 253,
          host.range(of: "^[a-z0-9.-]+$", options: .regularExpression) != nil
        else {
          reply(["ok": false])
          return
        }
        if action == "lookupAppleMailCode" && !self.preferences.bool(forKey: key) {
          reply(["ok": false, "reason": "source-disabled"])
          return
        }
        if action == "lookupCode" || action == "lookupAppleMailCode" {
          self.lookup(msg, profile: profile, host: host, policy: policy, reply: reply)
        } else {
          guard let handle = msg["handle"] as? String, let id = msg["id"] as? String,
            UUID(uuidString: id) != nil,
            NSWorkspace.shared.frontmostApplication?.bundleIdentifier == "com.apple.Safari"
          else {
            reply(["ok": false, "reason": "inactive"])
            return
          }
          self.vault.release(
            handle, profile: profile, host: host,
            policy: { self.policyID(self.sourcePolicy(profile), for: $0) },
            authenticate: { done in
              self.approve(
                "release a verification code for " + host, id: id, profile: profile, done)
            }, reply: reply)
        }
      default: reply(["ok": false, "reason": "unsupported"])
      }
    }
  }
  private func sourcePolicy(_ profile: String) -> SourcePolicy {
    let selection = preferences.object(forKey: "appleMailOnly." + profile) as? Bool
    if selection == true || MailboxPeer.embeddedMail {
      return SourcePolicy(appleMail: selection == true)
    }
    return SourcePolicy(home: home, disableAppleMail: selection == false)
  }

  private func policyID(_ p: SourcePolicy, for match: CodeMatch) -> String? {
    guard match.source == "gmail" else { return p.version }
    let age = Date().timeIntervalSince1970 * 1000 - match.received
    guard p.direct, age >= 0, age < p.window,
      let messageID = match.metadata["messageId"] as? String,
      let member = gmailSnapshot?.membershipID(
        messageID, account: p.account, credential: gmail.credentialID(p.account))
    else { return nil }
    return p.version + member.uuidString
  }
  private func lookup(
    _ msg: Object, profile: String, host: String, policy: SourcePolicy,
    reply: @escaping (Object) -> Void
  ) {
    let now = Date().timeIntervalSince1970 * 1000
    let since = max(now - policy.window, msg["since"] as? Double ?? now)
    let passive = msg["passive"] as? Bool == true
    let rawTrusted = (msg["trustedSender"] as? String ?? "").lowercased()
    let trustedSender =
      rawTrusted.utf8.count <= 253 && rawTrusted.contains(".")
      && rawTrusted.range(
        of: "^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$",
        options: .regularExpression) != nil
      ? rawTrusted : ""
    if passive
      && rules.objectForKeyedSubscript("canPromptAt")?.call(withArguments: [host, trustedSender])?
        .toBool() != true
    {
      reply(["ok": true, "found": false, "manualOnly": true])
      return
    }
    guard !reading else {
      reply(["ok": true, "found": false])
      return
    }
    reading = true
    let version = revision
    // AppleScript executes on the main thread. The mailbox list is fixed
    // by the signed program and contains no caller-selected path or script.
    let mail = policy.mail ? inbox() : []
    work.async {
      var rows = mail
      if policy.messages {
        rows += LocalMail.messages(
          database: self.home.appendingPathComponent("Library/Messages/chat.db"), since: since)
      }
      if policy.direct {
        rows += self.gmail.available(policy.account, automatic: policy.autoCheck)
      }
      let gmailSnapshot = policy.direct ? self.gmail.snapshot : nil
      DispatchQueue.main.async {
        self.reading = false
        if version == self.revision && policy.direct { self.gmailSnapshot = gmailSnapshot }
        guard version == self.revision, self.sourcePolicy(profile).version == policy.version,
          let m = self.rules.objectForKeyedSubscript("chooseMailboxCandidate")?.call(
            withArguments: [
              rows, host, since, passive, Date().timeIntervalSince1970 * 1000, trustedSender,
            ])?
            .toDictionary() as? Object,
          let code = m["code"] as? String, let source = m["source"] as? String,
          let received = m["receivedAt"] as? Double
        else {
          reply(["ok": true, "found": false])
          return
        }
        let match = CodeMatch(code: code, source: source, received: received, metadata: m)
        guard let binding = self.policyID(policy, for: match) else {
          reply(["ok": true, "found": false])
          return
        }
        let receipt = self.vault.issue(
          match, profile: profile, host: host, policy: binding)
        reply(receipt.merging(["ok": true]) { _, new in new })
      }
    }
  }
  private static func access(_ ctx: LAContext) -> SecAccessControl? {
    guard ctx.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) else { return nil }
    let bio =
      ctx.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
      && ctx.biometryType == .touchID
    return SecAccessControlCreateWithFlags(
      nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
      bio ? [.biometryAny, .devicePasscode, .or] : .devicePasscode, nil)
  }
  private func approve(
    _ reason: String, id: String, profile: String, _ finish: @escaping (Bool) -> Void
  ) {
    let ctx = LAContext()
    ctx.touchIDAuthenticationAllowableReuseDuration = 0
    guard active == nil, let access = Self.access(ctx) else {
      finish(false)
      return
    }
    active = (id, profile, ctx)
    ctx.evaluateAccessControl(access, operation: .useItem, localizedReason: reason) { success, _ in
      DispatchQueue.main.async {
        let current = self.active?.2 === ctx
        if current { self.active = nil }
        ctx.invalidate()
        finish(
          current && success
            && NSWorkspace.shared.frontmostApplication?.bundleIdentifier == "com.apple.Safari")
      }
    }
  }
}
