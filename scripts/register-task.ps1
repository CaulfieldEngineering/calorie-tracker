# Registers the "Calorie Tracker" scheduled task: the home server (server/dist/server.mjs) at logon, hidden, logging to
# logs\service.log. Every five minutes the task is asked to start again; while the server runs that does nothing.
# Once: npm run build:home, then powershell -NoProfile -ExecutionPolicy Bypass -File scripts\register-task.ps1
$repo = Split-Path -Parent $PSScriptRoot
New-Item -ItemType Directory -Force (Join-Path $repo 'logs') | Out-Null
$user = "$env:USERDOMAIN\$env:USERNAME"
$xml = @"
<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.3" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><URI>\Calorie Tracker</URI><Description>The calorie tracker's home server. Repo: $repo</Description></RegistrationInfo>
  <Principals><Principal id="Author"><UserId>$user</UserId><LogonType>InteractiveToken</LogonType></Principal></Principals>
  <Settings>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <RestartOnFailure><Count>3</Count><Interval>PT1M</Interval></RestartOnFailure>
    <UseUnifiedSchedulingEngine>true</UseUnifiedSchedulingEngine>
  </Settings>
  <Triggers><LogonTrigger><UserId>$user</UserId><Delay>PT30S</Delay></LogonTrigger><TimeTrigger><Repetition><Interval>PT5M</Interval></Repetition><StartBoundary>2027-01-01T00:00:00</StartBoundary></TimeTrigger></Triggers>
  <Actions Context="Author">
    <Exec>
      <Command>C:\Windows\System32\conhost.exe</Command>
      <Arguments>--headless cmd.exe /c "C:\Program Files\nodejs\node.exe" server\dist\server.mjs &gt;&gt; logs\service.log 2&gt;&amp;1</Arguments>
      <WorkingDirectory>$repo</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
"@
Register-ScheduledTask -TaskName 'Calorie Tracker' -Xml $xml -Force | Out-Null
Write-Output "Registered the Calorie Tracker task for $user in $repo."
