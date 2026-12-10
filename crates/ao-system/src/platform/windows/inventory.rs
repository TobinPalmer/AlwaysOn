//! Hardware inventory for the `system` topic: hybrid-core clusters (GetLogicalProcessorInformationEx)
//! and drive health (Storage module: Get-PhysicalDisk / Get-StorageReliabilityCounter).
use std::time::Duration;

use once_cell::sync::OnceCell;
use windows_sys::Win32::System::SystemInformation::{
    GetLogicalProcessorInformationEx, RelationProcessorCore, SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX,
};

use crate::platform::{group_clusters, parse_disk_health, CoreCluster, DriveHealth};

/// Physical cores as `(EfficiencyClass, logical-processor indices)`.
fn processor_cores() -> Vec<(u8, Vec<usize>)> {
    let mut out = Vec::new();
    // SAFETY: probe for the size, then fill a u64-aligned buffer of that size; each record is
    // walked by its own `Size`, staying inside `len` bytes.
    unsafe {
        let mut len = 0u32;
        GetLogicalProcessorInformationEx(RelationProcessorCore, std::ptr::null_mut(), &mut len);
        if len == 0 {
            return out;
        }
        let mut buf = vec![0u64; (len as usize).div_ceil(8)];
        let base = buf.as_mut_ptr().cast::<u8>();
        if GetLogicalProcessorInformationEx(RelationProcessorCore, base.cast(), &mut len) == 0 {
            return out;
        }
        let mut off = 0usize;
        while off + std::mem::size_of::<u32>() * 2 <= len as usize {
            let rec = &*base.add(off).cast::<SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX>();
            if rec.Size == 0 {
                break;
            }
            if rec.Relationship == RelationProcessorCore {
                let p = &rec.Anonymous.Processor;
                let masks = std::slice::from_raw_parts(p.GroupMask.as_ptr(), p.GroupCount.max(1) as usize);
                let mut threads = Vec::new();
                for m in masks {
                    for bit in 0..usize::BITS as usize {
                        if m.Mask & (1usize << bit) != 0 {
                            threads.push(m.Group as usize * 64 + bit);
                        }
                    }
                }
                out.push((p.EfficiencyClass, threads));
            }
            off += rec.Size as usize;
        }
    }
    out
}

/// Core clusters on a hybrid CPU (empty when every core is the same class). Cached: topology
/// doesn't change while the agent runs.
pub fn cpu_clusters(brand: &str) -> Vec<CoreCluster> {
    static CACHE: OnceCell<Vec<CoreCluster>> = OnceCell::new();
    CACHE.get_or_init(|| group_clusters(&processor_cores(), brand)).clone()
}

const DISK_PS: &str = r#"$ErrorActionPreference='SilentlyContinue'
$parts = @(Get-Partition | Where-Object { $_.DriveLetter } | ForEach-Object { [pscustomobject]@{ l = [string]$_.DriveLetter; d = [int]$_.DiskNumber } })
$disks = @(Get-PhysicalDisk | ForEach-Object {
  $r = $_ | Get-StorageReliabilityCounter
  [pscustomobject]@{ id = [string]$_.DeviceId; model = $_.FriendlyName; bus = [string]$_.BusType; health = [string]$_.HealthStatus;
    wear = $r.Wear; temp = $r.Temperature; hours = $r.PowerOnHours; errs = $r.ReadErrorsUncorrected }
})
[pscustomobject]@{ parts = $parts; disks = $disks } | ConvertTo-Json -Depth 3 -Compress"#;

/// Drive health per physical disk. Reliability counters (wear, temperature, hours, errors) need
/// an elevated agent; without it only the drive's own health verdict, model and bus are known.
pub async fn disk_health() -> Vec<DriveHealth> {
    let out = ao_core::cmd::powershell(DISK_PS, Duration::from_secs(60)).await;
    parse_disk_health(&out.stdout)
}
