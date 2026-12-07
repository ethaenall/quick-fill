import Foundation

guard let rule = MailboxPeer.requirement(for: MailboxPeer.client) else { exit(1) }
if CommandLine.arguments.count > 1 {
  guard !MailboxPeer.embeddedMail, CommandLine.arguments.count == 2 else { exit(1) }
  do {
    switch CommandLine.arguments[1] {
    case "--check-legacy-gmail", "--retire-legacy-gmail":
      let remove = CommandLine.arguments[1] == "--retire-legacy-gmail"
      exit(
        try LegacyGmail.clean(home: FileManager.default.homeDirectoryForCurrentUser, remove: remove)
          ? 0 : 2)
    case "--check-gmail-protection", "--hold-gmail-probe":
      // Diagnostics use a separate service and a random account. Neither the
      // account, service, nor bytes can be selected by the calling process.
      let store = try GmailStore(probe: true)
      let account = UUID().uuidString
      let bytes = Data("Quick Fill synthetic isolation check".utf8)
      func probe() throws {
        try store.write(bytes, account: account)
        defer { try? store.removeProbe(account) }
        guard try store.read(account) == bytes else { throw GmailStoreError.invalidRecord }
        if CommandLine.arguments[1] == "--hold-gmail-probe" {
          print(account)
          fflush(stdout)
          var descriptor = pollfd(fd: STDIN_FILENO, events: Int16(POLLIN), revents: 0)
          guard poll(&descriptor, 1, 30000) > 0, try store.read(account) == bytes else {
            throw GmailStoreError.invalidRecord
          }
        }
        try store.removeProbe(account)
        guard try store.read(account) == nil else { throw GmailStoreError.invalidRecord }
      }
      try probe()
      exit(0)
    default: exit(1)
    }
  } catch { exit(1) }
}
let broker = Broker()
#if QUICKFILL_EMBEDDED_MAIL
  let listener = NSXPCListener.service()
#else
  let listener = NSXPCListener(machServiceName: MailboxPeer.service)
  listener.setConnectionCodeSigningRequirement(rule)
#endif
listener.delegate = broker
Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { _ in broker.reap() }
listener.resume()
RunLoop.main.run()
