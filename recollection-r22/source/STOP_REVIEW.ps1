# Stops the authoring server and the RC2 server started from this folder. Other node processes are not touched.
# -StopOllama also stops the local Ollama server (only if you want it off; it may be used by other tools).
#   powershell -NoProfile -ExecutionPolicy Bypass -File STOP_REVIEW.ps1 [-StopOllama]
param([switch]$StopOllama)
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$marks = @((Join-Path $here "repo\authoring\server.ts"), (Join-Path $here "tools\review-server.mjs"))
$procs = Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $cl = $_.CommandLine; $cl -and ($marks | Where-Object { $cl.Contains($_) }) }
foreach ($p in $procs) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue; Write-Host ("stopped pid {0}" -f $p.ProcessId) }
if ($StopOllama) { Get-Process ollama -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.Id -Force; Write-Host ("stopped ollama pid {0}" -f $_.Id) } }
Start-Sleep -Milliseconds 500
$left = Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $cl = $_.CommandLine; $cl -and ($marks | Where-Object { $cl.Contains($_) }) }
if ($left) { Write-Host "Some servers are still running." -ForegroundColor Red; exit 1 }
Write-Host "R2.2 authoring servers stopped."
exit 0
