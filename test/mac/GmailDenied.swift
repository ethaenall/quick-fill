// The native owner creates a random, public test item under a separate service.
import Foundation
import Security

guard CommandLine.arguments.count == 3,
  CommandLine.arguments[1].range(of: "^[A-Z0-9]{10}$", options: .regularExpression) != nil,
  UUID(uuidString: CommandLine.arguments[2]) != nil
else { exit(1) }
let base: [String: Any] = [
  kSecClass as String: kSecClassGenericPassword,
  kSecAttrAccount as String: CommandLine.arguments[2],
  kSecAttrService as String: "com.ethan.quickfill.mailbox.synthetic-probe",
  kSecReturnData as String: true, kSecUseDataProtectionKeychain as String: true,
]
for scoped in [true, false] {
  var query = base
  if scoped {
    query[kSecAttrAccessGroup as String] = CommandLine.arguments[1] + ".com.ethan.quickfill.mailbox"
  }
  var unused: CFTypeRef?
  let status = SecItemCopyMatching(query as CFDictionary, &unused)
  guard unused == nil && [errSecItemNotFound, errSecMissingEntitlement].contains(status) else {
    exit(1)
  }
  query.removeValue(forKey: kSecReturnData as String)
  let mutation = [kSecValueData as String: Data("different synthetic marker".utf8)]
  let update = SecItemUpdate(query as CFDictionary, mutation as CFDictionary)
  guard [errSecItemNotFound, errSecMissingEntitlement].contains(update) else { exit(1) }
}
