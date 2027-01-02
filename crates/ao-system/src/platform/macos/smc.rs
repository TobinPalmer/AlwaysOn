//! AppleSMC fan and sensor access. Only the timed macOS cooling helper writes fan mode and maximum target.
use std::ffi::{c_char, c_void};
use std::sync::OnceLock;

use parking_lot::Mutex;

type KernReturn = i32;
type IoObject = u32;

#[link(name = "IOKit", kind = "framework")]
unsafe extern "C" {
    fn IOServiceMatching(name: *const c_char) -> *mut c_void;
    fn IOServiceGetMatchingService(main_port: u32, matching: *mut c_void) -> IoObject;
    fn IOServiceOpen(service: IoObject, owning_task: u32, kind: u32, connect: *mut IoObject) -> KernReturn;
    fn IOObjectRelease(object: IoObject) -> KernReturn;
    fn IOConnectCallStructMethod(
        connection: IoObject,
        selector: u32,
        input: *const c_void,
        input_size: usize,
        output: *mut c_void,
        output_size: *mut usize,
    ) -> KernReturn;
}

unsafe extern "C" {
    static mach_task_self_: u32;
}

const KERNEL_INDEX_SMC: u32 = 2;
const CMD_READ_BYTES: u8 = 5;
const CMD_READ_INDEX: u8 = 8;
const CMD_READ_KEYINFO: u8 = 9;

#[repr(C)]
#[derive(Default, Clone, Copy)]
#[allow(dead_code)]
struct Vers {
    major: u8,
    minor: u8,
    build: u8,
    reserved: u8,
    release: u16,
}

#[repr(C)]
#[derive(Default, Clone, Copy)]
#[allow(dead_code)]
struct PLimit {
    version: u16,
    length: u16,
    cpu: u32,
    gpu: u32,
    mem: u32,
}

#[repr(C)]
#[derive(Default, Clone, Copy)]
#[allow(dead_code)]
struct KeyInfo {
    size: u32,
    kind: u32,
    attributes: u8,
}

#[repr(C)]
#[derive(Default, Clone, Copy)]
#[allow(dead_code)]
struct KeyData {
    key: u32,
    vers: Vers,
    p_limit: PLimit,
    info: KeyInfo,
    result: u8,
    status: u8,
    data8: u8,
    data32: u32,
    bytes: [u8; 32],
}

const _: () = assert!(std::mem::size_of::<KeyData>() == 80);

/// A decoded SMC value: its 4-char type and raw big/little-endian bytes.
#[derive(Debug, Clone)]
pub struct Value {
    pub kind: [u8; 4],
    pub bytes: Vec<u8>,
}

impl Value {
    /// Numeric value for the common SMC encodings (`flt `, `fpe2`, `sp78`, `ui8/16/32`, `si8/16`).
    pub fn as_f64(&self) -> Option<f64> {
        decode(&self.kind, &self.bytes)
    }
}

/// Decode an SMC payload. Apple Silicon uses little-endian `flt `; Intel-era types are big-endian
/// fixed point (`fpe2` = unsigned 14.2, `sp78` = signed 8.8).
pub fn decode(kind: &[u8; 4], b: &[u8]) -> Option<f64> {
    let be16 = || Some(u16::from_be_bytes([*b.first()?, *b.get(1)?]));
    Some(match kind {
        b"flt " => f32::from_le_bytes(b.get(..4)?.try_into().ok()?) as f64,
        b"fpe2" => be16()? as f64 / 4.0,
        b"sp78" => be16()? as i16 as f64 / 256.0,
        b"ui8 " => *b.first()? as f64,
        b"ui16" => be16()? as f64,
        b"ui32" => u32::from_be_bytes(b.get(..4)?.try_into().ok()?) as f64,
        b"si8 " => *b.first()? as i8 as f64,
        b"si16" => be16()? as i16 as f64,
        _ => return None,
    })
}

pub fn fourcc(s: &str) -> u32 {
    let b = s.as_bytes();
    u32::from_be_bytes([b[0], b[1], b[2], b[3]])
}

fn fourcc_str(k: u32) -> String {
    String::from_utf8_lossy(&k.to_be_bytes()).into_owned()
}

pub struct Smc {
    conn: Mutex<IoObject>,
}

