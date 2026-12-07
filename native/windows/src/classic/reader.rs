use super::{Mailbox, Selection};
use crate::{Result, mail, now};
use serde_json::{Value, json};

pub(super) enum Arg<'a> {
    Int(i32),
    Text(&'a str),
    Bool(bool),
}

// Keep the Outlook traversal identical for the real automation object and
// the isolated synthetic fixture. Methods without arguments are properties.
pub(super) trait Object: Sized {
    fn object(&self, name: &str, args: &[Arg]) -> Result<Self>;
    fn delivery_store(&self) -> Result<Option<Self>> {
        self.object("DeliveryStore", &[]).map(Some)
    }
    fn string(&self, name: &str) -> Result<String>;
    fn integer(&self, name: &str) -> Result<i32>;
    fn utc_date(&self, name: &str, args: &[Arg]) -> Result<u64>;
    fn call(&self, name: &str, args: &[Arg]) -> Result<()>;
}

fn gmail(address: &str) -> bool {
    address.len() <= 254
        && address.rsplit_once('@').is_some_and(|(local, domain)| {
            !local.is_empty()
                && local
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._+-".contains(&b))
                && matches!(domain, "gmail.com" | "googlemail.com")
        })
}

// Count every configured account's delivery store, including non-Gmail
// accounts. A store shared with another account cannot identify one inbox.
fn accounts<T: Object>(session: &T) -> Result<Vec<(Mailbox, T)>> {
    let accounts = session.object("Accounts", &[])?;
    let count = accounts.integer("Count")?;
    if !(0..=64).contains(&count) {
        return Err("classic-account");
    }
    let mut uses = std::collections::HashMap::new();
    let mut matches = Vec::new();
    for i in 1..=count {
        let account = accounts.object("Item", &[Arg::Int(i)])?;
        let Some(store) = account.delivery_store()? else {
            continue;
        };
        let id = store.string("StoreID")?;
        if id.is_empty() || id.len() > 4096 {
            return Err("classic-account");
        }
        *uses.entry(id.clone()).or_insert(0) += 1;
        if account.integer("AccountType")? != 1 {
            continue;
        } // olImap
        let address = account.string("SmtpAddress")?.to_ascii_lowercase();
        if gmail(&address) {
            matches.push((Mailbox { address, store: id }, store));
        }
    }
    matches.retain(|(m, _)| uses[&m.store] == 1);
    matches.sort_by(|a, b| a.0.address.cmp(&b.0.address));
    if matches
        .windows(2)
        .any(|pair| pair[0].0.address == pair[1].0.address)
    {
        return Err("classic-account");
    }
    Ok(matches)
}

pub(super) fn choose<T: Object>(session: &T, address: Option<&str>) -> Result<Selection> {
    let mut accounts = accounts(session)?;
    if let Some(address) = address {
        accounts.retain(|(m, _)| m.address == address);
    }
    match accounts.len() {
        0 => Err("classic-account"),
        1 => Ok(Selection::Connected(accounts.remove(0).0)),
        _ => Ok(Selection::Choose(
            accounts.into_iter().map(|(m, _)| m.address).collect(),
        )),
    }
}

pub(super) fn poll<T: Object>(session: &T, mailbox: &Mailbox) -> Result<Value> {
    let (_, store) = accounts(session)?
        .into_iter()
        .find(|(m, _)| m == mailbox)
        .ok_or("classic-changed")?;
    let inbox = store.object("GetDefaultFolder", &[Arg::Int(6)])?; // olFolderInbox on this store
    if inbox.string("StoreID")? != mailbox.store {
        return Err("classic-changed");
    }
    let items = inbox.object("Items", &[])?;
    items.call("Sort", &[Arg::Text("[ReceivedTime]"), Arg::Bool(true)])?;
    let mut rows = Vec::new();
    let mut bodies_read = 0;
    let now = now();
    for i in 1..=items.integer("Count")?.clamp(0, 30) {
        let item = items.object("Item", &[Arg::Int(i)])?;
        if item.integer("Class")? != 43 {
            continue;
        } // olMail
        // PR_MESSAGE_DELIVERY_TIME is UTC. ReceivedTime on MailItem uses local time.
        let accessor = item.object("PropertyAccessor", &[])?;
        let received = accessor.utc_date(
            "GetProperty",
            &[Arg::Text(
                "http://schemas.microsoft.com/mapi/proptag/0x0E060040",
            )],
        )?;
        if received > now {
            continue;
        }
        if now - received >= 600_000 {
            break;
        }
        let subject = item.string("Subject")?;
        if subject.len() > 1024
            || !mail::likely_subject(&subject)
            || !(1..=131072).contains(&item.integer("Size")?)
            || !item.string("SenderEmailType")?.eq_ignore_ascii_case("SMTP")
        {
            continue;
        }
        let from = item.string("SenderEmailAddress")?;
        if from.len() > 512
            || from.matches('@').count() != 1
            || from
                .chars()
                .any(|c| c.is_control() || c.is_whitespace() || "<>,;".contains(c))
        {
            continue;
        }
        if bodies_read == 15 {
            break;
        }
        bodies_read += 1;
        let body = item.string("Body")?;
        // Truncating could cut off a destination binding. Skip oversized mail entirely.
        if body.len() > 16000 {
            continue;
        }
        rows.push(json!({"source":"gmail","receivedAt":received,"from":from,"text":format!("{subject}\n{body}")}));
    }
    Ok(json!({"rows":rows}))
}
