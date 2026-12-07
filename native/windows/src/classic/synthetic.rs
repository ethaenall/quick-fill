// Test-only Outlook object model. It cannot start Outlook or open a mailbox.
use super::reader::{Arg, Object};
use crate::{Result, now};
use std::cell::RefCell;

const FIXTURE: &str = "quickfill.synthetic@gmail.com";
struct Model {
    accounts: Vec<(&'static str, &'static str, i32)>,
    bodies: RefCell<Vec<(usize, i32)>>,
    deny: bool,
}
impl Default for Model {
    fn default() -> Self {
        Self {
            accounts: vec![
                ("unrelated@example.test", "store-a", 1),
                (FIXTURE, "store-b", 1),
            ],
            bodies: RefCell::new(vec![]),
            deny: false,
        }
    }
}

#[derive(Clone, Copy)]
enum Kind {
    Session,
    Accounts,
    Account,
    Store,
    Inbox,
    Items,
    Message,
    Accessor,
}
pub(super) struct Node<'a> {
    model: &'a Model,
    kind: Kind,
    account: usize,
    message: i32,
}
impl<'a> Node<'a> {
    fn root(model: &'a Model) -> Self {
        Self {
            model,
            kind: Kind::Session,
            account: 0,
            message: 0,
        }
    }
    fn at(&self, kind: Kind) -> Self {
        Self { kind, ..*self }
    }
}
impl Object for Node<'_> {
    fn object(&self, name: &str, args: &[Arg]) -> Result<Self> {
        use Kind::*;
        Ok(match (self.kind, name, args) {
            (Session, "Accounts", []) => self.at(Accounts),
            (Accounts, "Item", [Arg::Int(i)]) => Self {
                account: *i as usize - 1,
                ..self.at(Account)
            },
            (Account, "DeliveryStore", []) => self.at(Store),
            (Store, "GetDefaultFolder", [Arg::Int(6)]) => self.at(Inbox),
            (Inbox, "Items", []) => self.at(Items),
            (Items, "Item", [Arg::Int(i)]) => Self {
                message: *i,
                ..self.at(Message)
            },
            (Message, "PropertyAccessor", []) => self.at(Accessor),
            _ => panic!("unexpected Outlook fixture object {name}"),
        })
    }
    fn string(&self, name: &str) -> Result<String> {
        use Kind::*;
        let account = self.model.accounts[self.account];
        Ok(match (self.kind, name) {
            (Store | Inbox, "StoreID") => account.1,
            (Account, "SmtpAddress") => account.0,
            (Message, "Subject") if self.message == 1 => "Newsletter",
            (Message, "Subject") => "Temporary PIN",
            (Message, "SenderEmailType") => "SMTP",
            (Message, "SenderEmailAddress") => "admissions@fixture.edu",
            (Message, "Body") => {
                self.model
                    .bodies
                    .borrow_mut()
                    .push((self.account, self.message));
                if self.model.deny {
                    return Err("classic-access");
                }
                if account.1 == "store-b" {
                    "Your temporary PIN is 054719823\n@admissions.fixture.edu #054719823"
                } else {
                    "Other mailbox: 129880"
                }
            }
            _ => panic!("unexpected Outlook fixture string {name}"),
        }
        .into())
    }
    fn integer(&self, name: &str) -> Result<i32> {
        use Kind::*;
        Ok(match (self.kind, name) {
            (Accounts, "Count") => self.model.accounts.len() as i32,
            (Account, "AccountType") => self.model.accounts[self.account].2,
            (Items, "Count") => 5,
            (Message, "Class") => 43,
            (Message, "Size") if self.message == 2 => 2_000_000,
            (Message, "Size") => 1024,
            _ => panic!("unexpected Outlook fixture integer {name}"),
        })
    }
    fn utc_date(&self, name: &str, args: &[Arg]) -> Result<u64> {
        assert!(matches!(
            (self.kind, name, args),
            (
                Kind::Accessor,
                "GetProperty",
                [Arg::Text(
                    "http://schemas.microsoft.com/mapi/proptag/0x0E060040"
                )]
            )
        ));
        Ok(now() - if self.message >= 4 { 700000 } else { 2000 })
    }
    fn call(&self, name: &str, args: &[Arg]) -> Result<()> {
        assert!(matches!(
            (self.kind, name, args),
            (
                Kind::Items,
                "Sort",
                [Arg::Text("[ReceivedTime]"), Arg::Bool(true)]
            )
        ));
        Ok(())
    }
}
pub(super) fn with_session<R>(read: impl FnOnce(Node<'_>) -> Result<R>) -> Result<R> {
    read(Node::root(&Model::default()))
}

#[test]
fn selected_store_only_and_bounded_body_reads() {
    use super::{Mailbox, Selection, reader};
    let mut model = Model::default();
    model.accounts.push(("second@googlemail.com", "store-c", 1));
    let root = Node::root(&model);
    let Selection::Choose(choices) = reader::choose(&root, None).unwrap() else {
        panic!()
    };
    assert_eq!(choices, [FIXTURE, "second@googlemail.com"]);
    assert!(reader::choose(&root, Some("unrelated@example.test")).is_err());
    let Selection::Connected(selected) = reader::choose(&root, Some(FIXTURE)).unwrap() else {
        panic!()
    };
    let rows = reader::poll(&root, &selected).unwrap();
    assert_eq!(rows["rows"].as_array().unwrap().len(), 1);
    assert!(
        rows["rows"][0]["text"]
            .as_str()
            .unwrap()
            .contains("054719823")
    );
    assert_eq!(*model.bodies.borrow(), [(1, 3)]);
    assert!(
        reader::poll(
            &root,
            &Mailbox {
                store: "store-c".into(),
                ..selected.clone()
            }
        )
        .is_err()
    );
    model.deny = true;
    assert_eq!(
        reader::poll(&Node::root(&model), &selected),
        Err("classic-access")
    );
    model.accounts.push(("other@example.test", "store-b", 2));
    assert!(reader::choose(&Node::root(&model), Some(FIXTURE)).is_err());
    assert_eq!(
        reader::poll(&Node::root(&model), &selected),
        Err("classic-changed")
    );
}
