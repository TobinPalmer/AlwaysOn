//! Read-only view of the IPVanish app's own files (`platform::ipvanish_dir()`): the newest
//! `Settings/appsettings_<ver>.json` (kill switch, DNS/IPv6 leak protection, selected location, protocol) and
//! `cache.dat`, the app's Json.NET server catalog (continent → country → city → servers).
//!
//! IPVanish has no CLI or documented settings API, so nothing here writes: changing the kill switch or DNS
//! protection stays in the app (the routes answer 501).
use crate::platform;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Settings {
    pub kill_switch: Option<bool>,
    pub dns_protection: Option<bool>,
    pub ipv6_protection: Option<bool>,
    /// Location picked in the app, as (country code, city code), e.g. (`US`, `chi`).
    pub selected: Option<(String, String)>,
    /// Location of the last (or current) connection.
    pub last: Option<(String, String)>,
    /// `ikev2` | `wireguard` | `openvpn_udp` | `openvpn_tcp`
    pub protocol: Option<String>,
}

fn nonempty(v: &Value) -> Option<String> {
    v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(String::from)
}

pub fn parse_settings(v: &Value) -> Settings {
    let net = &v["network"];
    let vpn = &v["vpn"];
    let kill_switch = match &net["killSwitch"] {
        Value::Bool(b) => Some(*b),
        Value::String(s) if !s.is_empty() => Some(!s.eq_ignore_ascii_case("disabled") && !s.eq_ignore_ascii_case("off")),
        _ => None,
    };
    let protocol = nonempty(&vpn["connectionProtocol"]).map(|p| match p.to_ascii_lowercase().as_str() {
        "openvpn" => {
            if nonempty(&vpn["openVpnProtocol"]).is_some_and(|t| t.eq_ignore_ascii_case("tcp")) {
                "openvpn_tcp".to_string()
            } else {
                "openvpn_udp".to_string()
            }
        }
        other => other.to_string(),
    });
    let pair = |cc: &str, city: &str| Some((nonempty(&vpn[cc])?, nonempty(&vpn[city])?));
    Settings {
        kill_switch,
        dns_protection: net["dnsLeakProtection"].as_bool(),
        ipv6_protection: net["iPv6LeakProtection"].as_bool(),
        selected: pair("selectedCountry", "selectedCity"),
        last: pair("lastConnectedCountry", "lastConnectedCity"),
        protocol,
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Server {
    pub host: String,
    pub ip: String,
    pub load: f64,
    pub maintenance: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct City {
    pub country_code: String,
    pub country: String,
    pub code: String,
    pub name: String,
    pub servers: Vec<Server>,
}

impl City {
    /// Mean load of the servers in service (0-100).
    pub fn load(&self) -> f64 {
        let up: Vec<f64> = self.servers.iter().filter(|s| !s.maintenance).map(|s| s.load).collect();
        if up.is_empty() {
            return 0.0;
        }
        (up.iter().sum::<f64>() / up.len() as f64).round()
    }

    /// The least-loaded server in service.
    pub fn best(&self) -> Option<&Server> {
        self.servers.iter().filter(|s| !s.maintenance && !s.ip.is_empty()).min_by(|a, b| a.load.total_cmp(&b.load))
    }
}

fn children(n: &Value) -> &[Value] {
    match &n["Children"] {
        Value::Object(o) => o.get("$values").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]),
        Value::Array(a) => a.as_slice(),
        _ => &[],
    }
}

fn is_server(n: &Value) -> bool {
    n["$type"].as_str().is_some_and(|t| t.contains(".Server,")) || n.get("Hostname").is_some()
}

fn walk(n: &Value, parent: Option<&Value>, out: &mut Vec<City>) {
    let kids = children(n);
    if kids.iter().any(is_server) {
        let servers = kids
            .iter()
            .filter(|k| is_server(k))
            .map(|s| Server {
                host: nonempty(&s["Hostname"]).unwrap_or_default(),
                ip: nonempty(&s["IP"]).unwrap_or_default(),
                load: s["Load"].as_f64().unwrap_or(0.0),
                maintenance: s["InMaintenance"].as_bool().unwrap_or(false),
            })
            .collect();
        let p = parent.unwrap_or(&Value::Null);
        out.push(City {
            country_code: nonempty(&n["ParentId"]).or_else(|| nonempty(&p["Id"])).unwrap_or_default(),
            country: nonempty(&p["Name"]).unwrap_or_default(),
            code: nonempty(&n["Id"]).unwrap_or_default(),
            name: nonempty(&n["Name"]).unwrap_or_default(),
            servers,
        });
        return;
    }
    for k in kids {
        walk(k, Some(n), out);
    }
}

/// Flatten the catalog into cities (in the app's order).
pub fn parse_catalog(v: &Value) -> Vec<City> {
    let roots: Vec<&Value> = match v {
        Value::Object(o) if o.contains_key("$values") => o["$values"].as_array().map(|a| a.iter().collect()).unwrap_or_default(),
        Value::Array(a) => a.iter().collect(),
        other => vec![other],
    };
    let mut out = vec![];
    for r in roots {
        walk(r, None, &mut out);
    }
    out
}

/// `UK` (IPVanish) and `GB` (ISO) are the same country.
fn same_country(a: &str, b: &str) -> bool {
    let norm = |s: &str| if s.eq_ignore_ascii_case("uk") { "GB".to_string() } else { s.to_ascii_uppercase() };
    norm(a) == norm(b)
}

/// Find a city by country code and city name or code (case-insensitive).
pub fn find_city<'a>(cities: &'a [City], country_code: &str, city: &str) -> Option<&'a City> {
    let c = city.trim();
    cities.iter().find(|x| {
        (country_code.is_empty() || same_country(&x.country_code, country_code)) && (x.name.eq_ignore_ascii_case(c) || x.code.eq_ignore_ascii_case(c))
    })
}

