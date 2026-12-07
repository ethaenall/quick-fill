#![cfg_attr(windows, windows_subsystem = "windows")]
mod auth;
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
mod classic;
#[cfg(test)]
mod fixture;
mod legacy;
mod mail;
mod platform;
mod registration;

use serde_json::{Value, json};
use std::io::{Read, Write};

type Result<T> = std::result::Result<T, &'static str>;
fn allowed_origin(origin: &str) -> bool {
    match option_env!("QF_STORE_ORIGINS") {
        Some(origins) => origins.split_whitespace().any(|entry| origin == entry),
        None => origin == include_str!("../../../windows/origin.txt").trim(),
    }
}

fn field<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}
fn now() -> u64 {
    std::time::UNIX_EPOCH
        .elapsed()
        .unwrap_or_default()
        .as_millis() as u64
}

fn read(input: &mut impl Read) -> Result<Value> {
    let mut header = [0u8; 4];
    input.read_exact(&mut header).map_err(|_| "eof")?;
    let size = u32::from_le_bytes(header) as usize;
    if !(1..=65536).contains(&size) {
        return Err("invalid-size");
    }
    let mut buf = vec![0; size];
    input.read_exact(&mut buf).map_err(|_| "eof")?;
    let v: Value = serde_json::from_slice(&buf).map_err(|_| "invalid-json")?;
    if !v.is_object() {
        return Err("invalid-request");
    }
    Ok(v)
}

fn send(v: &Value) -> Result<()> {
    let data = serde_json::to_vec(v).map_err(|_| "invalid-response")?;
    if data.len() > 1_000_000 {
        return Err("too-large");
    }
    let mut out = std::io::stdout().lock();
    out.write_all(&(data.len() as u32).to_le_bytes())
        .and_then(|_| out.write_all(&data))
        .and_then(|_| out.flush())
        .map_err(|_| "eof")
}

enum Connection {
    Direct {
        record: Value,
        http: reqwest::blocking::Client,
        cache: mail::Cache,
    },
    Classic(classic::Mailbox),
}

struct Mailbox {
    profile: String,
    record: Option<Connection>,
}

impl Mailbox {
    fn open(profile: &str) -> Result<Self> {
        if !auth::guid(profile) {
            return Err("invalid-profile");
        }
        legacy::purge()?;
        Ok(Self {
            profile: profile.to_owned(),
            record: None,
        })
    }
    fn run(&mut self, m: &Value) -> Result<Value> {
        if field(m, "profile") != self.profile {
            return Err("invalid-profile");
        }
        let action = field(m, "action");
        if action == "session.connect" {
            if self.record.is_some() {
                return Err("disconnect-first");
            }
            if ["clientId", "clientSecret", "account"]
                .iter()
                .any(|key| m.get(key).is_some())
            {
                return Err("update-extension");
            }
            if field(m, "provider") == "classic" {
                let address = match m.get("mailbox") {
                    None => None,
                    Some(v) => Some(v.as_str().ok_or("classic-account")?),
                };
                match classic::connect(address)? {
                    classic::Selection::Connected(local) => {
                        self.record = Some(Connection::Classic(local))
                    }
                    classic::Selection::Choose(choices) => {
                        return Ok(json!({"connected": false, "choices":choices}));
                    }
                }
            } else {
                let client = registration::client(field(m, "provider"))?;
                let http = auth::http()?;
                let record = auth::connect_with(
                    &http,
                    &client,
                    None,
                    |url| send(&json!({"id":m["id"],"url":url})),
                    || false,
                )?;
                self.record = Some(Connection::Direct {
                    record,
                    http,
                    cache: mail::Cache::new(),
                });
            }
        }
        if matches!(action, "session.status" | "session.connect") {
            return Ok(match &self.record {
                None => json!({"connected":false,"providers":registration::available()}),
                Some(Connection::Direct { record: r, .. }) => {
                    json!({"connected":true,"account":r["account"],"provider":r["provider"]})
                }
                Some(Connection::Classic(m)) => {
                    json!({"connected":true,"account":m.address,"provider":"classic"})
                }
            });
        }
        let (record, http, cache) = match self.record.as_mut().ok_or("not-connected")? {
            Connection::Direct {
                record,
                http,
                cache,
            } => (record, http, cache),
            Connection::Classic(local) => {
                let result = classic::poll(local);
                if result.is_err() {
                    self.record = None;
                }
                return result;
            }
        };
        if record["expiry"].as_u64().unwrap_or(0) <= now() + 60_000 {
            auth::exchange(http, record, None)?;
            cache.clear();
        }
        mail::poll(http, record, cache)
    }
}

fn dispatch(m: &Value, mailbox: &mut Option<Mailbox>) -> Result<Value> {
    match field(m, "action") {
        "getCodePolicy" | "testCodeUnlock" | "authorizeCode" | "unlockForFill" => {
            platform::hello(field(m, "action"), field(m, "host"))
        }
        "session.connect" | "session.status" | "session.poll" => {
            if mailbox.is_none() {
                *mailbox = Some(Mailbox::open(field(m, "profile"))?);
            }
            let box_ = mailbox.as_mut().unwrap();
            let result = box_.run(m);
            if result.is_err()
                && let Some(Connection::Direct { cache, .. }) = &mut box_.record
            {
                cache.clear();
            }
            result
        }
        _ => Err("invalid-request"),
    }
}

fn main() {
    match std::env::args().nth(1).as_deref() {
        Some("--remove-legacy-connections") => {
            if legacy::purge().is_err() {
                std::process::exit(1);
            }
        }
        Some(origin) if allowed_origin(origin) => serve(),
        _ => (),
    }
}

fn serve() {
    // Watch the browser pipe even while a provider or Hello call is blocked.
    // EOF ends the entire process, including callbacks, HTTP requests and tokens.
    let (tx, rx) = std::sync::mpsc::sync_channel(32);
    std::thread::spawn(move || {
        let mut input = std::io::stdin().lock();
        while let Ok(m) = read(&mut input) {
            if tx.try_send(m).is_err() {
                break;
            }
        }
        std::process::exit(0);
    });
    let mut mailbox = None;
    for m in rx {
        let mut reply = match dispatch(&m, &mut mailbox) {
            Ok(mut value) => {
                value["ok"] = json!(true);
                value
            }
            Err(reason) => json!({"ok":false,"reason":reason}),
        };
        reply["id"] = m["id"].clone();
        if send(&reply).is_err() || mailbox.is_none() {
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    // Invoked as a child by test/windows-host.mjs. Test builds replace all
    // provider HTTP with fixture::fetch. The distributed host has no such mode.
    #[test]
    #[ignore = "native messaging fixture for the process lifecycle test"]
    fn synthetic_host() {
        println!("QF_FIXTURE_READY");
        serve();
    }
    #[test]
    fn framing_and_rejections() {
        assert_eq!(read(&mut &b"\x02\0\0\0{}"[..]).unwrap(), json!({}));
        for invalid in [
            &b"\xff\xff\xff\xff"[..],
            &b"\x04\0\0\0{}"[..],
            &b"\x02\0\0\0[]"[..],
        ] {
            assert!(read(&mut &*invalid).is_err());
        }
        for action in [
            "getToken",
            "setCodeRiskMode",
            "fetch",
            "unprotect",
            "connect",
            "status",
            "poll",
            "session.poll",
        ] {
            assert!(dispatch(&json!({"action":action,"profile":"../escape"}), &mut None).is_err());
        }
    }
}
