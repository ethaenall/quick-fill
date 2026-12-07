use super::reader::{Arg, Object};
use crate::Result;
use windows::{
    Win32::System::{
        Com::{
            COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize, DISPATCH_METHOD,
            DISPATCH_PROPERTYGET, DISPPARAMS, IDispatch,
        },
        Ole::GetActiveObject,
        Variant::{VARIANT, VT_BSTR, VT_DATE, VT_DISPATCH, VT_EMPTY, VT_I4, VT_NULL},
    },
    core::{GUID, HSTRING, Interface, PCWSTR},
};

const READ: &str = "classic-access";
#[cfg(not(test))]
const OUTLOOK: GUID = GUID::from_u128(0x0006f03a_0000_0000_c000_000000000046);
pub(super) struct Dispatch(IDispatch);
struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}

#[cfg(not(test))]
pub(super) fn with_session<R>(read: impl FnOnce(Dispatch) -> Result<R>) -> Result<R> {
    attach(&OUTLOOK, read)
}

fn attach<R>(class: &GUID, read: impl FnOnce(Dispatch) -> Result<R>) -> Result<R> {
    unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }
        .ok()
        .map_err(|_| READ)?;
    let _apartment = Apartment;
    let mut application = None;
    // GetActiveObject never starts Outlook, selects a default profile or logs on.
    unsafe { GetActiveObject(class, None, &mut application) }.map_err(|_| "classic-unavailable")?;
    let app = Dispatch(
        application
            .ok_or("classic-unavailable")?
            .cast()
            .map_err(|_| READ)?,
    );
    read(app.object("Session", &[])?)
}

impl Dispatch {
    fn invoke(&self, name: &str, args: &[Arg]) -> Result<VARIANT> {
        let name = HSTRING::from(name);
        let iid_null = GUID::zeroed();
        let mut id = 0;
        // Outlook exposes the English automation names with the en-US LCID.
        let lcid = 0x0409;
        unsafe {
            self.0
                .GetIDsOfNames(&iid_null, &PCWSTR(name.as_ptr()), 1, lcid, &mut id)
        }
        .map_err(|_| READ)?;
        let mut values: Vec<VARIANT> = args
            .iter()
            .rev()
            .map(|arg| match arg {
                Arg::Int(v) => (*v).into(),
                Arg::Bool(v) => (*v).into(),
                Arg::Text(v) => (*v).into(),
            })
            .collect();
        let params = DISPPARAMS {
            cArgs: values.len() as u32,
            rgvarg: if values.is_empty() {
                std::ptr::null_mut()
            } else {
                values.as_mut_ptr()
            },
            ..Default::default()
        };
        let flags = if args.is_empty() {
            DISPATCH_PROPERTYGET
        } else {
            DISPATCH_METHOD | DISPATCH_PROPERTYGET
        };
        let mut value = VARIANT::default();
        unsafe {
            self.0.Invoke(
                id,
                &iid_null,
                lcid,
                flags,
                &params,
                Some(&mut value),
                None,
                None,
            )
        }
        .map_err(|_| READ)?;
        Ok(value)
    }
}
impl Object for Dispatch {
    fn object(&self, name: &str, args: &[Arg]) -> Result<Self> {
        IDispatch::try_from(&self.invoke(name, args)?)
            .map(Self)
            .map_err(|_| READ)
    }
    fn delivery_store(&self) -> Result<Option<Self>> {
        let v = self.invoke("DeliveryStore", &[])?;
        if matches!(v.vt(), VT_EMPTY | VT_NULL)
            || (v.vt() == VT_DISPATCH
                && unsafe { v.Anonymous.Anonymous.Anonymous.pdispVal.is_none() })
        {
            return Ok(None);
        }
        IDispatch::try_from(&v)
            .map(|store| Some(Self(store)))
            .map_err(|_| READ)
    }
    fn string(&self, name: &str) -> Result<String> {
        let v = self.invoke(name, &[])?;
        if v.vt() != VT_BSTR {
            return Err(READ);
        }
        // VARIANT owns the BSTR until the end of this method.
        let s = unsafe { &v.Anonymous.Anonymous.Anonymous.bstrVal };
        if s.len() > 131072 {
            return Err(READ);
        }
        String::from_utf16(s).map_err(|_| READ)
    }
    fn integer(&self, name: &str) -> Result<i32> {
        let v = self.invoke(name, &[])?;
        if v.vt() != VT_I4 {
            return Err(READ);
        }
        Ok(unsafe { v.Anonymous.Anonymous.Anonymous.lVal })
    }
    fn utc_date(&self, name: &str, args: &[Arg]) -> Result<u64> {
        let v = self.invoke(name, args)?;
        if v.vt() != VT_DATE {
            return Err(READ);
        }
        let days = unsafe { v.Anonymous.Anonymous.Anonymous.date };
        if !(25569.0..2958466.0).contains(&days) {
            return Err(READ);
        }
        Ok(((days - 25569.0) * 86400000.0).round() as u64)
    }
    fn call(&self, name: &str, args: &[Arg]) -> Result<()> {
        self.invoke(name, args).map(drop)
    }
}

#[cfg(test)]
#[test]
#[ignore = "requires the synthetic COM server from test/windows-outlook-com.ps1"]
fn synthetic_com_inbox() {
    use super::{Selection, reader};
    const FIXTURE: GUID = GUID::from_u128(0xe97dad24_c2df_452f_85bc_21e8f60eac1a);
    attach(&FIXTURE, |session| {
        let Selection::Connected(mailbox) = reader::choose(&session, None)? else {
            panic!()
        };
        assert_eq!(mailbox.address, "quickfill.synthetic@gmail.com");
        let rows = reader::poll(&session, &mailbox)?;
        assert_eq!(rows["rows"].as_array().unwrap().len(), 1);
        assert_eq!(rows["rows"][0]["from"], "admissions@fixture.edu");
        assert!(
            rows["rows"][0]["text"]
                .as_str()
                .unwrap()
                .contains("054719823")
        );
        Ok(())
    })
    .unwrap();
}
