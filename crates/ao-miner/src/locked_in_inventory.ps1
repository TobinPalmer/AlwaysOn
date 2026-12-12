$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Security.Principal;
public static class LockedInOwner {
  [StructLayout(LayoutKind.Sequential)] struct FileTime { public uint Low, High; }
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetProcessTimes(IntPtr p, out FileTime c, out FileTime e, out FileTime k, out FileTime u);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("advapi32.dll", SetLastError=true)] static extern bool OpenProcessToken(IntPtr p, uint access, out IntPtr token);
  [DllImport("advapi32.dll", SetLastError=true)] static extern bool GetTokenInformation(IntPtr token, int kind, IntPtr data, int length, out int needed);
  public static string Sid(int pid, long expectedTicks) {
    IntPtr p=OpenProcess(0x1000, false, pid), token=IntPtr.Zero, data=IntPtr.Zero;
    if (p == IntPtr.Zero) return null;
    try {
      FileTime c,e,k,u;
      if (!GetProcessTimes(p,out c,out e,out k,out u)) return null;
      if (DateTime.FromFileTimeUtc(((long)c.High << 32) | c.Low).Ticks != expectedTicks) return null;
      if (!OpenProcessToken(p, 0x0008, out token)) return null;
      int needed; GetTokenInformation(token, 1, IntPtr.Zero, 0, out needed);
      if (needed <= 0) return null;
      data=Marshal.AllocHGlobal(needed);
      if (!GetTokenInformation(token, 1, data, needed, out needed)) return null;
      return new SecurityIdentifier(Marshal.ReadIntPtr(data)).Value;
    } finally {
      if (data != IntPtr.Zero) Marshal.FreeHGlobal(data);
      if (token != IntPtr.Zero) CloseHandle(token);
      CloseHandle(p);
    }
  }
}
'@
$mySid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
$serviceIds = [Collections.Generic.HashSet[uint32]]::new()
foreach ($s in @(Get-CimInstance Win32_Service -ErrorAction Stop)) {
  if ($s.ProcessId -ne 0) { [void]$serviceIds.Add([uint32]$s.ProcessId) }
}
$gpuPids = [Collections.Generic.HashSet[uint32]]::new()
try {
  $smiLines = & nvidia-smi.exe 2>$null
  foreach ($line in $smiLines) {
    if ($line -match '^\|\s+\d+\s+\S+\s+\S+\s+(\d+)\s+') {
      [void]$gpuPids.Add([uint32]$Matches[1])
    }
  }
} catch {}
$now = [DateTime]::UtcNow
$cims = @(Get-CimInstance Win32_Process -ErrorAction Stop)
$rows = @(
  foreach ($p in $cims) {
    $start = $null; $age = $null; $window = $null; $ready = $null
    try {
      $proc = [Diagnostics.Process]::GetProcessById([int]$p.ProcessId)
      $started = $proc.StartTime.ToUniversalTime()
      if ($null -eq $p.CreationDate -or [Math]::Abs(($started - $p.CreationDate.ToUniversalTime()).TotalSeconds) -gt 0.01) { throw 'identity changed' }
      $start = $started.Ticks
      $age = [Math]::Max(0, [Math]::Floor(($now - $started).TotalSeconds))
      $window = ($proc.MainWindowHandle -ne [IntPtr]::Zero)
      if ($window) { $ready = $proc.Responding } else { $ready = $false }
    } catch {}
    [pscustomobject]@{ pid=[uint32]$p.ProcessId; parent_pid=[uint32]$p.ParentProcessId;
      name=$p.Name; executable=$p.ExecutablePath; start_ticks=$start; age_seconds=$age;
      same_user=$null; is_service=$serviceIds.Contains([uint32]$p.ProcessId);
      ready=$ready; has_window=$window; gpu_active=$gpuPids.Contains([uint32]$p.ProcessId); session_id=$p.SessionId }
  }
)
# Collect identity ownership for all non-service, non-Windows interactive user
# processes and their descendants (including hidden-workspace, tray, and GPU apps).
$relevant = [Collections.Generic.HashSet[uint32]]::new()
foreach ($r in $rows) {
  $systemPath = !$r.executable -or $r.executable.StartsWith(($env:WINDIR.TrimEnd('\') + '\'), [StringComparison]::OrdinalIgnoreCase)
  $protectedName = $r.name -match '(?i)^(explorer|alwayson|zebar|ghelper|rustdesk|wezterm|t3 code|t3-resource-monitor|agy|cloudflared|codex|pearl wallet|oyster|wsl|vmmemwsl|msrdc|tailscale|openvpn|cyberghost|wghelper|vpnagent|glazewm|kanata|windhawk|airpodsstatus|ashotplugctrl|asmonitorcontrol|nvcontainer|radeonsoftware|cncmd|powertoys|msedgewebview2|openconsole|conhost)'
  if ($r.session_id -eq $session -and !$r.is_service -and !$systemPath -and !$protectedName) {
    [void]$relevant.Add([uint32]$r.pid)
  }
}
do {
  $changed = $false
  foreach ($r in $rows) {
    if ($relevant.Contains([uint32]$r.parent_pid) -and $relevant.Add([uint32]$r.pid)) { $changed = $true }
  }
} while ($changed)
foreach ($r in $rows) {
  if (!$relevant.Contains([uint32]$r.pid) -or $r.session_id -ne $session) { continue }
  try {
    if ($null -ne $r.start_ticks) {
      $owner = [LockedInOwner]::Sid([int]$r.pid, [long]$r.start_ticks)
      if ($owner) { $r.same_user = ($owner -eq $mySid) }
    }
  } catch {}
}
@{processes=$rows} | ConvertTo-Json -Depth 5 -Compress