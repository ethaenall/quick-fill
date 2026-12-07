import CryptoKit
import Foundation

struct SourcePolicy {
  let messages: Bool, mail: Bool, direct: Bool, autoCheck: Bool
  let account: String, version: String
  let window: Double
  // An explicit Apple Mail selection is isolated from all developer config,
  // including previously configured Messages and direct Gmail accounts.
  init(appleMail: Bool) {
    messages = false
    mail = appleMail
    direct = false
    autoCheck = false
    account = ""
    version = appleMail ? "apple-mail-only-v1" : "no-sources-v1"
    window = 600000
  }
  init(home: URL, disableAppleMail: Bool = false) {
    let file = home.appendingPathComponent(".safari-autofill/config.json")
    let bytes = (try? limitedFile(file, limit: 131072)) ?? Data()
    let config = (try? JSONSerialization.jsonObject(with: bytes)) as? Object
    let s = config?["sources"] as? Object ?? [:]
    let g = config?["gmail"] as? Object ?? [:]
    messages = config != nil && s["messages"] as? Bool != false
    mail = !disableAppleMail && s["mail"] as? Bool == true
    account = (g["account"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      .lowercased()
    direct =
      !account.isEmpty && s["gmail"] as? Bool != false
      && (g["mode"] as? String ?? "browser") == "direct"
    autoCheck = g["autoCheck"] as? Bool != false
    window = min(10, max(0, config?["windowMinutes"] as? Double ?? 10)) * 60000
    version =
      SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
      + (disableAppleMail ? ".mail-off" : "")
  }
}
enum MailboxError: Error { case unavailable, invalid }
func limitedFile(_ url: URL, limit: Int) throws -> Data {
  let fd = open(url.path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
  guard fd >= 0 else { throw MailboxError.unavailable }
  let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
  var st = stat()
  guard fstat(fd, &st) == 0, st.st_mode & S_IFMT == S_IFREG, st.st_size <= limit,
    let bytes = try file.read(upToCount: limit + 1), bytes.count <= limit
  else { throw MailboxError.invalid }
  return bytes
}
