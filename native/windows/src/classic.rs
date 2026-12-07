// The browser session owns only this identity. Never retain an Outlook object
// between polls; Outlook must be free to close or change profiles.
use crate::Result;
use serde_json::Value;

#[derive(Clone, Debug, PartialEq)]
pub struct Mailbox {
    pub address: String,
    store: String,
}

pub enum Selection {
    Connected(Mailbox),
    Choose(Vec<String>),
}

#[cfg(windows)]
mod automation;
#[cfg(any(windows, test))]
mod reader;
#[cfg(test)]
mod synthetic;

#[cfg(any(windows, test))]
pub fn connect(address: Option<&str>) -> Result<Selection> {
    with_session(|session| reader::choose(&session, address))
}

#[cfg(any(windows, test))]
pub fn poll(mailbox: &Mailbox) -> Result<Value> {
    with_session(|session| reader::poll(&session, mailbox))
}

#[cfg(all(windows, not(test)))]
use automation::with_session;
#[cfg(test)]
use synthetic::with_session;

#[cfg(not(any(windows, test)))]
pub fn connect(_: Option<&str>) -> Result<Selection> {
    Err("classic-unavailable")
}
#[cfg(not(any(windows, test)))]
pub fn poll(_: &Mailbox) -> Result<Value> {
    Err("classic-unavailable")
}
