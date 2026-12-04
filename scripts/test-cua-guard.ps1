# Local Windows x64 regression harness for the Cua operator guard.
# Uses a disposable sleeping PowerShell process, not the real Cua runtime.
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class CuaGuardTest {
    [DllImport("user32.dll", SetLastError=true)]
    public static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr wp, IntPtr lp);
    [DllImport("user32.dll", CharSet=CharSet.Unicode, EntryPoint="FindWindowExW")]
    static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, IntPtr cls, IntPtr name);
    [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint msg, IntPtr wp, StringBuilder lp, uint flags, uint timeout, out IntPtr result);
    public static IntPtr FindControl(IntPtr parent, string name) {
        IntPtr h=IntPtr.Zero;
        while ((h=FindWindowEx(parent,h,IntPtr.Zero,IntPtr.Zero))!=IntPtr.Zero) {
            var value=new StringBuilder(256); IntPtr result;
            if (SendMessageTimeout(h,0x000D,new IntPtr(value.Capacity),value,2,1000,out result)!=IntPtr.Zero && value.ToString()==name) return h;
        }
        return IntPtr.Zero;
    }
    [DllImport("user32.dll")]
    public static extern int GetDlgCtrlID(IntPtr hwnd);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    public static extern bool MoveFileEx(string source, string destination, uint flags);
}
'@
$root = Join-Path ([IO.Path]::GetTempPath()) ('devbridge-guard-test-' + [guid]::NewGuid())
New-Item $root -ItemType Directory | Out-Null
$exe = Join-Path $root 'cua-guard.exe'
$target = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$guard = $null
$drivers = @()
$script:dir = $null
function Read-State {
    $p = Join-Path $script:dir 'ready.json'
    if (Test-Path $p) {
        try {
            $f = [IO.FileStream]::new($p,[IO.FileMode]::Open,[IO.FileAccess]::Read,([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete))
            try { $r = [IO.StreamReader]::new($f); try { $r.ReadToEnd() | ConvertFrom-Json } finally { $r.Dispose() } } finally { $f.Dispose() }
        } catch {}
    }
}
function Wait-State([scriptblock]$predicate, [string]$description, [int]$timeout=12) {
    $deadline = (Get-Date).AddSeconds($timeout)
    do {
        $v = Read-State
        if ($v -and (& $predicate $v)) { return $v }
        Start-Sleep -Milliseconds 100
    } while ((Get-Date) -lt $deadline)
    throw "$description timed out: $($v | ConvertTo-Json -Compress)"
}
function Start-Guard {
    $script:dir = Join-Path $root ([guid]::NewGuid().ToString())
    New-Item $script:dir -ItemType Directory | Out-Null
    $script:authorizationId = [guid]::NewGuid().ToString('D')
    [IO.File]::WriteAllText((Join-Path $root 'authorization-armed'),$script:authorizationId)
    $previous = $env:DEVBRIDGE_CUA_AUTHORIZATION_ID
    $previousAgent = $env:DEVBRIDGE_CARD_AGENT
    try {
        $env:DEVBRIDGE_CARD_AGENT = 'Test Agent'
        $env:DEVBRIDGE_CUA_AUTHORIZATION_ID = $script:authorizationId
        Start-Process $exe -ArgumentList ('"'+$script:dir+'"'),$PID,('"'+$target+'"'),7 -PassThru
    } finally { $env:DEVBRIDGE_CUA_AUTHORIZATION_ID = $previous; $env:DEVBRIDGE_CARD_AGENT = $previousAgent }
}
function Start-Fixture {
    $p = Start-Process $target -ArgumentList '-NoProfile','-WindowStyle','Hidden','-Command','Start-Sleep -Seconds 180' -PassThru
    $deadline = (Get-Date).AddSeconds(10)
    do {
        try { $p.Refresh(); if ($p.MainModule.FileName -eq $target) { return $p } } catch {}
        Start-Sleep -Milliseconds 100
    } while ((Get-Date) -lt $deadline)
    if (!$p.HasExited) { Stop-Process -Id $p.Id -Force }
    throw 'Fixture process did not initialize'
}
function Send-Request($seq,$epoch,$active,$driver) {
    $q = @{seq=$seq;epoch=$epoch;driverPid=$driver.Id;startedAt=([DateTimeOffset]$driver.StartTime).ToUnixTimeMilliseconds();active=$active;operation='fixture';delivery='background';recent=@('Done fixture')}
    $p = Join-Path $script:dir 'request.json'
    $tmp = $p + '.tmp'
    [IO.File]::WriteAllText($tmp,($q | ConvertTo-Json -Compress))
    if (![CuaGuardTest]::MoveFileEx($tmp,$p,9)) { throw 'Cannot publish fixture request' }
}
function Assert-Title($state,[string]$title) {
    if ([CuaGuardTest]::FindControl([IntPtr]$state.hwnd,$title) -eq [IntPtr]::Zero) { throw "Missing overlay title: $title" }
    Write-Output "PASS overlay title: $title"
}
function Invoke-Control($state,[string]$name) {
    # Simulate the native BN_CLICKED notification without stealing real input.
    $parent = [IntPtr]$state.hwnd
    $button = [CuaGuardTest]::FindControl($parent,$name)
    if ($button -eq [IntPtr]::Zero) { throw "Missing $name control" }
    $id = [CuaGuardTest]::GetDlgCtrlID($button) -band 0xffff
    if (![CuaGuardTest]::PostMessage($parent,0x111,[IntPtr]$id,$button)) { throw "Cannot notify $name control" }
}
try {
    $csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    $source = Join-Path $PSScriptRoot '..\src\core\automation\cua-guard.cs'
    & $csc /nologo /target:winexe /platform:x64 /optimize+ "/out:$exe" /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.Web.Extensions.dll $source
    if ($LASTEXITCODE -ne 0) { throw 'Compilation failed' }
    $guard = Start-Guard
    $v = Wait-State {param($a) $a.visible -and $a.hotkey -and $a.affinity} 'Protected startup'
    Write-Output 'PASS protected startup'
    Assert-Title $v 'Test Agent - Ready'
    $d = Start-Fixture; $drivers += $d
    Send-Request 1 0 $true $d
    $v = Wait-State {param($a) $a.seq -eq 1 -and $a.driverPid -gt 0 -and $a.visible} 'Driver ownership'
    Write-Output 'PASS active acknowledgement'
    Assert-Title $v 'Test Agent - Background'
    Send-Request 2 0 $false $d
    $v = Wait-State {param($a) $a.seq -eq 2 -and !$a.visible} 'Idle hide' 20
    $guard.Refresh()
    Write-Output ('PASS idle hide; workingMiB='+[math]::Round($guard.WorkingSet64/1MB,2)+' privateMiB='+[math]::Round($guard.PrivateMemorySize64/1MB,2))
    Send-Request 3 0 $true $d
    $v = Wait-State {param($a) $a.seq -eq 3 -and $a.visible} 'Reshow'
    Write-Output 'PASS reshow'
    Invoke-Control $v 'Pause'
    $v = Wait-State {param($a) $a.mode -eq 'paused' -and $a.driverPid -eq 0} 'Pause'
    if (!$d.WaitForExit(5000)) { throw 'Driver survived pause' }
    Write-Output 'PASS pause terminates driver'
    Assert-Title $v 'Test Agent - Paused'
    Invoke-Control $v 'Resume'
    $v = Wait-State {param($a) $a.mode -eq 'running' -and $a.epoch -eq 2} 'Resume'
    $d = Start-Fixture; $drivers += $d
    Send-Request 4 2 $true $d
    $v = Wait-State {param($a) $a.seq -eq 4 -and $a.driverPid -gt 0 -and $a.visible} 'Fresh attachment'
    if (![CuaGuardTest]::PostMessage([IntPtr]$v.hwnd,0x312,[IntPtr]9821,[IntPtr]0)) { throw 'Cannot post test hotkey message' }
    $v = Wait-State {param($a) $a.mode -eq 'stopped' -and $a.driverPid -eq 0} 'Emergency stop'
    if (!$d.WaitForExit(5000)) { throw 'Driver survived emergency stop' }
    Write-Output 'PASS simulated hotkey stop terminates driver'
    Assert-Title $v 'Test Agent - Stopped'
    $stale = Start-Fixture; $drivers += $stale
    Send-Request 5 2 $true $stale
    Start-Sleep -Milliseconds 300
    $v = Read-State
    if ($v.mode -ne 'stopped' -or $v.driverPid -ne 0) { throw 'Stop latch lost' }
    Write-Output 'PASS stop latch'
    [IO.File]::WriteAllText((Join-Path $script:dir 'shutdown-request'),'1')
    if (!$guard.WaitForExit(5000) -or (Test-Path (Join-Path $script:dir 'shutdown-clean'))) { throw 'Stopped guard incorrectly acknowledged clean shutdown' }
    if (Test-Path (Join-Path $root 'authorization-clean')) { throw 'Stopped guard wrote durable receipt' }
    Write-Output 'PASS stopped guard cannot acknowledge clean reload'
    $guard = Start-Guard
    $v = Wait-State {param($a) $a.visible -and $a.hotkey -and $a.affinity} 'Second startup'
    $d = Start-Fixture; $drivers += $d
    Send-Request 1 0 $true $d
    $v = Wait-State {param($a) $a.seq -eq 1 -and $a.driverPid -gt 0} 'Second attachment'
    Stop-Process -Id $guard.Id -Force
    if (!$d.WaitForExit(5000)) { throw 'Driver survived guard termination' }
    if (Test-Path (Join-Path $root 'authorization-clean')) { throw 'Killed guard wrote durable receipt' }
    Write-Output 'PASS kill-on-close job ownership'
    $null = $guard.WaitForExit(5000)
    $guard = Start-Guard
    $v = Wait-State {param($a) $a.visible -and $a.hotkey -and $a.affinity} 'Clean startup'
    $d = Start-Fixture; $drivers += $d
    Send-Request 1 0 $false $d
    $v = Wait-State {param($a) $a.seq -eq 1 -and $a.driverPid -gt 0} 'Clean attachment'
    [IO.File]::WriteAllText((Join-Path $script:dir 'shutdown-request'),'1')
    if (!$guard.WaitForExit(5000) -or $guard.ExitCode -ne 0 -or !$d.WaitForExit(5000) -or (Get-Content (Join-Path $script:dir 'shutdown-clean') -Raw) -ne '1') { throw 'Clean shutdown acknowledgement failed' }
    if ((Get-Content (Join-Path $root 'authorization-clean') -Raw) -cne $script:authorizationId) { throw 'Durable session-bound receipt missing' }
    if ((Get-Content (Join-Path $root 'authorization-armed') -Raw) -cne $script:authorizationId) { throw 'Expected armed marker to remain for startup reconciliation' }
    Write-Output 'PASS clean reload acknowledgement and driver termination; durable receipt survives host cleanup loss'
} finally {
    if ($guard -and !$guard.HasExited) { Stop-Process -Id $guard.Id -Force }
    foreach ($d in $drivers) { if (!$d.HasExited) { Stop-Process -Id $d.Id -Force } }
    Remove-Item $root -Recurse -Force -ErrorAction SilentlyContinue
}
