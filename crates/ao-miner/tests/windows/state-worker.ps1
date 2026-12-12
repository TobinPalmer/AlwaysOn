param([switch] $KillWorker, [switch] $WrongIdentity, [switch] $GroupFailure, [switch] $Grouped, [switch] $HasChild, [switch] $IncludeChild)
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:TEMP ('alwayson-state-worker-test-' + [guid]::NewGuid().ToString('N'))
$workerPath = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\src\locked_in_worker.ps1'))
New-Item -ItemType Directory -Path $dir | Out-Null
$exe = Join-Path $dir 'target.exe'
Add-Type -OutputAssembly $exe -OutputType WindowsApplication -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Threading;
public static class Target {
  public static void Main(string[] args) {
    if (args.Length > 0 && args[0] == "spawn") {
      Process.Start(Process.GetCurrentProcess().MainModule.FileName, "child " + Process.GetCurrentProcess().Id);
    } else if (args.Length > 1 && args[0] == "child") {
      try { var p = Process.GetProcessById(Int32.Parse(args[1])); while (!p.HasExited) Thread.Sleep(100); } catch {}
      return;
    }
    while (true) { }
  }
}
'@
$start = New-Object System.Diagnostics.ProcessStartInfo
$start.FileName = $exe
if ($HasChild -or $IncludeChild) { $start.Arguments = 'spawn' }
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$target = [Diagnostics.Process]::Start($start)
$worker = $null
function Cpu([int] $Id) { (Get-Process -Id $Id).CPU }
try {
  Start-Sleep -Seconds 2
  $target.Refresh()
  $ticks = $target.StartTime.ToUniversalTime().Ticks
  if ($WrongIdentity) { $ticks++ }
  if ($GroupFailure) {
    $members = @(@{pid=$target.Id;start_ticks=$ticks;group_id='app'}, @{pid=$target.Id;start_ticks=($ticks+1);group_id='app'})
  } elseif ($IncludeChild) {
    $child = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($target.Id)")
    if ($child.Count -ne 1) { throw 'Disposable child process was not found.' }
    $childProcess = Get-Process -Id $child[0].ProcessId
    $members = @(@{pid=$target.Id;start_ticks=$ticks;group_id='app'}, @{pid=$childProcess.Id;start_ticks=$childProcess.StartTime.ToUniversalTime().Ticks;group_id='app'})
  } elseif ($Grouped -or $HasChild) { $members = @(@{pid=$target.Id;start_ticks=$ticks;group_id='app'}) }
  else { $members = @(@{pid=$target.Id;start_ticks=$ticks}) }
  ConvertTo-Json -InputObject $members -Compress | Set-Content (Join-Path $dir 'request.json') -Encoding UTF8
  New-Item -ItemType File -Path (Join-Path $dir 'active') | Out-Null
  $owner = Get-Process -Id $PID
  $args = @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',"`"$workerPath`"",'-Directory',"`"$dir`"",'-OwnerPid',"$PID",'-OwnerStartTicks',"$($owner.StartTime.ToUniversalTime().Ticks)",'-SkipGpu')
  $worker = Start-Process powershell.exe -WindowStyle Hidden -PassThru -ArgumentList $args
  $deadline = [DateTime]::UtcNow.AddSeconds(40)
  do { Start-Sleep -Milliseconds 100 } until ((Test-Path (Join-Path $dir 'status.json')) -or [DateTime]::UtcNow -gt $deadline)
  if (!(Test-Path (Join-Path $dir 'status.json'))) { throw 'No worker status.' }
  $status = Get-Content (Join-Path $dir 'status.json') -Raw | ConvertFrom-Json
  if (!$status.active) { throw "Worker failed: $($status.errors -join '; ')" }
  if (($WrongIdentity -or $GroupFailure -or $HasChild) -and ($status.affected -ne 0 -or !$status.errors.Count)) { throw 'Invalid target group was not rejected.' }
  $expected = if ($IncludeChild) { 2 } else { 1 }
  if (!$WrongIdentity -and !$GroupFailure -and !$HasChild -and $status.affected -ne $expected) { throw "Target not paused: $($status.errors -join '; ')" }
  $before = Cpu $target.Id
  Start-Sleep -Seconds 2
  $during = Cpu $target.Id
  if (!$WrongIdentity -and !$GroupFailure -and !$HasChild -and ($during - $before) -gt 0.1) { throw 'Target used CPU during the pause.' }
  if (($WrongIdentity -or $GroupFailure -or $HasChild) -and ($during - $before) -lt 0.1) { throw 'Rejected target remained paused.' }
  if ($KillWorker) { Stop-Process -Id $worker.Id -Force; $worker.WaitForExit() }
  else { Remove-Item (Join-Path $dir 'active'); if (!$worker.WaitForExit(10000)) { throw 'Worker did not release.' } }
  Start-Sleep -Seconds 2
  $after = Cpu $target.Id
  if (!$WrongIdentity -and !$GroupFailure -and !$HasChild -and ($after - $during) -lt 0.1) { throw 'Target failed to resume.' }
  "PASS killed=$KillWorker wrong_identity=$WrongIdentity group_failure=$GroupFailure unlisted_child=$HasChild cpu_during=$([math]::Round($during-$before,2)) cpu_after=$([math]::Round($after-$during,2))"
} finally {
  if ($worker -and !$worker.HasExited) { Stop-Process -Id $worker.Id -Force }
  if (!$target.HasExited) { Stop-Process -Id $target.Id -Force }
}
