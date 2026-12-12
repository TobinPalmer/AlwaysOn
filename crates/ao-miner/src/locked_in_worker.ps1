param(
  [Parameter(Mandatory=$true)][string] $Directory,
  [Parameter(Mandatory=$true)][int] $OwnerPid,
  [Parameter(Mandatory=$true)][long] $OwnerStartTicks,
  [switch] $SkipGpu
)

# State-change handles keep selected apps paused; Windows releases those
# handles and undoes the pause even if this worker is terminated.
$ErrorActionPreference = 'Stop'
$request = Join-Path $Directory 'request.json'
$journal = Join-Path $Directory 'journal.json'
$gpuJournal = Join-Path $Directory 'gpu-journal.json'
$active = Join-Path $Directory 'active'
$status = Join-Path $Directory 'status.json'
$entries = New-Object System.Collections.ArrayList
$frozenHandles = New-Object System.Collections.ArrayList
$errors = New-Object System.Collections.ArrayList
$script:restoreFailed = $false
$gpuMaximized = $false
$mutex = New-Object System.Threading.Mutex($false, 'Local\AlwaysOnLockedInWorker')
$mutexHeld = $false
try { $mutexHeld = $mutex.WaitOne(20000) }
catch [System.Threading.AbandonedMutexException] { $mutexHeld = $true }
if (!$mutexHeld) { $mutex.Dispose(); exit 2 }

function Read-GpuPower {
  $text = (& nvidia-smi.exe -i 0 -q -d POWER 2>&1 | Out-String)
  if ($LASTEXITCODE -ne 0) { throw 'NVIDIA power query failed.' }
  $current = [regex]::Match($text, '(?m)^\s*Requested Power Limit\s*:\s*([0-9]+(?:\.[0-9]+)?)\s*W\s*$')
  $maximum = [regex]::Match($text, '(?m)^\s*Max Power Limit\s*:\s*([0-9]+(?:\.[0-9]+)?)\s*W\s*$')
  if (!$current.Success -or !$maximum.Success) { throw 'GPU power limits are unavailable.' }
  $culture = [Globalization.CultureInfo]::InvariantCulture
  return @{ original = [double]::Parse($current.Groups[1].Value, $culture); maximum = [double]::Parse($maximum.Groups[1].Value, $culture) }
}

function Set-GpuPower([double] $Watts) {
  $value = $Watts.ToString('0.##', [Globalization.CultureInfo]::InvariantCulture)
  $output = (& nvidia-smi.exe -i 0 -pl $value 2>&1 | Out-String)
  if ($LASTEXITCODE -ne 0 -or $output -match '(?i)not supported|insufficient permissions|failed|error') { throw 'NVIDIA did not accept the power limit.' }
}

