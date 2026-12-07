import Foundation
import SafariServices

final class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {
  func beginRequest(with context: NSExtensionContext) {
    let item = context.inputItems.first as? NSExtensionItem
    func reply(_ value: [String: Any]) {
      let out = NSExtensionItem()
      out.userInfo = [SFExtensionMessageKey: value]
      context.completeRequest(returningItems: [out], completionHandler: nil)
    }
    guard var msg = item?.userInfo?[SFExtensionMessageKey] as? [String: Any],
      let action = msg["action"] as? String,
      [
        "lookupCode", "authorizeCode", "unlockForFill", "cancelFill", "testCodeUnlock",
        "appleMailSetup", "selectAppleMail", "lookupAppleMailCode",
        "getCodePolicy", "checkGmail", "invalidateCodes", "gmailStatus", "gmailClient",
        "gmailConnect", "gmailDisconnect",
      ].contains(action),
      let rule = MailboxPeer.requirement(for: MailboxPeer.service)
    else {
      reply(["ok": false, "reason": "auth-unavailable"])
      return
    }
    if let reported = item?.userInfo?[SFExtensionProfileKey] {
      guard
        let profile = (reported as? UUID) ?? (reported as? String).flatMap(UUID.init(uuidString:))
      else {
        reply(["ok": false, "reason": "invalid-profile"])
        return
      }
      msg["profile"] = profile.uuidString
    } else {
      msg["profile"] = "default"
    }
    guard let data = try? JSONSerialization.data(withJSONObject: msg), data.count <= 100000 else {
      reply(["ok": false])
      return
    }
    #if QUICKFILL_EMBEDDED_MAIL
      let connection = NSXPCConnection(serviceName: MailboxPeer.service)
    #else
      let connection = NSXPCConnection(machServiceName: MailboxPeer.service)
    #endif
    connection.remoteObjectInterface = NSXPCInterface(with: MailboxProtocol.self)
    connection.setCodeSigningRequirement(rule)
    let finishLock = NSLock()
    var completed = false
    func finish(_ result: [String: Any]) {
      finishLock.lock()
      guard !completed else {
        finishLock.unlock()
        return
      }
      completed = true
      finishLock.unlock()
      connection.invalidate()
      if action == "appleMailSetup" {
        var setup = result
        setup["embedded"] = MailboxPeer.embeddedMail
        reply(setup)
      } else {
        reply(result)
      }
    }
    connection.invalidationHandler = { finish(["ok": false, "reason": "mailbox-offline"]) }
    connection.interruptionHandler = connection.invalidationHandler
    connection.resume()
    guard
      let service = connection.remoteObjectProxyWithErrorHandler({ _ in
        finish(["ok": false, "reason": "mailbox-offline"])
      }) as? MailboxProtocol
    else {
      finish(["ok": false, "reason": "mailbox-offline"])
      return
    }
    service.request(data) { response in
      finish((try? JSONSerialization.jsonObject(with: response)) as? [String: Any] ?? ["ok": false])
    }
  }
}
