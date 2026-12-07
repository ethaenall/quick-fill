// Built only by test/mac/run.sh. This target has no production Mach service,
// Keychain reader, provider client, or code-signing identity.
import Foundation
import JavaScriptCore
import SQLite3

func expect(_ ok: @autoclosure () -> Bool, _ label: String) {
  if !ok() {
    FileHandle.standardError.write(Data(("FAIL " + label + "\n").utf8))
    exit(1)
  }
}
let context = JSContext()!
context.evaluateScript(embeddedRules)
expect(context.exception == nil, "mailbox rules compile in JavaScriptCore")
let now = floor(Date().timeIntervalSince1970 * 1000)
func choose(_ rows: [Object], _ host: String, passive: Bool = false, trustedSender: String = "") -> CodeMatch? {
  guard
    let data = context.objectForKeyedSubscript("chooseMailboxCandidate")?
      .call(withArguments: [rows, host, now - 600000, passive, now, trustedSender])?.toDictionary() as? Object,
    let code = data["code"] as? String, let time = data["receivedAt"] as? Double,
    let source = data["source"] as? String
  else { return nil }
  return CodeMatch(code: code, source: source, received: time, metadata: data)
}
if CommandLine.arguments.last == "--fixture" {
  let data = FileHandle.standardInput.readDataToEndOfFile()
  let obj = try JSONSerialization.jsonObject(with: data) as! Object
  var result: Object = ["found": false, "autoFill": false]
  let host = obj["host"] as! String
  if let match = choose(obj["rows"] as! [Object], host) {
    let vault = CodeVault()
    let receipt = vault.issue(match, profile: "synthetic", host: host, policy: "test")
    expect(receipt["code"] == nil, "lookup returned secret")
    if let id = receipt["handle"] as? String {
      vault.release(
        id, profile: "synthetic", host: host, policy: { _ in "test" },
        authenticate: { $0(obj["approved"] as? Bool == true) }
      ) { release in
        if let code = release["code"] {
          result = [
            "found": true, "code": code, "autoFill": false, "source": match.source,
            "brandMatch": true, "promptFill": receipt["promptFill"] ?? false,
          ]
        }
      }
    }
  }
  FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: result))
  exit(0)
}
let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: false)
defer { try? FileManager.default.removeItem(at: dir) }
let dbURL = dir.appendingPathComponent("fixture.sqlite")
var db: OpaquePointer?
expect(sqlite3_open(dbURL.path, &db) == SQLITE_OK, "create synthetic database")
let stamp = Int64(now - 978_307_200_000 - 1000) * 1_000_000
let sql = """
  CREATE TABLE message(text TEXT, attributedBody BLOB, date INTEGER, is_from_me INTEGER);
  INSERT INTO message VALUES('Your GitHub login code is 007531',null,\(stamp),0);
  INSERT INTO message VALUES('Your GitHub login code is 777777',null,\(stamp),1);
  """
expect(sqlite3_exec(db, sql, nil, nil, nil) == SQLITE_OK, "seed synthetic data")
sqlite3_close(db)
let rows = LocalMail.messages(database: dbURL, since: now - 5000)
expect(rows.count == 1, "only incoming messages")
guard let match = choose(rows, "github.com", passive: true) else {
  fatalError("missing synthetic Messages match")
}
expect(match.code == "007531" && match.source == "messages", "leading zero preserved")
expect(choose(rows, "example.org", passive: true) == nil, "different host")
let email: Object = [
  "text": "Campus portal temporary PIN: 004812739", "source": "mail",
  "senderAddress": "fixture@campus.edu", "receivedAt": now - 1000,
]
expect(
  choose([email], "admissions.campus.edu", passive: true) == nil,
  "unbound portal email requires an explicit trusted sender rule")
expect(
  choose([email], "admissions.campus.edu", passive: true, trustedSender: "campus.edu")?.code
    == "004812739",
  "trusted sender rule unlocks synthetic portal email")
let gmail = email.merging([
  "source": "gmail", "messageId": "fixture-message", "from": "fixture@campus.edu",
]) { _, value in value }
expect(
  choose([gmail], "admissions.campus.edu", passive: true, trustedSender: "campus.edu")?.metadata[
    "messageId"] as? String == "fixture-message",
  "Gmail candidate retains the exact message identity inside the mailbox")
expect(
  choose(
    [email.merging(["senderAddress": "fixture@other.test"]) { _, v in v }],
    "admissions.campus.edu", passive: true, trustedSender: "campus.edu") == nil,
  "different sender domain rejected")
var time = now
let vault = CodeVault(now: { time })
let host = "github.com"
func issue() -> String {
  let receipt = vault.issue(match, profile: "A", host: host, policy: "current")
  expect(
    Set(receipt.keys).isSubset(of: [
      "found", "handle", "length", "source", "receivedAt", "brandMatch", "promptFill", "boundHost",
      "passiveMatch", "browserPreview",
    ]), "receipt allowlist")
  expect(!(String(describing: receipt).contains(match.code)), "lookup secrecy")
  return receipt["handle"] as! String
}
func redeem(_ id: String, _ user: String = "A", _ site: String = "github.com", _ allow: Bool = true)
  -> Object
{
  var output: Object = [:]
  vault.release(
    id, profile: user, host: site, policy: { _ in "current" }, authenticate: { $0(allow) }
  ) { output = $0 }
  return output
}
expect(redeem(issue(), "B")["code"] == nil, "profile binding")
expect(redeem(issue(), "A", "example.org")["code"] == nil, "host binding")
expect(redeem(issue(), "A", host, false)["code"] == nil, "denied credential")
let once = issue()
expect(redeem(once)["code"] as? String == match.code, "one authenticated release")
expect(redeem(once)["code"] == nil, "receipt replay")
for mode in ["pending", "changed", "expiry", "revoked"] {
  var done: ((Bool) -> Void)?
  var result: Object?
  var version = "current"
  let id = issue()
  vault.release(id, profile: "A", host: host, policy: { _ in version }, authenticate: { done = $0 })
  { result = $0 }
  expect(result == nil && redeem(id)["code"] == nil, "no disclosure while pending")
  if mode == "changed" { version = "changed" }
  if mode == "expiry" { time += 120001 }
  if mode == "revoked" { vault.invalidate() }
  done?(mode != "pending")
  expect(result?["code"] == nil, "pending " + mode)
  time = now
}
print(
  "PASS native source filtering, destination matching, receipt secrecy, denial, approval, replay, pending cancellation, revocation and expiry"
)