function Set-AtkGpuBoost([int] $TempTargetC) {
  Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Threading;
public static class LockedInAtkGpu {
  [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Auto)]
  static extern IntPtr CreateFile(string lpFileName, uint dwDesiredAccess, uint dwShareMode, IntPtr lpSecurityAttributes, uint dwCreationDisposition, uint dwFlagsAndAttributes, IntPtr hTemplateFile);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool CloseHandle(IntPtr hObject);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool DeviceIoControl(IntPtr hDevice, uint dwIoControlCode, byte[] lpInBuffer, uint nInBufferSize, byte[] lpOutBuffer, uint nOutBufferSize, out uint lpBytesReturned, IntPtr lpOverlapped);
  static int Dsts(IntPtr h, uint id) {
    byte[] inBuf = new byte[16];
    BitConverter.GetBytes(0x53545344u).CopyTo(inBuf, 0);
    BitConverter.GetBytes(8u).CopyTo(inBuf, 4);
    BitConverter.GetBytes(id).CopyTo(inBuf, 8);
    byte[] outBuf = new byte[16]; uint ret;
    DeviceIoControl(h, 0x0022240C, inBuf, 16, outBuf, 16, out ret, IntPtr.Zero);
    return BitConverter.ToInt32(outBuf, 0);
  }
  static int Devs(IntPtr h, uint id, int val) {
    byte[] inBuf = new byte[16];
    BitConverter.GetBytes(0x53564544u).CopyTo(inBuf, 0);
    BitConverter.GetBytes(8u).CopyTo(inBuf, 4);
    BitConverter.GetBytes(id).CopyTo(inBuf, 8);
    BitConverter.GetBytes(val).CopyTo(inBuf, 12);
    byte[] outBuf = new byte[16]; uint ret;
    DeviceIoControl(h, 0x0022240C, inBuf, 16, outBuf, 16, out ret, IntPtr.Zero);
    return BitConverter.ToInt32(outBuf, 0);
  }
  static void DevsBytes(IntPtr h, uint id, byte[] data) {
    byte[] inBuf = new byte[12 + data.Length];
    BitConverter.GetBytes(0x53564544u).CopyTo(inBuf, 0);
    BitConverter.GetBytes((uint)(4 + data.Length)).CopyTo(inBuf, 4);
    BitConverter.GetBytes(id).CopyTo(inBuf, 8);
    Array.Copy(data, 0, inBuf, 12, data.Length);
    byte[] outBuf = new byte[16]; uint ret;
    DeviceIoControl(h, 0x0022240C, inBuf, (uint)inBuf.Length, outBuf, 16, out ret, IntPtr.Zero);
  }
  public static bool Apply(int tempC) {
    IntPtr h = CreateFile(@"\\.\ATKACPI", 0xC0000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
    if (h == new IntPtr(-1)) return false;
    try {
      int mode = Dsts(h, 0x00120075);
      if ((mode & 0xFFFF) != 1) {
        Devs(h, 0x00120075, 1);
        Thread.Sleep(150);
        byte[] maxCurve = new byte[] { 30, 40, 50, 55, 60, 65, 70, 80, 100, 100, 100, 100, 100, 100, 100, 100 };
        DevsBytes(h, 0x00110024, maxCurve);
        DevsBytes(h, 0x00110025, maxCurve);
        Thread.Sleep(250);
      }
      return Devs(h, 0x00120098, 25) == 1 && Devs(h, 0x001200C0, 25) == 1 && Devs(h, 0x001200C2, tempC) == 1;
    } finally { CloseHandle(h); }
  }
}
'@ -ErrorAction SilentlyContinue
  return [LockedInAtkGpu]::Apply($TempTargetC)
}

function Read-CpuBoostMode {
  $text = (& powercfg.exe /qh SCHEME_CURRENT SUB_PROCESSOR PERFBOOSTMODE 2>&1 | Out-String)
  if ($LASTEXITCODE -ne 0) { return $null }
  $ac = [regex]::Match($text, 'Current AC Power Setting Index:\s*0x([0-9a-fA-F]+)')
  $dc = [regex]::Match($text, 'Current DC Power Setting Index:\s*0x([0-9a-fA-F]+)')
  if (!$ac.Success) { return $null }
  return @{
    ac = [Convert]::ToInt32($ac.Groups[1].Value, 16)
    dc = if ($dc.Success) { [Convert]::ToInt32($dc.Groups[1].Value, 16) } else { $null }
  }
}

function Set-CpuBoostMode([Nullable[int]] $Ac, [Nullable[int]] $Dc) {
  if ($null -ne $Ac) { & powercfg.exe /setacvalueindex SCHEME_CURRENT SUB_PROCESSOR PERFBOOSTMODE $Ac | Out-Null }
  if ($null -ne $Dc) { & powercfg.exe /setdcvalueindex SCHEME_CURRENT SUB_PROCESSOR PERFBOOSTMODE $Dc | Out-Null }
  & powercfg.exe /setactive SCHEME_CURRENT | Out-Null
}

function Restore-Gpu {
  if (!(Test-Path -LiteralPath $gpuJournal)) { return }
  try {
    $saved = Get-Content -LiteralPath $gpuJournal -Raw | ConvertFrom-Json
    if ($null -ne $saved.cpu_boost_ac) {
      Set-CpuBoostMode ([int]$saved.cpu_boost_ac) $(if ($null -ne $saved.cpu_boost_dc) { [int]$saved.cpu_boost_dc } else { $null })
    }
    if ($saved.atkacpi) {
      Remove-Item -LiteralPath $gpuJournal -Force
      return
    }
    $current = $null
    try { $current = Read-GpuPower } catch {}
    # Respect a later limit set by another tool; restore only our own target.
    if (!$current -or [Math]::Abs($current.original - [double]$saved.maximum) -lt 1.0) {
      Set-GpuPower ([double]$saved.original)
      $restored = Read-GpuPower
      if ([Math]::Abs($restored.original - [double]$saved.original) -ge 1.0) { throw 'GPU limit did not return to its previous value.' }
    }
    Remove-Item -LiteralPath $gpuJournal -Force
  } catch {
    $script:restoreFailed = $true
    [void]$errors.Add("GPU power restoration failed: $($_.Exception.Message)")
  }
}

