use crate::{Result, field, now};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use reqwest::{
    Url,
    blocking::{Client, RequestBuilder},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::io::{self, ErrorKind, Read};
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr, TcpListener};
use std::time::{Duration, Instant};

const GOOGLE: &str = "https://www.googleapis.com/auth/gmail.readonly";
const MICROSOFT: &str =
    "offline_access https://graph.microsoft.com/Mail.Read https://graph.microsoft.com/User.Read";
pub const GMAIL: &str = "https://gmail.googleapis.com/gmail/v1/users/me/";
pub const GRAPH: &str = "https://graph.microsoft.com/v1.0/me/";
const MAX_JSON_BYTES: u64 = 1_000_000;

pub fn http() -> Result<Client> {
    Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|_| "network-error")
}

#[cfg(test)]
pub fn fetch(req: RequestBuilder) -> Result<Value> {
    crate::fixture::fetch(req.build().map_err(|_| "invalid-request")?)
}

#[cfg(not(test))]
pub fn fetch(req: RequestBuilder) -> Result<Value> {
    let res = req.send().map_err(|_| "network-error")?;
    match res.status().as_u16() {
        200 => (),
        400 | 401 | 403 => return Err("access-denied"),
        429 => return Err("rate-limited"),
        _ => return Err("provider-error"),
    }
    if res.content_length().is_some_and(|n| n > MAX_JSON_BYTES) {
        return Err("message-too-large");
    }
    read_json(res)
}

pub(super) fn read_json(body: impl Read) -> Result<Value> {
    let mut data = Vec::new();
    body.take(MAX_JSON_BYTES + 1)
        .read_to_end(&mut data)
        .map_err(|_| "provider-error")?;
    if data.len() as u64 > MAX_JSON_BYTES {
        return Err("message-too-large");
    }
    serde_json::from_slice(&data).map_err(|_| "provider-error")
}

fn random() -> Result<String> {
    let mut data = [0u8; 32];
    getrandom::fill(&mut data).map_err(|_| "authorization-failed")?;
    Ok(URL_SAFE_NO_PAD.encode(data))
}