fn read_json(p: &Path) -> Option<Value> {
    let s = std::fs::read_to_string(p).ok()?;
    serde_json::from_str(s.trim_start_matches('\u{feff}')).ok()
}

fn newest_settings(dir: &Path) -> Option<PathBuf> {
    std::fs::read_dir(dir.join("Settings"))
        .ok()?
        .flatten()
        .filter(|e| {
            let n = e.file_name().to_string_lossy().to_ascii_lowercase();
            n.starts_with("appsettings") && n.ends_with(".json")
        })
        .max_by_key(|e| e.metadata().and_then(|m| m.modified()).unwrap_or(SystemTime::UNIX_EPOCH))
        .map(|e| e.path())
}

/// Is the IPVanish app installed for this user (its data folder exists)?
pub fn installed() -> bool {
    platform::ipvanish_dir().is_some_and(|d| d.is_dir())
}

/// Current app settings (blocking; small file). None when IPVanish isn't installed.
pub fn settings() -> Option<Settings> {
    let dir = platform::ipvanish_dir()?;
    read_json(&newest_settings(&dir)?).map(|v| parse_settings(&v))
}

type Cached = Option<(SystemTime, Arc<Vec<City>>)>;
static CATALOG: Mutex<Cached> = Mutex::new(None);

/// The server catalog (blocking; ~5 MB, parsed once per file change).
pub fn catalog() -> Option<Arc<Vec<City>>> {
    let path = platform::ipvanish_dir()?.join("cache.dat");
    let mtime = std::fs::metadata(&path).and_then(|m| m.modified()).ok()?;
    if let Some((t, c)) = CATALOG.lock().ok()?.as_ref() {
        if *t == mtime {
            return Some(c.clone());
        }
    }
    let cities = Arc::new(parse_catalog(&read_json(&path)?));
    if cities.is_empty() {
        return None;
    }
    if let Ok(mut g) = CATALOG.lock() {
        *g = Some((mtime, cities.clone()));
    }
    Some(cities)
}