impl Smc {
    /// The process-wide connection (opened lazily, kept for the lifetime of the agent).
    pub fn get() -> Option<&'static Smc> {
        static SMC: OnceLock<Option<Smc>> = OnceLock::new();
        SMC.get_or_init(Smc::open).as_ref()
    }

    fn open() -> Option<Smc> {
        unsafe {
            let matching = IOServiceMatching(c"AppleSMC".as_ptr());
            if matching.is_null() {
                return None;
            }
            // Consumes `matching`.
            let service = IOServiceGetMatchingService(0, matching);
            if service == 0 {
                return None;
            }
            let mut conn: IoObject = 0;
            let kr = IOServiceOpen(service, mach_task_self_, 0, &mut conn);
            IOObjectRelease(service);
            if kr != 0 || conn == 0 {
                tracing::debug!("AppleSMC open failed: {kr:#x}");
                return None;
            }
            Some(Smc { conn: Mutex::new(conn) })
        }
    }

    fn call(&self, input: &KeyData) -> Option<KeyData> {
        let conn = self.conn.lock();
        let mut out = KeyData::default();
        let mut out_size = std::mem::size_of::<KeyData>();
        let kr = unsafe {
            IOConnectCallStructMethod(
                *conn,
                KERNEL_INDEX_SMC,
                input as *const KeyData as *const c_void,
                std::mem::size_of::<KeyData>(),
                &mut out as *mut KeyData as *mut c_void,
                &mut out_size,
            )
        };
        (kr == 0 && out.result == 0).then_some(out)
    }

    fn key_info(&self, key: u32) -> Option<KeyInfo> {
        let input = KeyData { key, data8: CMD_READ_KEYINFO, ..Default::default() };
        self.call(&input).map(|o| o.info)
    }

    pub fn read(&self, key: &str) -> Option<Value> {
        self.read_raw(fourcc(key))
    }

    fn read_raw(&self, key: u32) -> Option<Value> {
        let info = self.key_info(key)?;
        let size = (info.size as usize).min(32);
        let input = KeyData { key, info, data8: CMD_READ_BYTES, ..Default::default() };
        let out = self.call(&input)?;
        Some(Value { kind: info.kind.to_be_bytes(), bytes: out.bytes[..size].to_vec() })
    }

    pub fn read_f64(&self, key: &str) -> Option<f64> {
        self.read(key)?.as_f64()
    }

    /// All keys the SMC exposes (a few thousand on Apple Silicon; enumerate once and cache).
    pub fn keys(&self) -> Vec<String> {
        let count = self.read_f64("#KEY").unwrap_or(0.0) as u32;
        (0..count.min(10_000))
            .filter_map(|i| {
                let input = KeyData { data8: CMD_READ_INDEX, data32: i, ..Default::default() };
                self.call(&input).map(|o| fourcc_str(o.key))
            })
            .collect()
    }
}

/// Fan speeds: `FNum` fans, actual RPM in `F<n>Ac`.
pub fn fans(smc: &Smc) -> Vec<(String, u32)> {
    let n = smc.read_f64("FNum").unwrap_or(0.0) as u32;
    (0..n.min(8))
        .filter_map(|i| {
            let rpm = smc.read_f64(&format!("F{i}Ac"))?;
            (rpm.is_finite() && rpm >= 0.0).then(|| (format!("Fan {}", i + 1), rpm.round() as u32))
        })
        .collect()
}

/// CPU die sensors. Apple Silicon names them `Tp..` (performance cores) and `Te..` (efficiency
/// cores) with per-generation suffixes, so discover them by enumeration; Intel Macs expose
/// `TC0P`/`TC0D`/`TC0E`/`TC0F` (proximity / die).
pub fn cpu_sensor_keys(smc: &Smc) -> Vec<String> {
    let mut keys: Vec<String> = smc
        .keys()
        .into_iter()
        .filter(|k| is_cpu_core_key(k))
        .filter(|k| smc.read(k).is_some_and(|v| &v.kind == b"flt " && v.as_f64().is_some_and(plausible_temp)))
        .collect();
    if keys.is_empty() {
        keys = ["TC0D", "TC0E", "TC0F", "TC0P", "TC0H"]
            .into_iter()
            .filter(|k| smc.read_f64(k).is_some_and(plausible_temp))
            .map(String::from)
            .collect();
    }
    keys
}

pub fn is_cpu_core_key(k: &str) -> bool {
    k.len() == 4 && (k.starts_with("Tp") || k.starts_with("Te")) && k[2..].chars().all(|c| c.is_ascii_alphanumeric())
}

pub fn plausible_temp(t: f64) -> bool {
    t.is_finite() && t > 5.0 && t < 130.0
}