pub fn guid(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(i, b)| {
            if [8, 13, 18, 23].contains(&i) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
}

fn valid_client(s: &str) -> bool {
    (8..=256).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

fn valid_address(account: &str) -> bool {
    account.len() <= 254
        && account.split_once('@').is_some_and(|(local, domain)| {
            !local.is_empty() && !domain.is_empty() && !domain.contains('@')
        })
        && account
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"@._%+-".contains(&b))
}

fn setup(m: &Value, expected_account: Option<&str>) -> Result<Value> {
    let service = field(m, "provider");
    let account = expected_account.map(|s| s.trim().to_ascii_lowercase());
    if account
        .as_ref()
        .is_some_and(|address| !valid_address(address))
    {
        return Err("invalid-account");
    }
    let id = field(m, "clientId");
    let secret = field(m, "clientSecret");
    match service {
        "gmail"
            if valid_client(id)
                && id.ends_with(".apps.googleusercontent.com")
                && valid_client(secret) => {}
        "outlook" if guid(id) && secret.is_empty() => (),
        _ => return Err("invalid-client"),
    }
    Ok(json!({"provider":service,"account":account,"clientId":id,"clientSecret":secret}))
}

fn scopes(service: &str, scopes: &str) -> bool {
    if service == "gmail" {
        return scopes.trim() == GOOGLE;
    }
    let mut mail = false;
    let mut user = false;
    for s in scopes.split_whitespace() {
        match s
            .strip_prefix("https://graph.microsoft.com/")
            .unwrap_or(s)
            .to_ascii_lowercase()
            .as_str()
        {
            "mail.read" => mail = true,
            "user.read" => user = true,
            "offline_access" | "openid" | "profile" | "email" => (),
            _ => return false,
        }
    }
    mail && user
}

fn callback(redirect: &str, path: &str, state: &str) -> Result<String> {
    if !path.starts_with("/?") || path.len() > 16384 {
        return Err("bad-callback");
    }
    let url = Url::parse(&format!("{redirect}{path}")).map_err(|_| "bad-callback")?;
    let mut params = std::collections::HashMap::new();
    for (key, val) in url.query_pairs() {
        if params.insert(key, val).is_some() {
            return Err("bad-callback");
        }
    }
    if !params.get("state").is_some_and(|s| s == state) {
        return Err("bad-callback");
    }
    if params.contains_key("error") {
        return Err("authorization-denied");
    }
    params
        .get("code")
        .filter(|s| !s.is_empty() && s.len() <= 8192)
        .map(|v| v.to_string())
        .ok_or("bad-callback")
}

#[cfg(windows)]
fn listen(addr: SocketAddr) -> io::Result<TcpListener> {
    use socket2::{Domain, Socket, Type};
    use std::os::windows::io::AsRawSocket;
    use windows::Win32::Networking::WinSock::{
        SO_EXCLUSIVEADDRUSE, SOCKET, SOL_SOCKET, setsockopt,
    };

    let sock = Socket::new(Domain::for_address(addr), Type::STREAM, None)?;
    // Reserve this address even against another socket using SO_REUSEADDR.
    // The socket and the BOOL option remain valid throughout the Winsock call.
    let rc = unsafe {
        setsockopt(
            SOCKET(sock.as_raw_socket() as usize),
            SOL_SOCKET,
            SO_EXCLUSIVEADDRUSE,
            Some(&1i32.to_ne_bytes()),
        )
    };
    if rc != 0 {
        return Err(io::Error::last_os_error());
    }
    sock.bind(&addr.into())?;
    sock.listen(32)?;
    Ok(sock.into())
}

#[cfg(not(windows))]
fn listen(addr: SocketAddr) -> io::Result<TcpListener> {
    TcpListener::bind(addr)
}

fn ipv6_unavailable(error: &io::Error) -> bool {
    #[cfg(windows)]
    if let Some(code) = error.raw_os_error() {
        use windows::Win32::Networking::WinSock::{
            WSAEADDRNOTAVAIL, WSAEAFNOSUPPORT, WSAEPROTONOSUPPORT,
        };
        return [WSAEADDRNOTAVAIL.0, WSAEAFNOSUPPORT.0, WSAEPROTONOSUPPORT.0].contains(&code);
    }
    matches!(
        error.kind(),
        ErrorKind::AddrNotAvailable | ErrorKind::Unsupported
    )
}

fn callback_servers(google: bool) -> Result<(u16, Vec<tiny_http::Server>)> {
    // Outlook's registered localhost redirect may resolve to either loopback.
    // Reserve both on one port before sending the authorization URL.
    for _ in 0..8 {
        let v4 = listen((Ipv4Addr::LOCALHOST, 0).into()).map_err(|_| "callback-unavailable")?;
        let port = v4.local_addr().map_err(|_| "callback-unavailable")?.port();
        let mut listeners = vec![v4];
        if !google {
            match listen((Ipv6Addr::LOCALHOST, port).into()) {
                Ok(v6) => listeners.push(v6),
                Err(e) if ipv6_unavailable(&e) => (),
                Err(e)
                    if matches!(e.kind(), ErrorKind::AddrInUse | ErrorKind::PermissionDenied) =>
                {
                    continue;
                }
                Err(_) => return Err("callback-unavailable"),
            }
        }
        let mut servers = Vec::new();
        for listener in listeners {
            let srv = tiny_http::Server::from_listener(listener, None)
                .map_err(|_| "callback-unavailable")?;
            servers.push(srv);
        }
        return Ok((port, servers));
    }
    Err("callback-unavailable")
}

// Keep provider, PKCE, profile and callback validation identical on both platforms.
pub fn connect_with(
    http: &Client,
    m: &Value,
    expected_account: Option<&str>,
    announce: impl FnOnce(&str) -> Result<()>,
    cancelled: impl Fn() -> bool,
) -> Result<Value> {
    let mut record = setup(m, expected_account)?;
    let google = record["provider"] == "gmail";
    let (port, servers) = callback_servers(google)?;
    let bind = format!("{}:{port}", if google { "127.0.0.1" } else { "localhost" });
    let redirect = format!("http://{bind}");
    let state = random()?;
    let verifier = random()?;
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let mut url = Url::parse(if google {
        "https://accounts.google.com/o/oauth2/v2/auth"
    } else {
        "https://login.microsoftonline.com/common/oauth2/v2.0/authorize"
    })
    .unwrap();
    url.query_pairs_mut().extend_pairs([
        ("client_id", field(&record, "clientId")),
        ("scope", if google { GOOGLE } else { MICROSOFT }),
        ("redirect_uri", &redirect),
        ("state", &state),
        ("code_challenge", &challenge),
        ("code_challenge_method", "S256"),
        ("response_type", "code"),
        (
            "prompt",
            match (expected_account, google) {
                (None, true) => "select_account consent",
                (None, false) => "select_account",
                (Some(_), _) => "consent",
            },
        ),
    ]);
    if google {
        url.query_pairs_mut()
            .append_pair("access_type", "offline")
            .append_pair("include_granted_scopes", "false");
    }
    announce(url.as_str())?;
    let deadline = Instant::now() + Duration::from_secs(240);
    for srv in servers.iter().cycle() {
        if cancelled() {
            return Err("authorization-cancelled");
        }
        let remaining = deadline
            .checked_duration_since(Instant::now())
            .ok_or("authorization-timeout")?;
        let wait = if servers.len() > 1 {
            remaining.min(Duration::from_millis(100))
        } else {
            remaining.min(Duration::from_millis(250))
        };
        let Some(req) = srv.recv_timeout(wait).map_err(|_| "callback-unavailable")? else {
            continue;
        };
        let code = if req.method() == &tiny_http::Method::Get
            && req
                .headers()
                .iter()
                .filter(|h| h.field.equiv("Host"))
                .map(|h| h.value.as_str())
                .eq([bind.as_str()])
        {
            callback(&redirect, req.url(), &state)
        } else {
            Err("bad-callback")
        };
        if code == Err("bad-callback") {
            let _ = req.respond(tiny_http::Response::empty(400));
            continue;
        }
        let _ = req.respond(
            tiny_http::Response::from_string(
                "Return to Quick Fill settings for the result. You can close this tab.",
            )
            .with_header(
                "Cache-Control: no-store"
                    .parse::<tiny_http::Header>()
                    .unwrap(),
            )
            .with_header(
                "Content-Security-Policy: default-src 'none'; frame-ancestors 'none'"
                    .parse::<tiny_http::Header>()
                    .unwrap(),
            ),
        );
        exchange(http, &mut record, Some((&code?, &verifier, &redirect)))?;
        return Ok(record);
    }
    Err("callback-unavailable")
}

fn profile_address(http: &Client, record: &Value, token: &str) -> Result<String> {
    let google = record["provider"] == "gmail";
    let url = if google {
        format!("{GMAIL}profile")
    } else {
        format!(
            "{}?$select=mail,userPrincipalName",
            GRAPH.trim_end_matches('/')
        )
    };
    let profile = fetch(http.get(url).bearer_auth(token))?;
    let address = if google {
        field(&profile, "emailAddress")
    } else if !field(&profile, "mail").is_empty() {
        field(&profile, "mail")
    } else {
        field(&profile, "userPrincipalName")
    };
    if !valid_address(address) {
        return Err("account-mismatch");
    }
    Ok(address.to_ascii_lowercase())
}

pub fn exchange(
    http: &Client,
    record: &mut Value,
    grant: Option<(&str, &str, &str)>,
) -> Result<()> {
    let google = record["provider"] == "gmail";
    let mut form = vec![("client_id", field(record, "clientId"))];
    if google {
        form.push(("client_secret", field(record, "clientSecret")));
    } else {
        form.push(("scope", MICROSOFT));
    }
    if let Some((code, verifier, redirect)) = grant {
        form.extend([
            ("grant_type", "authorization_code"),
            ("code", code),
            ("code_verifier", verifier),
            ("redirect_uri", redirect),
        ]);
    } else {
        form.extend([
            ("grant_type", "refresh_token"),
            ("refresh_token", field(record, "refresh")),
        ]);
    }
    let url = if google {
        "https://oauth2.googleapis.com/token"
    } else {
        "https://login.microsoftonline.com/common/oauth2/v2.0/token"
    };
    let data = fetch(http.post(url).form(&form))?;
    let result = accept_tokens(http, record, &data, grant.is_some());
    if google && grant.is_some() && result.is_err() {
        // A rejected new consent can still mint a Google grant. Revoke only
        // a token from this response, never a previously saved credential.
        let token = ["refresh_token", "access_token"]
            .iter()
            .map(|key| field(&data, key))
            .find(|token| valid_token(token));
        if token.is_some_and(|value| !revoke_google(http, value)) {
            return Err("revocation-failed");
        }
    }
    result
}

fn valid_token(token: &str) -> bool {
    (8..=16384).contains(&token.len()) && token.bytes().all(|b| b.is_ascii_graphic())
}

pub fn revoke_google(http: &Client, token: &str) -> bool {
    if !valid_token(token) {
        return false;
    }
    let request = http
        .post("https://oauth2.googleapis.com/revoke")
        .form(&[("token", token)]);
    #[cfg(test)]
    {
        request.build().is_ok_and(crate::fixture::revoke)
    }
    #[cfg(not(test))]
    {
        request.send().is_ok_and(|r| r.status().is_success())
    }
}

fn accept_tokens(
    http: &Client,
    record: &mut Value,
    data: &Value,
    initial_consent: bool,
) -> Result<()> {
    let scope = data["scope"]
        .as_str()
        .unwrap_or_else(|| field(record, "scope"));
    if !scopes(field(record, "provider"), scope) {
        return Err("scope-mismatch");
    }
    let access = field(data, "access_token");
    let refresh = data["refresh_token"]
        .as_str()
        .unwrap_or_else(|| field(record, "refresh"));
    let expiry = data["expires_in"].as_u64().unwrap_or(0);
    if !field(data, "token_type").eq_ignore_ascii_case("bearer")
        || !(1..=86400).contains(&expiry)
        || [access, refresh].iter().any(|s| !valid_token(s))
    {
        return Err("invalid-token");
    }
    let address = profile_address(http, record, access)?;
    // Only a new authorization can choose an account. Refresh must match the original.
    if !(initial_consent && record["account"].is_null())
        && !address.eq_ignore_ascii_case(field(record, "account"))
    {
        return Err("account-mismatch");
    }
    let tokens = json!({"account":address,"access":access,"refresh":refresh,"expiry":now()+expiry*1000,"scope":scope});
    record
        .as_object_mut()
        .ok_or("invalid-token")?
        .extend(tokens.as_object().unwrap().clone());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_unavailable_ipv6_allows_an_ipv4_only_outlook_redirect() {
        assert!(ipv6_unavailable(&ErrorKind::AddrNotAvailable.into()));
        assert!(ipv6_unavailable(&ErrorKind::Unsupported.into()));
        assert!(!ipv6_unavailable(&ErrorKind::AddrInUse.into()));
        assert!(!ipv6_unavailable(&ErrorKind::PermissionDenied.into()));
    }
    #[test]
    fn scopes_fail_closed() {
        assert!(scopes("gmail", GOOGLE));
        assert!(!scopes(
            "gmail",
            &format!("{GOOGLE} https://mail.google.com/")
        ));
        assert!(scopes("outlook", "Mail.Read User.Read"));
        assert!(!scopes("outlook", "Mail.Read User.Read Mail.Send"));
        assert!(!scopes("outlook", "Mail.ReadBasic User.Read"));
    }
    #[test]
    fn loopback_state_and_duplicates() {
        let cb = |path: &str| callback("http://localhost:1234", path, "secret");
        assert_eq!(cb("/?state=secret&code=abc").unwrap(), "abc");
        for bad in [
            "/?state=wrong&code=abc",
            "/?state=secret&code=a&code=b",
            "/?state=secret&state=secret&code=a",
            "//evil/?state=secret&code=a",
        ] {
            assert!(cb(bad).is_err());
        }
        assert!(guid("6b03f950-77d2-4431-be52-f6077fa88cf5"));
        assert!(!guid("../../file"));
    }
}
