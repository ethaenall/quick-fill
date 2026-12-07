import Foundation
import Security

@objc(QFMailboxProtocol) protocol MailboxProtocol {
  func request(_ data: Data, withReply reply: @escaping (Data) -> Void)
}

enum MailboxPeer {
  #if QUICKFILL_EMBEDDED_MAIL
    static let service = "com.ethan.quickfill.applemail"
    static let embeddedMail = true
  #else
    static let service = "com.ethan.quickfill.mailbox"
    static let embeddedMail = false
  #endif
  static let client = "com.ethan.quickfill.Extension"

  // Both ends pin the other executable to our Apple signing team and bundle ID.
  // An unsigned/ad-hoc build can compile the protocol but cannot use real mail.
  static var teamID: String? {
    var code: SecCode?
    var info: CFDictionary?
    var staticCode: SecStaticCode?
    guard SecCodeCopySelf([], &code) == errSecSuccess, let code,
      SecCodeCopyStaticCode(code, [], &staticCode) == errSecSuccess, let staticCode,
      SecCodeCopySigningInformation(
        staticCode, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess,
      let team = (info as? [String: Any])?[kSecCodeInfoTeamIdentifier as String] as? String,
      team.range(of: "^[A-Z0-9]{10}$", options: .regularExpression) != nil
    else { return nil }
    return team
  }
  static func requirement(for identifier: String) -> String? {
    guard let team = teamID else { return nil }
    return
      "anchor apple generic and identifier \"\(identifier)\" and certificate leaf[subject.OU] = \"\(team)\" and !(entitlement[\"com.apple.security.get-task-allow\"] exists)"
  }
}
