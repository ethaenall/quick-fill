//! Synthetic providers only. Test binaries never send HTTP requests.
use crate::{Result, auth, field, mail, now};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use reqwest::blocking::Request;
use serde_json::{Value, json};
use std::sync::atomic::{AtomicU8, Ordering};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
static BODIES: AtomicU8 = AtomicU8::new(0);

thread_local! {
    static REVOCATIONS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
    static VERIFIED_IN_INBOX: std::cell::Cell<bool> = const { std::cell::Cell::new(true) };
}
pub fn revoke(req: Request) -> bool {
    assert_eq!(req.method(), "POST");
    assert_eq!(req.url().as_str(), "https://oauth2.googleapis.com/revoke");
    assert!(matches!(
        req.body().and_then(|b| b.as_bytes()),
        Some(b"token=issued-token" | b"token=rotated-token")
    ));
    REVOCATIONS.with(|count| count.set(count.get() + 1));
    true
}

pub fn fetch(req: Request) -> Result<Value> {
    let url = req.url();
    assert_eq!(url.scheme(), "https");
    let google = matches!(
        url.host_str(),
        Some("oauth2.googleapis.com" | "gmail.googleapis.com")
    );
    if !google {
        assert!(matches!(
            url.host_str(),
            Some("login.microsoftonline.com" | "graph.microsoft.com")
        ));
    }
    let path = url.path();
    if path.ends_with("/token") {
        assert_eq!(req.method(), "POST");
        let body = std::str::from_utf8(req.body().unwrap().as_bytes().unwrap()).unwrap();
        assert_eq!(body.contains("client_secret"), google);
        let refresh = body.contains("grant_type=refresh_token");
        if !refresh {
            let form: std::collections::HashMap<_, _> =
                reqwest::Url::parse(&format!("https://fixture.invalid/?{body}"))
                    .unwrap()
                    .query_pairs()
                    .into_owned()
                    .collect();
            assert_eq!(form["grant_type"], "authorization_code");
            assert_eq!(form["code"], "code");
            assert!(form["code_verifier"] == "verifier" || form["code_verifier"].len() == 43);
        }
        let broad = body.contains("client_id=fixture-broad");
        return Ok(
            json!({"scope":if broad {"https://mail.google.com/"} else if google{"https://www.googleapis.com/auth/gmail.readonly"}else{"User.Read Mail.Read"},
            "token_type":"Bearer","access_token":"authorized","refresh_token":if refresh {"rotated-token"} else {"issued-token"},"expires_in":3600}),
        );
    }
    assert_eq!(req.method(), "GET");
    assert_eq!(req.headers()["Authorization"], "Bearer authorized");
    let address = "tester@example.test";
    if path.ends_with("/profile") {
        return Ok(json!({"emailAddress":address}));
    }
    if path.ends_with("/me") {
        return Ok(json!({"mail":address}));
    }
    if path.ends_with("/messages") {
        let q: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
        if google {
            assert_eq!(q["labelIds"], "INBOX");
            assert_eq!(q["includeSpamTrash"], "false");
            assert!(q["q"].contains("-in:spam -in:trash") && q["q"].contains("temporary pin"));
            // Only messages carrying the Inbox label at list time are returned.
            return Ok(if VERIFIED_IN_INBOX.get() {
                json!({"messages":[{"id":"large"},{"id":"verified"},{"id":"moved"}]})
            } else {
                json!({"resultSizeEstimate":0})
            });
        }
        assert!(path.contains("/mailFolders/inbox/"));
        let since = q["$filter"].strip_prefix("receivedDateTime ge ").unwrap();
        assert!(since.ends_with('Z') && !since.contains('.'));
        assert!(OffsetDateTime::parse(since, &Rfc3339).is_ok());
        return Ok(
            json!({"value":[{"id":"ignored","subject":"Weather"},{"id":"large","subject":"Login"},{"id":"verified","subject":"Temporary PIN"}]}),
        );
    }
    if path.ends_with("/messages/large") {
        return auth::read_json(vec![b' '; 1_000_001].as_slice());
    }
    if google && path.ends_with("/messages/moved") {
        // The label was removed between the listing and this detail request.
        return Ok(
            json!({"id":"moved","internalDate":now().to_string(),"labelIds":["STARRED"],
            "payload":{"headers":[{"name":"From","value":address}],"mimeType":"text/plain",
            "body":{"data":URL_SAFE_NO_PAD.encode("Your temporary PIN is 871653")}}}),
        );
    }
    assert!(path.ends_with("/messages/verified"));
    BODIES.fetch_add(1, Ordering::SeqCst);
    let html = "<p>Your temporary PIN is <b>054719823</b></p>";
    Ok(if google {
        json!({"id":"verified","internalDate":now().to_string(),"labelIds":["INBOX","CATEGORY_UPDATES"],
            "payload":{"headers":[{"name":"From","value":address}],"mimeType":"text/html","body":{"data":URL_SAFE_NO_PAD.encode(html)}}})
    } else {
        json!({"id":"verified","isDraft":false,"receivedDateTime":OffsetDateTime::now_utc().format(&Rfc3339).unwrap(),
            "from":{"emailAddress":{"address":address}},"body":{"contentType":"html","content":html}})
    })
}

#[test]
fn connect_refresh_fetch_and_reuse_both_providers() {
    let http = auth::http().unwrap();
    for provider in ["gmail", "outlook"] {
        let mut record =
            json!({"account":"wrong@example.test","provider":provider,"clientId":"public"});
        let grant = Some(("code", "verifier", "http://localhost:1234"));
        assert_eq!(
            auth::exchange(&http, &mut record, grant),
            Err("account-mismatch")
        );
        assert!(record.get("access").is_none());
        REVOCATIONS.with(|count| assert_eq!(count.replace(0), usize::from(provider == "gmail")));
        if provider == "gmail" {
            let mut broad = record.clone();
            broad["clientId"] = json!("fixture-broad");
            assert_eq!(
                auth::exchange(&http, &mut broad, grant),
                Err("scope-mismatch")
            );
            REVOCATIONS.with(|count| assert_eq!(count.replace(0), 1));
            assert!(broad.get("refresh").is_none());
        }
        record["account"] = Value::Null;
        assert_eq!(
            auth::exchange(&http, &mut record, None),
            Err("account-mismatch")
        );
        assert!(record.get("access").is_none());
        auth::exchange(&http, &mut record, grant).unwrap();
        assert_eq!(record["account"], "tester@example.test");
        let mut changed = record.clone();
        changed["account"] = json!("different@example.test");
        assert_eq!(
            auth::exchange(&http, &mut changed, None),
            Err("account-mismatch")
        );
        assert_eq!(changed["refresh"], "issued-token");
        auth::exchange(&http, &mut record, None).unwrap();
        assert_eq!(record["refresh"], "rotated-token");
        let mut cache = mail::Cache::new();
        for _ in 0..2 {
            let result = mail::poll(&http, &record, &mut cache).unwrap();
            assert_eq!(result["rows"].as_array().unwrap().len(), 1);
            let row = &result["rows"][0];
            assert_eq!(row["source"], provider);
            assert!(field(row, "text").contains("054719823"));
            assert!(!result.to_string().contains("rotated-token"));
        }
        if provider == "gmail" {
            assert!(cache.contains_key("verified"));
            VERIFIED_IN_INBOX.set(false);
            let result = mail::poll(&http, &record, &mut cache);
            VERIFIED_IN_INBOX.set(true);
            assert_eq!(result.unwrap()["rows"], json!([]));
            assert!(cache.is_empty());
        }
    }
    assert_eq!(BODIES.load(Ordering::SeqCst), 2);
}
