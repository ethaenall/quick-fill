// Desktop app identifiers belong to the publisher. Mailbox tokens are separate
// and exist only in the live native messaging process.
use crate::Result;
use serde_json::{Value, json};

#[cfg(not(test))]
const CLIENTS: (Option<&str>, Option<&str>, Option<&str>) = (
    option_env!("QF_GOOGLE_DESKTOP_ID"),
    option_env!("QF_GOOGLE_DESKTOP_PARAMETER"),
    option_env!("QF_MICROSOFT_DESKTOP_ID"),
);
#[cfg(test)]
const CLIENTS: (Option<&str>, Option<&str>, Option<&str>) = (
    Some("fixture.apps.googleusercontent.com"),
    Some("synthetic-client-parameter"),
    Some("00000000-0000-4000-8000-000000000001"),
);

pub fn client(provider: &str) -> Result<Value> {
    let (id, parameter) = match provider {
        "gmail" => (CLIENTS.0.zip(CLIENTS.1)).ok_or("provider-unavailable")?,
        "outlook" => (CLIENTS.2.ok_or("provider-unavailable")?, ""),
        _ => return Err("invalid-provider"),
    };
    Ok(json!({"provider":provider,"clientId":id,"clientSecret":parameter}))
}

pub fn available() -> Vec<&'static str> {
    ["classic", "gmail", "outlook"]
        .into_iter()
        .filter(|provider| {
            if *provider == "classic" {
                cfg!(any(windows, test))
            } else {
                client(provider).is_ok()
            }
        })
        .collect()
}
