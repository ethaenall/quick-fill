// The checked-in Rust module is built from native/mail-text. Instantiate only
// for HTML mail, with no imports, I/O, or per-message process startup.
import { readFileSync } from 'node:fs';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
let scanner;

export function htmlToText(html) {
  if (!html) return '';
  if (!scanner) {
    const bytes = readFileSync(new URL('./mail-text.wasm', import.meta.url));
    scanner = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
  }
  const scratch = new Uint8Array(scanner.memory.buffer, scanner.buffer_ptr(), scanner.buffer_capacity());
  const { read, written } = encoder.encodeInto(html, scratch);
  try {
    if (read !== html.length) return '';
    return decoder.decode(scratch.subarray(0, scanner.strip(written)));
  } finally {
    // Do not retain a previous message in the reusable Wasm buffer.
    scratch.fill(0, 0, written);
  }
}
