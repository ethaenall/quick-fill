import Foundation
import Security

enum GmailStoreError: Error {
  case unavailable(OSStatus)
  case invalidRecord, identity
}

protocol GmailStorage {
  func read(_ account: String) throws -> Data?
  func write(_ data: Data, account: String) throws
}

final class GmailStore: GmailStorage {
  private let lock = NSLock()
  private var migrationChecked: Bool
  private let group: String
  private let service: String

  init(probe: Bool = false) throws {
    guard let task = SecTaskCreateFromSelf(nil),
      let id = SecTaskCopyValueForEntitlement(
        task, "com.apple.application-identifier" as CFString, nil) as? String,
      let team = MailboxPeer.teamID,
      Bundle.main.bundleIdentifier == MailboxPeer.service,
      id == team + "." + MailboxPeer.service,
      let groups = SecTaskCopyValueForEntitlement(task, "keychain-access-groups" as CFString, nil)
        as? [String], groups == [id]
    else { throw GmailStoreError.identity }
    self.group = id
    self.service = probe ? Self.probeService : "com.ethan.quickfill.mailbox.gmail.v2"
    migrationChecked = probe
  }

  private func checkMigration() throws {
    try lock.withLock {
      if !migrationChecked {
        guard
          try LegacyGmail.clean(
            home: FileManager.default.homeDirectoryForCurrentUser, remove: false)
        else { throw GmailStoreError.invalidRecord }
        migrationChecked = true
      }
    }
  }

  static let probeService = "com.ethan.quickfill.mailbox.synthetic-probe"
  func removeProbe(_ account: String) throws {
    guard service == Self.probeService else { throw GmailStoreError.identity }
    let result = SecItemDelete(query(account) as CFDictionary)
    guard result == errSecSuccess || result == errSecItemNotFound else {
      throw GmailStoreError.unavailable(result)
    }
  }

  // The OS enforces this group for every operation. Never retry against the
  // file-based Keychain or a caller-supplied access group.
  private func query(_ account: String) -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service, kSecAttrAccount as String: account,
      kSecUseDataProtectionKeychain as String: true, kSecAttrAccessGroup as String: group,
      kSecAttrSynchronizable as String: false,
    ]
  }
  func read(_ account: String) throws -> Data? {
    try checkMigration()
    var q = query(account)
    q[kSecReturnData as String] = true
    q[kSecMatchLimit as String] = kSecMatchLimitOne
    var value: CFTypeRef?
    let result = SecItemCopyMatching(q as CFDictionary, &value)
    if result == errSecItemNotFound { return nil }
    guard result == errSecSuccess else { throw GmailStoreError.unavailable(result) }
    guard let bytes = value as? Data, bytes.count <= 32768 else {
      throw GmailStoreError.invalidRecord
    }
    return bytes
  }
  func write(_ data: Data, account: String) throws {
    try checkMigration()
    guard data.count <= 32768 else { throw GmailStoreError.invalidRecord }
    let q = query(account)
    let fields: [String: Any] = [
      kSecValueData as String: data,
      kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
    ]
    var status = SecItemUpdate(q as CFDictionary, fields as CFDictionary)
    if status == errSecItemNotFound {
      status = SecItemAdd(q.merging(fields) { _, new in new } as CFDictionary, nil)
    }
    guard status == errSecSuccess else { throw GmailStoreError.unavailable(status) }
  }
}

// Preflight and upgrade only inspect item references. Removal is explicit.
enum LegacyGmail {
  private static let service = "com.ethan.quickfill.gmail"
  static func clean(home: URL, remove: Bool, keychain: SecKeychain? = nil) throws -> Bool {
    let q: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service, kSecUseDataProtectionKeychain as String: false,
      kSecUseAuthenticationUI as String: kSecUseAuthenticationUIFail,
    ]
    var lookup = q
    if let keychain { lookup[kSecMatchSearchList as String] = [keychain] }
    lookup[kSecReturnRef as String] = true
    lookup[kSecMatchLimit as String] = kSecMatchLimitOne
    let directory = home.appendingPathComponent(".safari-autofill")
    for _ in 0..<256 {
      var ref: CFTypeRef?
      let status = SecItemCopyMatching(lookup as CFDictionary, &ref)
      if status == errSecItemNotFound {
        let dir = open(directory.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        if dir < 0 && errno == ENOENT { return true }
        guard dir >= 0 else { throw MailboxError.unavailable }
        defer { close(dir) }
        if remove {
          if unlinkat(dir, "gmail-client.json", 0) != 0 && errno != ENOENT {
            throw MailboxError.unavailable
          }
          return true
        }
        var st = stat()
        if fstatat(dir, "gmail-client.json", &st, AT_SYMLINK_NOFOLLOW) == 0 { return false }
        guard errno == ENOENT else { throw MailboxError.unavailable }
        return true
      }
      guard status == errSecSuccess, let ref else { throw GmailStoreError.unavailable(status) }
      if !remove { return false }
      guard CFGetTypeID(ref) == SecKeychainItemGetTypeID() else {
        throw GmailStoreError.invalidRecord
      }
      let deleted = SecKeychainItemDelete(ref as! SecKeychainItem)
      guard deleted == errSecSuccess else { throw GmailStoreError.unavailable(deleted) }
    }
    throw MailboxError.unavailable
  }
}