/// Settings + catalog off the async runtime.
pub async fn load() -> (Option<Settings>, Option<Arc<Vec<City>>>) {
    tokio::task::spawn_blocking(|| (settings(), catalog())).await.unwrap_or((None, None))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn settings_file() {
        let v = json!({
            "user": {"username": "x", "password": "y"},
            "network": {"killSwitch": "Disabled", "dnsLeakProtection": true, "iPv6LeakProtection": true},
            "vpn": {"selectedCountry": "US", "selectedCity": "chi", "lastConnectedCountry": "NL", "lastConnectedCity": "ams",
                    "connectionProtocol": "OpenVPN", "openVpnProtocol": "TCP"}
        });
        let s = parse_settings(&v);
        assert_eq!(s.kill_switch, Some(false));
        assert_eq!(s.dns_protection, Some(true));
        assert_eq!(s.protocol.as_deref(), Some("openvpn_tcp"));
        assert_eq!(s.selected, Some(("US".into(), "chi".into())));
        assert_eq!(s.last, Some(("NL".into(), "ams".into())));
        let v = json!({"network": {"killSwitch": "Enabled"}, "vpn": {"selectedCity": "", "lastConnectedCountry": "NL", "lastConnectedCity": "ams", "connectionProtocol": "IKEv2"}});
        let s = parse_settings(&v);
        assert_eq!(s.kill_switch, Some(true));
        assert_eq!(s.dns_protection, None);
        assert_eq!(s.protocol.as_deref(), Some("ikev2"));
        assert_eq!(s.selected, None);
        assert_eq!(s.last, Some(("NL".into(), "ams".into())));
        assert_eq!(parse_settings(&json!({})), Settings::default());
    }

    #[test]
    fn catalog_tree() {
        let srv = |id: &str, ip: &str, load: i64, m: bool| {
            json!({"$type": "VpnSDK.Private.API.DTO.Server, VpnSDK.Private.API", "Id": id, "Hostname": format!("{id}.vpn.ipvanish.com"),
                   "IP": ip, "InMaintenance": m, "Load": load, "Parent": {"$ref": "5"}, "ParentId": &id[..3]})
        };
        let v = json!({"$type": "List", "$values": [{
            "$id": "1", "$type": "VpnSDK.Private.API.DTO.Network, VpnSDK.Private.API", "Id": "VPN", "Name": "VPN-Network",
            "Children": {"$values": [{
                "$id": "2", "Id": "NA", "Name": "North America", "Children": {"$values": [{
                    "$id": "3", "Id": "US", "Name": "United States", "Children": {"$values": [
                        {"$id": "5", "Id": "chi", "Name": "Chicago", "ParentId": "US", "Children": {"$values": [
                            srv("chi-a01", "1.1.1.1", 60, false), srv("chi-a02", "1.1.1.2", 20, false), srv("chi-a03", "1.1.1.3", 5, true)]}},
                        {"$id": "6", "Id": "nyc", "Name": "New York", "ParentId": "US", "Children": {"$values": [srv("nyc-b01", "2.2.2.2", 40, false)]}}
                    ]}}, {"$id": "4", "Id": "UK", "Name": "United Kingdom", "Children": {"$values": [
                        {"Id": "lon", "Name": "London", "ParentId": "UK", "Children": {"$values": [srv("lon-c01", "3.3.3.3", 10, false)]}}]}}
                ]}}]}
        }]});
        let c = parse_catalog(&v);
        assert_eq!(c.len(), 3);
        assert_eq!((c[0].country_code.as_str(), c[0].country.as_str(), c[0].name.as_str()), ("US", "United States", "Chicago"));
        assert_eq!(c[0].load(), 40.0);
        assert_eq!(c[0].best().unwrap().ip, "1.1.1.2");
        assert_eq!(find_city(&c, "us", "new york").unwrap().code, "nyc");
        assert_eq!(find_city(&c, "GB", "LON").unwrap().name, "London");
        assert!(find_city(&c, "US", "London").is_none());
    }
}
