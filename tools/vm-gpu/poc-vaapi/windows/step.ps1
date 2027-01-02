# step.ps1 -W FOLDER -Name NAME -Limit SECONDS -Run "ARGS OF run.py": one guarded run in the session of whoever is at
# the console, and all it left. FOLDER has guard.exe, run.py, check.py and kit\. The guard holds the lock and ends everything.
param([string]$W, [string]$Name, [int]$Limit, [string]$Run, [int]$Baseline = 20, [int]$Busy = 50,
      [string]$Python = 'C:\Users\tarik02\AppData\Local\Programs\Python\Python314\python.exe')
$log = "$W\logs\$Name.log"; $task = "aperture-vaapi-$Name"
if (Test-Path 'D:\my\aperture\.measure-lock') { 'the lock is taken, nothing started'; exit 3 }
if (Test-Path $log) { 'this step has run already'; exit 4 }
New-Item -ItemType Directory -Force "$W\logs" | Out-Null
$from = Get-Date
$arguments = "--log $log --limit $Limit --slow 2000 --silent 10000 --hidden --baseline $Baseline --busy $Busy --normal -- $Python -B $W\run.py $W\kit $W\logs\$Name.jsonl $Run"
$action = New-ScheduledTaskAction -Execute "$W\guard.exe" -Argument $arguments -WorkingDirectory $W
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Seconds ($Limit + $Baseline + 60)) -MultipleInstances IgnoreNew -Priority 4
Register-ScheduledTask -TaskName $task -Action $action -Settings $settings -Principal (New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive) | Out-Null
Start-ScheduledTask $task
$since = Get-Date; while (-not (Test-Path $log) -and ((Get-Date) - $since).TotalSeconds -lt 10) { Start-Sleep -Milliseconds 100 }
# What was started goes on without its task.
Unregister-ScheduledTask -TaskName $task -Confirm:$false
if (-not (Test-Path $log)) { 'THE GUARD DID NOT START'; exit 5 }
$until = (Get-Date).AddSeconds($Limit + $Baseline + 45)
while ((Get-Date) -lt $until -and -not (Select-String -Quiet -Path $log -Pattern ' verdict |lock is taken|not started|NOT REMOVED')) { Start-Sleep -Milliseconds 500 }
Get-Content $log | Where-Object { $_ -notmatch 'load +\d+ %' }
'--- busiest'; Get-Content $log | Where-Object { $_ -match 'load +\d+ %' } | Select-Object -First 3
foreach ($part in "$log.out", "$log.err") { "--- $part"; Get-Content $part -Tail 60 -ErrorAction SilentlyContinue }
Get-ChildItem "$W\logs\$Name.*.txt" | ForEach-Object { "--- $($_.Name)"; Get-Content $_.FullName -Tail 25 }
'--- left'; "task $([bool](Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue)) lock $(Test-Path D:\my\aperture\.measure-lock)"
Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like "$W\*" } | ForEach-Object { "process $($_.ProcessId) $($_.ExecutablePath)" }
foreach ($book in 'Application', 'System') {
    Get-WinEvent -FilterHashtable @{LogName = $book; StartTime = $from; Level = 1, 2} -ErrorAction SilentlyContinue |
        ForEach-Object { "$book event $($_.TimeCreated) $($_.ProviderName): $($_.Message.Split("`n")[0])" }
}
