import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export function signingSettings(env) {
  const fingerprint = env.QUICKFILL_WINDOWS_CERT_SHA1 || '';
  const timestamp = URL.parse(env.QUICKFILL_WINDOWS_TIMESTAMP_URL || '');
  if (!/^[a-f0-9]{40}$/i.test(fingerprint) || timestamp?.protocol !== 'https:' || timestamp.username || timestamp.password)
    throw Error('Set QUICKFILL_WINDOWS_CERT_SHA1 to the publisher certificate thumbprint and QUICKFILL_WINDOWS_TIMESTAMP_URL to the HTTPS timestamp service.');
  return { fingerprint, timestamp: timestamp.href };
}

export function signWindowsFile(file) {
  if (process.platform !== 'win32') throw Error('The public installer requires a Windows signing machine.');
  const { fingerprint, timestamp } = signingSettings(process.env);
  // Select the publisher's certificate from the Windows store. The thumbprint
  // identifies the key; the signature and RFC 3161 timestamp both use SHA-256.
  execFileSync('signtool.exe', ['sign', '/sha1', fingerprint, '/fd', 'SHA256', '/tr', timestamp, '/td', 'SHA256', file], { stdio: 'inherit' });
  execFileSync('signtool.exe', ['verify', '/pa', '/all', '/tw', file], { stdio: 'inherit' });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3) throw Error('Expected one Windows executable to sign.');
  signWindowsFile(process.argv[2]);
}
