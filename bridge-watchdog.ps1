# dsh-zcode-free bridge watchdog.
# Checks http://127.0.0.1:11451/health; when the bridge is down, runs the same
# autostart chain the logon entry uses (wscript -> vbs -> cmd -> node), which is
# itself single-instance and log-rotating. Appends its own log next to it.
$ErrorActionPreference = 'SilentlyContinue'
$bridgeDir = 'D:\workplace\dsh-zcode-free'
$log = Join-Path $bridgeDir 'bridge-watchdog.log'

function Write-WdLog([string]$line) {
  $stamp = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
  Add-Content -LiteralPath $log -Value ("[$stamp] $line") -Encoding ASCII
}

$ok = $false
try {
  $resp = Invoke-WebRequest -Uri 'http://127.0.0.1:11451/health' -UseBasicParsing -TimeoutSec 5
  $ok = ($resp.StatusCode -eq 200)
} catch { $ok = $false }

if ($ok) {
  # Healthy: keep the log small by trimming old lines occasionally.
  if ((Test-Path $log) -and ((Get-Item $log).Length -gt 512KB)) {
    $tail = Get-Content $log -Tail 200
    Set-Content -LiteralPath $log -Value $tail -Encoding ASCII
  }
  exit 0
}

Write-WdLog 'health check failed - starting bridge via autostart chain'
Start-Process -FilePath 'wscript.exe' -ArgumentList '"D:\workplace\dsh-zcode-free\bridge-autostart.vbs"' -WindowStyle Hidden
Start-Sleep -Seconds 8
try {
  $resp2 = Invoke-WebRequest -Uri 'http://127.0.0.1:11451/health' -UseBasicParsing -TimeoutSec 5
  Write-WdLog ("restart verified ok (HTTP " + $resp2.StatusCode + ")")
} catch {
  Write-WdLog 'restart NOT verified - bridge still unreachable after 8s'
}
