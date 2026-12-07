import Foundation

// This executable is signed only with dedicated fixture identifiers. It has
// neither the production service name nor access to any mailbox source.
private let clientID = "com.ethan.quickfill.fixture.client"
private let serverID = "com.ethan.quickfill.fixture.server"

final class FixtureBroker: NSObject, NSXPCListenerDelegate, MailboxProtocol {
  private let vault = CodeVault()
  func listener(_ listener: NSXPCListener, shouldAcceptNewConnection connection: NSXPCConnection)
    -> Bool
  {
    connection.exportedInterface = NSXPCInterface(with: MailboxProtocol.self)
    connection.exportedObject = self
    connection.resume()
    return true
  }
  func request(_ data: Data, withReply send: @escaping (Data) -> Void) {
    let msg = (try? JSONSerialization.jsonObject(with: data)) as? Object ?? [:]
    let reply: (Object) -> Void = { send(try! JSONSerialization.data(withJSONObject: $0)) }
    DispatchQueue.main.async {
      if msg["action"] as? String == "lookup" {
        let item = CodeMatch(
          code: "007291", source: "mail", received: Date().timeIntervalSince1970 * 1000,
          metadata: [:])
        reply(self.vault.issue(item, profile: "fixture", host: "fixture.test", policy: "fixture"))
      } else {
        self.vault.release(
          msg["handle"] as? String ?? "", profile: "fixture", host: "fixture.test",
          policy: { _ in "fixture" },
          authenticate: { $0(msg["action"] as? String == "approved-fixture") },
          reply: reply)
      }
    }
  }
}

@main struct XPCFixture {
  static func main() {
    guard CommandLine.arguments.count == 3 else { exit(1) }
    let name = CommandLine.arguments[2]
    let action = CommandLine.arguments[1]
    guard name.hasPrefix("com.ethan.quickfill.fixture.job.") else { exit(1) }
    if action == "serve" {
      let broker = FixtureBroker()
      let listener = NSXPCListener(machServiceName: name)
      listener.setConnectionCodeSigningRequirement(MailboxPeer.requirement(for: clientID)!)
      listener.delegate = broker
      listener.resume()
      withExtendedLifetime((broker, listener)) { RunLoop.main.run() }
    }
    let connection = NSXPCConnection(machServiceName: name)
    connection.setCodeSigningRequirement(MailboxPeer.requirement(for: serverID)!)
    connection.remoteObjectInterface = NSXPCInterface(with: MailboxProtocol.self)
    connection.resume()
    let proxy =
      connection.remoteObjectProxyWithErrorHandler { _ in
        exit(action == "expect-rejection" ? 0 : 2)
      } as! MailboxProtocol
    func request(_ msg: Object, _ done: @escaping (Object) -> Void) {
      proxy.request(try! JSONSerialization.data(withJSONObject: msg)) { data in
        done((try? JSONSerialization.jsonObject(with: data)) as? Object ?? [:])
      }
    }
    request(["action": "lookup"]) { receipt in
      guard action == "check", receipt["code"] == nil, let handle = receipt["handle"] as? String
      else { exit(1) }
      request(["action": "denied-fixture", "handle": handle]) { denied in
        guard denied["code"] == nil, let retry = denied["retryHandle"] as? String else { exit(1) }
        request(["action": "approved-fixture", "handle": retry]) { allowed in
          guard allowed["authorized"] as? Bool == true, allowed["code"] as? String == "007291"
          else { exit(1) }
          request(["action": "approved-fixture", "handle": retry]) { replay in
            exit(replay["code"] == nil ? 0 : 1)
          }
        }
      }
    }
    DispatchQueue.global().asyncAfter(deadline: .now() + 10) { exit(3) }
    withExtendedLifetime((connection, proxy)) { RunLoop.main.run() }
  }
}