/// Mean of the plausible readings (`None` when nothing usable).
pub fn average_temp(values: impl IntoIterator<Item = f64>) -> Option<f32> {
    let v: Vec<f64> = values.into_iter().filter(|t| plausible_temp(*t)).collect();
    (!v.is_empty()).then(|| (v.iter().sum::<f64>() / v.len() as f64) as f32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_smc_types() {
        assert_eq!(decode(b"flt ", &1234.5f32.to_le_bytes()), Some(1234.5));
        assert_eq!(decode(b"fpe2", &[0x1F, 0x40]), Some(2000.0)); // 8000 / 4
        assert_eq!(decode(b"sp78", &[0x2D, 0x80]), Some(45.5));
        assert_eq!(decode(b"ui8 ", &[2]), Some(2.0));
        assert_eq!(decode(b"ui32", &[0, 0, 0x08, 0x00]), Some(2048.0));
        assert_eq!(decode(b"si16", &[0xFF, 0xFE]), Some(-2.0));
        assert_eq!(decode(b"flag", &[1]), None);
        assert_eq!(decode(b"flt ", &[1, 2]), None);
    }

    #[test]
    fn key_helpers() {
        assert_eq!(fourcc("F0Ac"), 0x4630_4163);
        assert_eq!(fourcc_str(fourcc("#KEY")), "#KEY");
        assert!(is_cpu_core_key("Tp01") && is_cpu_core_key("Te0S") && is_cpu_core_key("Tp1h"));
        assert!(!is_cpu_core_key("TG0P") && !is_cpu_core_key("Tp0") && !is_cpu_core_key("TC0P"));
        assert_eq!(average_temp([40.0, 50.0, -1.0, 400.0, f64::NAN]), Some(45.0));
        assert_eq!(average_temp([0.0]), None);
    }

    #[test]
    fn layout_matches_iokit() {
        let d = KeyData::default();
        let base = &d as *const KeyData as usize;
        assert_eq!(&d.info as *const KeyInfo as usize - base, 28);
        assert_eq!(&d.result as *const u8 as usize - base, 40);
        assert_eq!(&d.data32 as *const u32 as usize - base, 44);
        assert_eq!(&d.bytes as *const [u8; 32] as usize - base, 48);
    }
}

impl Smc {
    fn set_fan(&self, i: usize, field: &str, bytes: &[u8]) -> Result<(), String> {
        let name = format!("F{i}{field}");
        let key = fourcc(&name);
        let info = self.key_info(key).ok_or_else(|| format!("Missing {name}"))?;
        if info.size as usize != bytes.len() || info.attributes & 0x40 == 0 {
            return Err(format!("Cannot write {name}"));
        }
        let mut input = KeyData {
            key,
            info,
            data8: 6,
            ..Default::default()
        };
        input.bytes[..bytes.len()].copy_from_slice(bytes);
        self.call(&input).ok_or_else(|| format!("macOS refused {name}"))?;
        Ok(())
    }

    pub(crate) fn limits(&self) -> Result<Vec<f32>, String> {
        let n = self.read_f64("FNum").unwrap_or_default() as usize;
        if !(1..=8).contains(&n) {
            return Err("No controllable fans".into());
        }
        (0..n)
            .map(|i| {
                let max = self.read_f64(&format!("F{i}Mx")).unwrap_or_default() as f32;
                let writable = |field: &str, kind: &[u8; 4]| {
                    self.key_info(fourcc(&format!("F{i}{field}")))
                        .is_some_and(|v| v.kind == u32::from_be_bytes(*kind) && v.attributes & 0x40 != 0)
                };
                if !(1000.0..=15000.0).contains(&max) || !writable("Md", b"ui8 ") || !writable("Tg", b"flt ") {
                    return Err("Unsupported SMC fan layout".into());
                }
                Ok(max)
            })
            .collect()
    }

    pub(crate) fn max_cooling(&self, limits: &[f32]) -> Result<(), String> {
        if (0..limits.len()).any(|i| self.read_f64(&format!("F{i}Md")) != Some(0.0)) {
            return Err("Return all fans to automatic control before boosting".into());
        }
        for (i, max) in limits.iter().enumerate() {
            let set = self
                .set_fan(i, "Md", &[1])
                .and_then(|_| self.set_fan(i, "Tg", &max.to_le_bytes()));
            // On Apple Silicon the read cache can lag a successful write.
            if set.is_err()
                || !(0..20).any(|_| {
                    std::thread::sleep(std::time::Duration::from_millis(100));
                    self.read_f64(&format!("F{i}Md")) == Some(1.0) && self.read_f64(&format!("F{i}Tg")) == Some(*max as f64)
                })
            {
                self.restore(i + 1)?;
                return Err(set.err().unwrap_or_else(|| "Fan boost did not take effect".into()));
            }
        }
        Ok(())
    }

    pub(crate) fn restore(&self, n: usize) -> Result<(), String> {
        for _ in 0..5 {
            for i in 0..n {
                let _ = self.set_fan(i, "Md", &[0]);
            }
            std::thread::sleep(std::time::Duration::from_millis(400));
            if (0..n).all(|i| self.read_f64(&format!("F{i}Md")) == Some(0.0)) {
                return Ok(());
            }
            std::thread::sleep(std::time::Duration::from_millis(150));
        }
        Err("Could not restore automatic cooling. Restart your Mac.".into())
    }
}
