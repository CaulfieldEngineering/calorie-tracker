# Puts a new build into service: stops the home server (ending the task alone leaves it running) and starts its task again.
$port = 4496
$old = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Where-Object LocalAddress -eq '127.0.0.1' | Select-Object -First 1
if ($old) {
  $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($old.OwningProcess)"
  if ($p.CommandLine -notlike '*server\dist\server.mjs*') { throw "Port $port belongs to something else." }
  Stop-Process -Id $p.ProcessId -Force
}
Start-Sleep 2
Start-ScheduledTask 'Calorie Tracker'
Start-Sleep 3
(Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:$port/api/health").Content