function Write-JsonFile([string] $Path, $Value) {
  $tmp = "$Path.tmp"
  ConvertTo-Json -InputObject $Value -Depth 6 -Compress | Set-Content -LiteralPath $tmp -Encoding UTF8
  Move-Item -LiteralPath $tmp -Destination $Path -Force
}

function Restore-Entries($Items) {
  foreach ($item in $Items) {
    try {
      $p = Get-Process -Id ([int]$item.pid) -ErrorAction Stop
      $null = $p.Handle # Keep a handle to this process instance, not just its reusable PID.
      if ($p.StartTime.ToUniversalTime().Ticks -ne [long]$item.start_ticks) { continue }
      # Do not overwrite a later, intentional priority change by another tool.
      if ($p.PriorityClass -eq [System.Diagnostics.ProcessPriorityClass]::Idle) {
        $p.PriorityClass = [System.Diagnostics.ProcessPriorityClass]([int]$item.priority)
      }
    } catch {
      # Exited processes have nothing left to restore.
      if (Get-Process -Id ([int]$item.pid) -ErrorAction SilentlyContinue) {
        $script:restoreFailed = $true
        [void]$errors.Add("Could not restore process $($item.pid): $($_.Exception.Message)")
      }
    }
  }
}

function Test-GroupStable($Members) {
  # Recheck the complete live descendant set before and after the pause. An
  # application that started a helper after the inventory is left untouched.
  $known = @{}
  foreach ($member in $Members) {
    $key = [uint32]$member.pid
    if ($known.ContainsKey($key)) { return $false }
    $known[$key] = [long]$member.start_ticks
  }
  $live = @(Get-CimInstance Win32_Process -ErrorAction Stop)
  $found = [Collections.Generic.HashSet[uint32]]::new()
  foreach ($p in $live) {
    $id = [uint32]$p.ProcessId
    if ($known.ContainsKey($id)) {
      if (!$p.CreationDate -or [Math]::Abs($p.CreationDate.ToUniversalTime().Ticks - $known[$id]) -gt 100000) { return $false }
      [void]$found.Add($id)
    }
    $parent = [uint32]$p.ParentProcessId
    if ($known.ContainsKey($parent) -and !$known.ContainsKey($id)) {
      # An older process with a reused parent PID is not this group's child.
      if (!$p.CreationDate -or $p.CreationDate.ToUniversalTime().Ticks -ge $known[$parent] - 100000) { return $false }
    }
  }
  return $found.Count -eq $known.Count
}

