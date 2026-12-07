#[allow(dead_code)]
#[path = "../src/auth.rs"]
mod auth;
#[cfg(test)]
#[path = "../src/fixture.rs"]
mod fixture;
#[path = "../src/mail.rs"]
mod mail;
use serde_json::{Value, json};
use std::ffi::{CStr, CString, c_char};
type Result<T> = std::result::Result<T, &'static str>;
fn field<'a>(v: &'a Value, key: &str) -> &'a str {
    v[key].as_str().unwrap_or_default()
}
fn now() -> u64 {
    std::time::UNIX_EPOCH
        .elapsed()
        .unwrap_or_default()
        .as_millis() as u64
}

fn poll(mut record: Value) -> Result<Value> {
    if record["provider"] != "gmail" {
        return Err("invalid-provider");
    }
    let http = auth::http()?;
    if record["expiry"].as_u64().unwrap_or(0) <= now() + 60_000 {
        auth::exchange(&http, &mut record, None)?;
    }
    let mut cache = mail::Cache::new();
    let ok = mail::poll(&http, &record, &mut cache).is_ok();
    let rows = if ok {
        cache
            .into_iter()
            .map(|(id, mut row)| {
                row["messageId"] = Value::String(id);
                row
            })
            .collect::<Vec<_>>()
    } else {
        Vec::new()
    };
    // A rotated credential must survive even if the subsequent listing failed.
    Ok(json!({"record":record,"ok":ok,"rows":rows}))
}

type Event = extern "C" fn(*mut std::ffi::c_void, *const c_char) -> bool;

/// # Safety
/// Input is a valid NUL-terminated record. The context and callback stay live
/// until this call returns. Only the Google consent URL crosses this callback.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn qf_gmail_connect(
    input: *const c_char,
    ctx: *mut std::ffi::c_void,
    event: Event,
) -> *mut c_char {
    if input.is_null() {
        return std::ptr::null_mut();
    }
    let result = serde_json::from_slice::<Value>(unsafe { CStr::from_ptr(input) }.to_bytes())
        .map_err(|_| "invalid-request")
        .and_then(|m| {
            if m["provider"] != "gmail" {
                return Err("invalid-provider");
            }
            auth::connect_with(
                &auth::http()?,
                &m,
                Some(field(&m, "account")),
                |url| {
                    let text = CString::new(url).map_err(|_| "bad-url")?;
                    event(ctx, text.as_ptr())
                        .then_some(())
                        .ok_or("authorization-cancelled")
                },
                || !event(ctx, std::ptr::null()),
            )
        });
    CString::new(
        result
            .unwrap_or_else(|err| json!({"error":err}))
            .to_string(),
    )
    .unwrap()
    .into_raw()
}

/// # Safety
/// Token points to a NUL-terminated string from the native mailbox.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn qf_gmail_revoke(token: *const c_char) -> bool {
    if token.is_null() {
        return false;
    }
    let Ok(value) = unsafe { CStr::from_ptr(token) }.to_str() else {
        return false;
    };
    auth::http().is_ok_and(|http| auth::revoke_google(&http, value))
}

/// # Safety
/// input must point to a live NUL-terminated string supplied by the Mac broker.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn qf_gmail_poll(input: *const c_char) -> *mut c_char {
    if input.is_null() {
        return std::ptr::null_mut();
    }
    let bytes = unsafe { CStr::from_ptr(input) }.to_bytes();
    let result = serde_json::from_slice(bytes)
        .map_err(|_| "invalid-request")
        .and_then(poll);
    CString::new(
        result
            .unwrap_or_else(|reason| json!({"error":reason}))
            .to_string(),
    )
    .expect("JSON escapes NUL")
    .into_raw()
}

/// # Safety
/// Release exactly one pointer returned by qf_gmail_poll.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn qf_gmail_free(output: *mut c_char) {
    if !output.is_null() {
        drop(unsafe { CString::from_raw(output) });
    }
}
