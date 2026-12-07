use crate::{
    Result,
    auth::{GMAIL, GRAPH, fetch},
    field, now,
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use reqwest::{Url, blocking::Client};
use serde_json::{Value, json};
use std::collections::HashMap;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

#[path = "../../mail-text/src/lib.rs"]
mod mail_text;

const TERMS: &[&str] = &[
    "code",
    "verification",
    "verify",
    "otp",
    "passcode",
    "sign-in",
    "login",
    "temporary pin",
    "one-time pin",
    "código de verificación",
    "código de seguridad",
];
pub(super) fn likely_subject(subject: &str) -> bool {
    let lower = subject.to_lowercase();
    TERMS.iter().any(|term| lower.contains(term))
}

const WINDOW: u64 = 600_000;
const GMAIL_INBOX: &str = "INBOX";
pub type Cache = HashMap<String, Value>;

fn fresh(time: u64) -> bool {
    now().checked_sub(time).is_some_and(|age| age < WINDOW)
}

fn text(data: &[u8], html: bool) -> Option<String> {
    if data.len() > 65536 {
        return None;
    }
    let mut bytes = data.to_vec();
    if html {
        let len = mail_text::strip_html(&mut bytes);
        bytes.truncate(len);
    }
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

fn header<'a>(payload: &'a Value, name: &str) -> Option<&'a str> {
    let Some(list) = payload["headers"].as_array() else {
        return Some("");
    };
    let mut values = list
        .iter()
        .filter(|v| field(v, "name").eq_ignore_ascii_case(name));
    let Some(first) = values.next() else {
        return Some("");
    };
    if values.next().is_some() {
        return None;
    }
    first["value"].as_str()
}

#[derive(Default)]
struct Body {
    parts: usize,
    bytes: usize,
    plain: String,
    html: String,
}
impl Body {
    fn read(&mut self, p: &Value, depth: usize) -> Option<()> {
        if depth > 12 || self.parts >= 64 {
            return None;
        }
        self.parts += 1;
        if !field(p, "filename").is_empty()
            || !field(&p["body"], "attachmentId").is_empty()
            || header(p, "content-disposition")?
                .to_ascii_lowercase()
                .contains("attachment")
        {
            return Some(());
        }
        let kind = field(p, "mimeType").to_ascii_lowercase();
        if kind.starts_with("multipart/") {
            for part in p["parts"].as_array()? {
                self.read(part, depth + 1)?;
            }
            return Some(());
        }
        if !matches!(kind.as_str(), "text/plain" | "text/html") {
            return Some(());
        }
        let encoded = field(&p["body"], "data");
        if encoded.len() > 88_000 {
            return None;
        }
        let bytes = URL_SAFE_NO_PAD.decode(encoded.trim_end_matches('=')).ok()?;
        self.bytes += bytes.len();
        if self.bytes > 65536 {
            return None;
        }
        let html = kind == "text/html";
        let dst = if html {
            &mut self.html
        } else {
            &mut self.plain
        };
        dst.push('\n');
        dst.push_str(&text(&bytes, html)?);
        Some(())
    }
}

fn parse(raw: &Value, id: &str, google: bool) -> Option<Value> {
    if field(raw, "id") != id {
        return None;
    }
    let (from, subject, body, time) = if google {
        // A message can move out of the Inbox after its ID is listed.
        let labels = raw["labelIds"].as_array()?;
        if !labels.iter().any(|label| label == GMAIL_INBOX)
            || labels
                .iter()
                .any(|label| matches!(label.as_str(), None | Some("TRASH" | "SPAM" | "DRAFT")))
        {
            return None;
        }
        let p = &raw["payload"];
        let mut body = Body::default();
        body.read(p, 0)?;
        (
            header(p, "from")?,
            header(p, "subject")?,
            if body.plain.trim().is_empty() {
                body.html
            } else {
                body.plain
            },
            field(raw, "internalDate").parse().ok()?,
        )
    } else {
        if raw["isDraft"] != false {
            return None;
        }
        let body = &raw["body"];
        let html = match field(body, "contentType").to_ascii_lowercase().as_str() {
            "html" => true,
            "text" => false,
            _ => return None,
        };
        let time = OffsetDateTime::parse(field(raw, "receivedDateTime"), &Rfc3339)
            .ok()?
            .unix_timestamp_nanos()
            .div_euclid(1_000_000);
        (
            field(&raw["from"]["emailAddress"], "address"),
            field(raw, "subject"),
            text(field(body, "content").as_bytes(), html)?,
            u64::try_from(time).ok()?,
        )
    };
    if !fresh(time)
        || from.is_empty()
        || from.len() > 512
        || subject.len() > 1024
        || from.contains(['\r', '\n'])
    {
        return None;
    }
    let body = body.trim();
    // Preserve line breaks and reject a prefix that could omit a destination.
    if body.len() > 16000 {
        return None;
    }
    Some(
        json!({"source":if google{"gmail"}else{"outlook"},"receivedAt":time,"from":from,
        "text":format!("{subject}\n{body}")}),
    )
}