try {
  # Recover any prior interrupted GPU adjustment before making a new one.
  Restore-Gpu
  if ($script:restoreFailed) { throw 'Previous GPU power restoration was incomplete.' }
  # Recover an interrupted previous worker before considering any new targets.
  if (Test-Path -LiteralPath $journal) {
    $prior = @(Get-Content -LiteralPath $journal -Raw | ConvertFrom-Json)
    Restore-Entries $prior
    if ($script:restoreFailed) { throw 'Previous priority restoration was incomplete.' }
    Remove-Item -LiteralPath $journal -Force
  }
  # PowerShell 5's ConvertFrom-Json emits an array as one pipeline object.
  # Assign first, then enumerate it so multiple targets are never nested.
  $decodedTargets = Get-Content -LiteralPath $request -Raw | ConvertFrom-Json
  $targets = @($decodedTargets)
  if (@($targets | Where-Object { $_ -and $_.pid }).Count -gt 0) {
    Add-Type -Path (Join-Path $PSScriptRoot 'locked_in_state_change.cs')
  }
  # A group is all-or-nothing: if any member cannot be paused, thaw every
  # member of that app group rather than leaving a half-paused application.
  $groups = @($targets | Where-Object { $_ -and $_.pid } | Group-Object {
    if ($null -ne $_.group_id) { "group:$($_.group_id)" } else { "pid:$($_.pid)" }
  })
  foreach ($group in $groups) {
    if (!(Test-Path -LiteralPath $active)) { break }
    $groupHandles = New-Object System.Collections.ArrayList
    $failure = $null
    if ($null -ne $group.Group[0].group_id) {
      try { if (!(Test-GroupStable $group.Group)) { $failure = 'An app process tree changed during startup.' } }
      catch { $failure = "Could not verify an app process tree: $($_.Exception.Message)" }
    }
    foreach ($target in $group.Group) {
      if ($failure) { break }
      if (!(Test-Path -LiteralPath $active)) { $failure = 'Mode stopped during app preparation.'; break }
      $owner = Get-Process -Id $OwnerPid -ErrorAction SilentlyContinue
      if (!$owner -or $owner.StartTime.ToUniversalTime().Ticks -ne $OwnerStartTicks) { $failure = 'Agent exited during app preparation.'; break }
      try {
        $handle = [LockedInStateChange]::Freeze([int]$target.pid, [long]$target.start_ticks)
        [void]$groupHandles.Add($handle)
      } catch { $failure = "Could not pause process $($target.pid): $($_.Exception.Message)"; break }
    }
    if (!$failure -and $null -ne $group.Group[0].group_id) {
      try { if (!(Test-GroupStable $group.Group)) { $failure = 'An app process tree changed while it was being paused.' } }
      catch { $failure = "Could not recheck an app process tree: $($_.Exception.Message)" }
    }
    if ($failure) {
      foreach ($handle in $groupHandles) { [LockedInStateChange]::Release($handle) }
      [void]$errors.Add($failure)
    } else {
      foreach ($handle in $groupHandles) { [void]$frozenHandles.Add($handle) }
    }
  }
  if (!$SkipGpu -and (Test-Path -LiteralPath $active)) {
    try {
      $boostSaved = Read-CpuBoostMode
      $power = Read-GpuPower
      if ($power.maximum -gt $power.original + 1.0) {
        try {
          if ($boostSaved) { $power.cpu_boost_ac = $boostSaved.ac; $power.cpu_boost_dc = $boostSaved.dc }
          Write-JsonFile $gpuJournal $power
          if ($boostSaved -and $boostSaved.ac -ne 0) { Set-CpuBoostMode 0 $null }
          Set-GpuPower $power.maximum
          $actual = Read-GpuPower
          if ([Math]::Abs($actual.original - $power.maximum) -ge 1.0) { throw 'GPU driver did not apply the maximum power limit.' }
          $gpuMaximized = $true
        } catch {
          if (Test-Path -LiteralPath $gpuJournal) { Remove-Item -LiteralPath $gpuJournal -Force -ErrorAction SilentlyContinue }
          if (Set-AtkGpuBoost 87) {
            $j = @{ atkacpi = $true }
            if ($boostSaved) { $j.cpu_boost_ac = $boostSaved.ac; $j.cpu_boost_dc = $boostSaved.dc }
            Write-JsonFile $gpuJournal $j
            if ($boostSaved -and $boostSaved.ac -ne 0) { Set-CpuBoostMode 0 $null }
            $gpuMaximized = $true
          } else {
            throw
          }
        }
      } else {
        if ($boostSaved -and $boostSaved.ac -ne 0) {
          Write-JsonFile $gpuJournal @{ atkacpi = $true; cpu_boost_ac = $boostSaved.ac; cpu_boost_dc = $boostSaved.dc }
          Set-CpuBoostMode 0 $null
        }
        $gpuMaximized = $true
      }
    } catch {
      [void]$errors.Add("GPU maximum power unavailable: $($_.Exception.Message)")
      Restore-Gpu
    }
  }
  Write-JsonFile $status @{ active = $true; affected = $frozenHandles.Count; gpu_maximized = $gpuMaximized; errors = @($errors.ToArray()) }
  while (Test-Path -LiteralPath $active) {
    $owner = Get-Process -Id $OwnerPid -ErrorAction SilentlyContinue
    if (!$owner -or $owner.StartTime.ToUniversalTime().Ticks -ne $OwnerStartTicks) { break }
    Start-Sleep -Seconds 2
  }
} catch {
  [void]$errors.Add($_.Exception.Message)
} finally {
  foreach ($handle in $frozenHandles) {
    try { [LockedInStateChange]::Release($handle) }
    catch { [void]$errors.Add("Could not release a process pause: $($_.Exception.Message)") }
  }
  Restore-Gpu
  Restore-Entries @($entries.ToArray())
  if (!$script:restoreFailed -and (Test-Path -LiteralPath $journal)) { Remove-Item -LiteralPath $journal -Force }
  if (Test-Path -LiteralPath $active) { Remove-Item -LiteralPath $active -Force -ErrorAction SilentlyContinue }
  Write-JsonFile $status @{ active = $false; affected = 0; gpu_maximized = $false; errors = @($errors.ToArray()) }
  if ($mutexHeld) { $mutex.ReleaseMutex(); $mutex.Dispose() }
}
