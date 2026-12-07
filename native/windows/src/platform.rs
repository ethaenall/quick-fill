use crate::Result;
use serde_json::Value;
#[cfg(windows)]
use serde_json::json;

#[cfg(windows)]
use windows::{
    Security::Credentials::UI::{
        UserConsentVerificationResult, UserConsentVerifier, UserConsentVerifierAvailability,
    },
    Win32::{
        Foundation::CloseHandle,
        System::{Threading::*, WinRT::*},
        UI::WindowsAndMessaging::*,
    },
    core::{HSTRING, PWSTR, factory},
};

#[cfg(windows)]
pub fn hello(action: &str, host: &str) -> Result<Value> {
    const UNAVAILABLE: &str = "auth-unavailable";
    // Each verification has its own native messaging process and MTA.
    unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.map_err(|_| UNAVAILABLE)?;
    let available = UserConsentVerifier::CheckAvailabilityAsync()
        .and_then(|op| op.join())
        .map_err(|_| UNAVAILABLE)?
        == UserConsentVerifierAvailability::Available;
    if action == "getCodePolicy" {
        return Ok(json!({"available":available,"riskMode":false}));
    }
    if !available {
        return Err(UNAVAILABLE);
    }
    let prompt = match action {
        "testCodeUnlock" => "Test Quick Fill on this PC".to_owned(),
        "authorizeCode" | "unlockForFill" if valid_host(host) => {
            format!("Quick Fill · Unlock the verification code for {host}")
        }
        _ => return Err("invalid-request"),
    };
    // A service worker receives --parent-window=0. Attach only to the foreground
    // browser. The extension checks the actual target before and after Hello.
    unsafe {
        let hwnd = GetForegroundWindow();
        let mut pid = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        let process =
            OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).map_err(|_| "inactive")?;
        let mut path = [0u16; 1024];
        let mut size = path.len() as u32;
        let result = QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_WIN32,
            PWSTR(path.as_mut_ptr()),
            &mut size,
        );
        let _ = CloseHandle(process);
        result.map_err(|_| "inactive")?;
        let path = String::from_utf16_lossy(&path[..size as usize]).to_ascii_lowercase();
        if !path.ends_with("\\chrome.exe") && !path.ends_with("\\msedge.exe") {
            return Err("inactive");
        }
        let verifier = factory::<UserConsentVerifier, IUserConsentVerifierInterop>()
            .map_err(|_| UNAVAILABLE)?;
        let op: windows_future::IAsyncOperation<UserConsentVerificationResult> = verifier
            .RequestVerificationForWindowAsync(hwnd, &HSTRING::from(prompt))
            .map_err(|_| UNAVAILABLE)?;
        match op.join().map_err(|_| "auth-failed")? {
            UserConsentVerificationResult::Verified => {
                Ok(json!({"authorized":true,"automatic":false}))
            }
            UserConsentVerificationResult::Canceled => Err("auth-cancelled"),
            _ => Err("auth-failed"),
        }
    }
}

#[cfg(any(test, windows))]
fn valid_host(host: &str) -> bool {
    !host.is_empty()
        && host.len() <= 253
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))
}

#[cfg(not(windows))]
pub fn hello(_: &str, _: &str) -> Result<Value> {
    Err("windows-required")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn prompt_host() {
        assert!(valid_host("apply.campus.edu"));
        for bad in ["", "one\ntwo", "name@site", "foo/path", "foo\u{202e}bar"] {
            assert!(!valid_host(bad));
        }
    }
}