pub fn poll(http: &Client, record: &Value, cache: &mut Cache) -> Result<Value> {
    let token = field(record, "access");
    let google = record["provider"] == "gmail";
    let path = if google {
        format!("{GMAIL}messages")
    } else {
        format!("{GRAPH}mailFolders/inbox/messages")
    };
    let mut list = http.get(&path).bearer_auth(token);
    let cutoff = now().saturating_sub(WINDOW);
    if google {
        let terms = TERMS
            .iter()
            .map(|s| format!("subject:\"{s}\""))
            .collect::<Vec<_>>()
            .join(" ");
        let query = format!(
            "after:{} -in:spam -in:trash -in:drafts {{{terms}}}",
            cutoff / 1000
        );
        list = list.query(&[
            ("maxResults", "15"),
            ("labelIds", GMAIL_INBOX),
            ("includeSpamTrash", "false"),
            ("q", &query),
        ]);
    } else {
        let since = OffsetDateTime::from_unix_timestamp((cutoff / 1000) as i64)
            .map_err(|_| "clock-error")?
            .format(&Rfc3339)
            .map_err(|_| "clock-error")?;
        list = list.query(&[
            ("$top", "30"),
            ("$select", "id,subject"),
            ("$orderby", "receivedDateTime desc"),
            ("$filter", &format!("receivedDateTime ge {since}")),
        ]);
    }
    let data = fetch(list)?;
    let empty = Vec::new();
    let ids = if google && data.get("messages").is_none() {
        &empty
    } else {
        data[if google { "messages" } else { "value" }]
            .as_array()
            .ok_or("provider-error")?
    };
    let mut next = Cache::new();
    let mut needed = Vec::new();
    for entry in ids.iter().take(if google { 15 } else { 30 }) {
        if !google && !likely_subject(field(entry, "subject")) {
            continue;
        }
        let id = field(entry, "id");
        if id.is_empty()
            || id.len() > 512
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-=+/".contains(&b))
        {
            continue;
        }
        // The list above reflects current folder membership. Never carry an
        // immutable message body across polls unless that listing includes it.
        if let Some(row) = cache
            .get(id)
            .filter(|r| fresh(r["receivedAt"].as_u64().unwrap_or_default()))
        {
            next.insert(id.to_owned(), row.clone());
        } else {
            needed.push(id);
        }
        if needed.len() + next.len() >= 15 {
            break;
        }
    }
    for batch in needed.chunks(3) {
        std::thread::scope(|s| -> Result<()> {
            let jobs = batch
                .iter()
                .map(|id| {
                    let mut url = Url::parse(&path).unwrap();
                    url.path_segments_mut().unwrap().push(id);
                    let req = http.get(url).bearer_auth(token);
                    let req = if google {
                        req.query(&[("format", "full")])
                    } else {
                        req.query(&[("$select", "id,from,subject,body,isDraft,receivedDateTime")])
                    };
                    (*id, s.spawn(|| fetch(req)))
                })
                .collect::<Vec<_>>();
            for (id, job) in jobs {
                let raw = match job.join().map_err(|_| "provider-error")? {
                    Err("message-too-large") => continue,
                    response => response?,
                };
                if let Some(row) = parse(&raw, id, google) {
                    next.insert(id.to_owned(), row);
                }
            }
            Ok(())
        })?;
    }
    *cache = next;
    Ok(json!({"rows":cache.values().collect::<Vec<_>>()}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn gmail_uses_inline_content_and_original_time() {
        let sender = "Code 878787 <portal@fixture.edu>";
        let mut m = json!({"id":"123","labelIds":["INBOX"],"internalDate":now().to_string(),"payload":{
            "headers":[{"name":"From","value":sender}],"mimeType":"multipart/mixed","parts":[
            {"mimeType":"text/plain","filename":"codes.txt","body":{"data":URL_SAFE_NO_PAD.encode("code 666666")}},
            {"mimeType":"text/html","body":{"data":URL_SAFE_NO_PAD.encode("<b>Your code is 012345</b>")}}]}});
        let row = parse(&m, "123", true).unwrap();
        assert_eq!(row["from"], sender);
        assert!(!field(&row, "text").contains("878787"));
        assert!(field(&row, "text").contains("012345") && !field(&row, "text").contains("666666"));
        assert!(parse(&m, "other", true).is_none());
        let body = "Your code is 012345\n@login.fixture.edu #012345";
        m["payload"]["parts"][1] =
            json!({"mimeType":"text/plain","body":{"data":URL_SAFE_NO_PAD.encode(body)}});
        assert!(field(&parse(&m, "123", true).unwrap(), "text").ends_with(body));
        let mut oversized = m.clone();
        oversized["payload"]["parts"].as_array_mut().unwrap().push(json!({
            "mimeType": "text/plain", "body": {"data": URL_SAFE_NO_PAD.encode("a".repeat(65536))}
        }));
        assert!(parse(&oversized, "123", true).is_none());
        for labels in [
            json!([]),
            json!(["STARRED"]),
            json!(["SENT"]),
            json!(["Inbox", "Label_123"]),
            json!(["INBOX", "SPAM"]),
            json!(["INBOX", "TRASH"]),
            json!(["INBOX", "DRAFT"]),
            json!(["INBOX", 123]),
            json!("INBOX"),
        ] {
            m["labelIds"] = labels;
            assert!(parse(&m, "123", true).is_none());
        }
        m.as_object_mut().unwrap().remove("labelIds");
        assert!(parse(&m, "123", true).is_none());
        m["labelIds"] = json!(["INBOX", "CATEGORY_UPDATES", "Label_123"]);
        assert!(parse(&m, "123", true).is_some());
    }
    #[test]
    fn outlook_html_and_stale_mail() {
        let received = (now() / 1000 - 1) * 1000 + 456;
        let date =
            OffsetDateTime::from_unix_timestamp_nanos(i128::from(received) * 1_000_000 + 789_100)
                .unwrap()
                .to_offset(time::UtcOffset::from_hms(-7, 0, 0).unwrap())
                .format(&Rfc3339)
                .unwrap();
        let mut m = json!({"id":"m","isDraft":false,"from":{"emailAddress":{"address":"admit@fixture.edu"}},
            "subject":"Temporary PIN","receivedDateTime":date,
            "body":{"contentType":"html","content":"<style>111111</style>Your temporary PIN is <b>012345678</b>"}});
        let row = parse(&m, "m", false).unwrap();
        assert_eq!(row["receivedAt"], received);
        assert_eq!(row["from"], "admit@fixture.edu");
        assert!(!field(&row, "text").contains("fixture.edu"));
        let mut oversized = m.clone();
        oversized["subject"] = json!("Your code is 123456");
        oversized["body"]["content"] = json!("a".repeat(65537));
        assert!(parse(&oversized, "m", false).is_none());
        assert!(
            field(&row, "text").contains("012345678") && !field(&row, "text").contains("111111")
        );
        for invalid in [
            "2020-01-01T12:00:00Z",
            "not a date",
            "9999-12-31T23:59:59-12:00",
        ] {
            m["receivedDateTime"] = json!(invalid);
            assert!(parse(&m, "m", false).is_none());
        }
    }
}
