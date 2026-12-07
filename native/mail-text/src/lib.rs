//! Searchable text from bounded HTML email. The output is never rendered as HTML.
#![cfg_attr(target_arch = "wasm32", no_std)]

fn tag_end(bytes: &[u8]) -> usize {
    let mut quote = None;
    for (i, &byte) in bytes.iter().enumerate() {
        if let Some(delimiter) = quote {
            if byte == delimiter {
                quote = None;
            }
        } else if matches!(byte, b'\'' | b'"') {
            quote = Some(byte);
        } else if byte == b'>' {
            return i + 1;
        }
    }
    bytes.len()
}

fn name_end(b: &u8) -> bool {
    b.is_ascii_whitespace() || matches!(b, b'/' | b'>')
}

// Script and style have raw text bodies. Quotes and '<' in CSS or JS must
// not consume the closing tag or expose hidden text to code extraction.
fn after_raw_text(bytes: &[u8], name: &[u8]) -> usize {
    for (i, &byte) in bytes.iter().enumerate() {
        if byte != b'<' || bytes.get(i + 1) != Some(&b'/') {
            continue;
        }
        let end = i + 2 + name.len();
        if bytes
            .get(i + 2..end)
            .is_some_and(|s| s.eq_ignore_ascii_case(name))
            && bytes.get(end).is_some_and(name_end)
        {
            return end + tag_end(&bytes[end..]);
        }
    }
    bytes.len()
}

fn entity(bytes: &[u8]) -> Option<(char, usize)> {
    // Bounded lookahead keeps a long string of ampersands linear.
    let end = bytes.iter().take(16).position(|&b| b == b';')?;
    let name = &bytes[..end];
    let value = if let Some(number) = name.strip_prefix(b"#") {
        let (digits, radix) = match number.first() {
            Some(b'x' | b'X') => (&number[1..], 16u32),
            _ => (number, 10),
        };
        if digits.is_empty() {
            return None;
        }
        let mut n = 0u32;
        for &byte in digits {
            n = n
                .saturating_mul(radix)
                .saturating_add(char::from(byte).to_digit(radix)?);
        }
        char::from_u32(n).filter(|&c| c != '\0').unwrap_or(' ')
    } else {
        [
            (b"nbsp".as_slice(), ' '),
            (b"amp", '&'),
            (b"lt", '<'),
            (b"gt", '>'),
            (b"quot", '"'),
            (b"apos", '\''),
        ]
        .into_iter()
        .find(|(key, _)| name.eq_ignore_ascii_case(key))?
        .1
    };
    Some((value, end + 1))
}

pub fn strip_html(bytes: &mut [u8]) -> usize {
    // Each replacement fits inside the consumed input, so the read cursor
    // stays ahead of the writer without a second allocation.
    let (mut read, mut written) = (0, 0);
    while read < bytes.len() {
        let byte = bytes[read];
        if byte == b'<' && bytes[read..].starts_with(b"<!--") {
            read += 4;
            read += bytes[read..]
                .windows(3)
                .position(|w| w == b"-->")
                .map_or(bytes.len() - read, |n| n + 3);
        } else if byte == b'<'
            && bytes
                .get(read + 1)
                .is_some_and(|b| b.is_ascii_alphabetic() || matches!(b, b'/' | b'!' | b'?'))
        {
            let tail = &bytes[read + 1..];
            let name = &tail[..tail.iter().position(name_end).unwrap_or(tail.len())];
            read += 1 + tag_end(tail);
            if name.eq_ignore_ascii_case(b"script") || name.eq_ignore_ascii_case(b"style") {
                read += after_raw_text(&bytes[read..], name);
            }
        } else {
            if byte == b'&'
                && let Some((c, consumed)) = entity(&bytes[read + 1..])
            {
                let mut encoded = [0; 4];
                let text = c.encode_utf8(&mut encoded);
                bytes[written..written + text.len()].copy_from_slice(text.as_bytes());
                written += text.len();
                read += 1 + consumed;
            } else {
                bytes[written] = byte;
                written += 1;
                read += 1;
            }
            continue;
        }
        bytes[written] = b' ';
        written += 1;
    }
    written
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    // Up to 64 KiB of decoded bytes, including the worst-case UTF-8
    // replacement expansion and separators between Gmail MIME parts.
    const CAPACITY: usize = 3 * 65_536 + 64;
    static mut BUFFER: [u8; CAPACITY] = [0; CAPACITY];

    #[unsafe(no_mangle)]
    pub extern "C" fn buffer_ptr() -> *mut u8 {
        (&raw mut BUFFER).cast()
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn buffer_capacity() -> usize {
        CAPACITY
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn strip(len: usize) -> usize {
        if len > CAPACITY {
            return 0;
        }
        // SAFETY: this module is single-threaded with no host imports, so
        // nothing can access BUFFER until this synchronous call returns.
        let bytes = unsafe { core::slice::from_raw_parts_mut(buffer_ptr(), len) };
        super::strip_html(bytes)
    }

    #[panic_handler]
    fn panic(_: &core::panic::PanicInfo) -> ! {
        core::arch::wasm32::unreachable()
    }
}

#[cfg(test)]
mod tests {
    use super::strip_html;

    fn visible(html: &str) -> String {
        let mut bytes = html.as_bytes().to_vec();
        let len = strip_html(&mut bytes);
        String::from_utf8(bytes[..len].to_vec())
            .unwrap()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
    }

    #[test]
    fn skips_hidden_content_and_quoted_attributes() {
        assert_eq!(
            visible(
                r#"<!-- label > 99 --><STYLE media="a > b">a<b</STYLE>
            <script>x<y && "</scripted>"</ScRiPt><p title='a>b'>Your <b>code</b> is 123456</p>"#
            ),
            "Your code is 123456"
        );
    }

    #[test]
    fn handles_unicode_and_decodes_entities_once() {
        assert_eq!(
            visible("Café 東京 &#x1F512; &AMP; &apos; &amp;lt; 1 < 2"),
            "Café 東京 🔒 & ' &lt; 1 < 2"
        );
        assert_eq!(
            visible("x&#xD800;&#0;&#999999999999;y &unknown;"),
            "x y &unknown;"
        );
    }

    #[test]
    fn incomplete_markup_cannot_leak_a_hidden_code() {
        for tail in [
            "<!-- hidden > 123456",
            "<script>123456",
            "<p title='>123456",
            "<style>.a{content:'123456'}",
        ] {
            assert_eq!(visible(&format!("keep {tail}")), "keep");
        }
    }
}
