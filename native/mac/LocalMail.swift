import AppKit
import Foundation
import SQLite3

enum LocalMail {
  static func messages(database: URL, since: Double) -> [Object] {
    var db: OpaquePointer?
    var stmt: OpaquePointer?
    defer {
      sqlite3_finalize(stmt)
      sqlite3_close(db)
    }
    guard
      sqlite3_open_v2(database.path, &db, SQLITE_OPEN_READONLY | SQLITE_OPEN_NOMUTEX, nil)
        == SQLITE_OK
    else { return [] }
    let epoch = 978307200000.0
    let sql = """
      SELECT m.text, CASE WHEN coalesce(length(cast(m.text AS blob)),0)=0 THEN m.attributedBody END,
      CASE WHEN m.date>1000000000000 THEN m.date/1000000.0 ELSE m.date*1000.0 END AS stamp
      FROM message m WHERE m.is_from_me=0 AND (m.date BETWEEN ? AND 1000000000000 OR m.date>=?)
      AND coalesce(length(cast(m.text AS blob)),0)<=16384
      AND (length(m.text)>0 OR coalesce(length(m.attributedBody),0)<=65536)
      ORDER BY stamp DESC LIMIT 30
      """
    guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { return [] }
    sqlite3_bind_double(stmt, 1, (since - epoch) / 1000)
    sqlite3_bind_double(stmt, 2, (since - epoch) * 1_000_000)
    var rows = [Object]()
    while sqlite3_step(stmt) == SQLITE_ROW {
      func data(_ i: Int32) -> Data {
        guard let p = sqlite3_column_blob(stmt, i) else { return Data() }
        return Data(bytes: p, count: Int(sqlite3_column_bytes(stmt, i)))
      }
      let body = data(0)
      guard let text = body.isEmpty ? attributed(data(1)) : String(data: body, encoding: .utf8),
        !text.contains("\0")
      else { continue }
      rows.append([
        "source": "messages", "text": text,
        "receivedAt": (sqlite3_column_double(stmt, 2) + epoch).rounded(),
      ])
    }
    return rows
  }
  static func attributed(_ data: Data) -> String? {
    guard let marker = data.range(of: Data("NSString".utf8)),
      let plus = data[marker.upperBound...].firstIndex(of: 43), plus + 1 < data.count
    else { return nil }
    var p = plus + 1
    var n = Int(data[p])
    p += 1
    if n == 129 || n == 130 {
      let bytes = n == 129 ? 2 : 4
      guard p + bytes <= data.count else { return nil }
      n = (0..<bytes).reduce(0) { $0 | Int(data[p + $1]) << ($1 * 8) }
      p += bytes
    }
    guard n <= 16384, p + n <= data.count else { return nil }
    return String(data: data[p..<p + n], encoding: .utf8)
  }
  // Fixed Apple Events query. No message or configuration value becomes script.
  // Mail supplies rendered plain text and received dates from its inbox.
  static func inbox() -> [Object] {
    let script = """
      with timeout of 5 seconds
        tell application id "com.apple.mail"
          set resultRows to {}
          set t to current date
          set examined to 0
          repeat with msg in (messages of inbox whose date received > (t - 600) and message size < 262144)
            if examined ≥ 30 then exit repeat
            set examined to examined + 1
            set bodyText to content of msg
            set subj to subject of msg
            set who to sender of msg
            if (length of bodyText) ≤ 16384 and (length of subj) ≤ 1024 and (length of who) ≤ 512 then
              set end of resultRows to {subj & linefeed & bodyText, who, date received of msg}
            end if
          end repeat
          return resultRows
        end tell
      end timeout
      """
    var error: NSDictionary?
    guard let result = NSAppleScript(source: script)?.executeAndReturnError(&error), error == nil,
      result.numberOfItems > 0
    else { return [] }
    return (1...min(20, result.numberOfItems)).compactMap {
      guard let r = result.atIndex($0), let text = r.atIndex(1)?.stringValue,
        let sender = r.atIndex(2)?.stringValue,
        let date = r.atIndex(3)?.dateValue, (-600...0).contains(date.timeIntervalSinceNow)
      else { return nil }
      return [
        "source": "mail", "text": text, "senderAddress": sender,
        "receivedAt": (date.timeIntervalSince1970 * 1000).rounded(),
      ] as Object
    }
  }
}
