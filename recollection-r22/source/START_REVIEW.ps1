# Re:Collection R2.2 authoring MVP launcher (private, local only).
# Starts, on 127.0.0.1 only: the local Ollama server if it is not already running (models already on this machine; no
# download), the authoring server (repo\authoring\server.ts) and the preserved RC2 static site. Each URL is confirmed
# with a real HTTP request before it is printed, and written to run\urls.json. Stop with STOP_REVIEW.ps1.
#   powershell -NoProfile -ExecutionPolicy Bypass -File START_REVIEW.ps1 [-NoBrowser] [-Model gemma4:12b] [-SkipWarmup]
param([switch]$NoBrowser, [string]$Model = "gemma4:12b", [switch]$SkipWarmup)
$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$runDir = Join-Path $here "run"
New-Item -ItemType Directory -Force $runDir | Out-Null
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { Write-Host "Node.js 24 or newer is required." -ForegroundColor Red; exit 1 }

function Get-Ok([string]$url) { try { $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 $url; return $r.StatusCode -eq 200 } catch { return $false } }
function Get-Owner([int]$port) {
  $c = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $c) { return $null }
  return Get-CimInstance Win32_Process -Filter "ProcessId=$($c.OwningProcess)"
}
function Find-Port([int]$pref) {
  for ($p = $pref; $p -lt $pref + 40; $p += 10) { if (-not (Get-Owner $p)) { return $p } }
  throw "no free port near $pref"
}

# 1. Local model server (loopback only). Uses the existing installation and models; never pulls a model.
$ollamaUp = Get-Ok "http://127.0.0.1:11434/api/tags"
if (-not $ollamaUp) {
  $ollama = Get-Command ollama -ErrorAction SilentlyContinue
  if ($ollama) {
    Start-Process -FilePath $ollama.Source -ArgumentList "serve" -WindowStyle Hidden -RedirectStandardOutput (Join-Path $runDir "ollama.log") -RedirectStandardError (Join-Path $runDir "ollama.err") | Out-Null
    for ($i = 0; $i -lt 40 -and -not $ollamaUp; $i++) { Start-Sleep -Milliseconds 250; $ollamaUp = Get-Ok "http://127.0.0.1:11434/api/tags" }
  }
}
$hasModel = $false
$digest = ""
if ($ollamaUp) { try { $tags = (Invoke-WebRequest -UseBasicParsing http://127.0.0.1:11434/api/tags).Content | ConvertFrom-Json; $hit = @($tags.models | Where-Object { $_.name -eq $Model }); $hasModel = $hit.Count -gt 0; if ($hasModel) { $digest = $hit[0].digest } } catch { } }
$provider = if ($hasModel) { "ollama" } else { "none" }

# 1b. Visible warm-up: load the model into memory before the first Generate. A cold load from disk can take minutes, and
# Node's built-in fetch (used by the authoring server) waits at most 300 s for response headers by default, so a cold
# first generation can fail. Prompt "OK", one output token, loopback only. The outcome is appended to run\warmup.log
# (time, model, digest, outcome, seconds; no record text). Skip with -SkipWarmup.
if ($hasModel -and -not $SkipWarmup) {
  $wlog = Join-Path $runDir "warmup.log"
  Write-Host ("Loading the local model {0} into memory (the first load can take several minutes)..." -f $Model)
  $job = Start-Job -ScriptBlock {
    param($m)
    $b = @{ model = $m; prompt = "OK"; stream = $false; think = $false; keep_alive = "30m"; options = @{ num_predict = 1 } } | ConvertTo-Json
    $sw = [Diagnostics.Stopwatch]::StartNew()
    try { $r = Invoke-RestMethod -Uri "http://127.0.0.1:11434/api/generate" -Method Post -Body $b -ContentType "application/json" -TimeoutSec 1200; "OK {0} s (load {1} ms)" -f [int]$sw.Elapsed.TotalSeconds, [int]($r.load_duration / 1e6) }
    catch { "FAIL {0} s: {1}" -f [int]$sw.Elapsed.TotalSeconds, $_.Exception.Message }
  } -ArgumentList $Model
  $t = [Diagnostics.Stopwatch]::StartNew()
  while ($job.State -eq "Running") { Start-Sleep -Seconds 5; Write-Host ("  ... {0} s" -f [int]$t.Elapsed.TotalSeconds) }
  $outcome = [string](Receive-Job $job)
  Remove-Job $job
  ("{0}`t{1}`t{2}`t{3}" -f (Get-Date -Format o), $Model, $digest, $outcome) | Add-Content -Encoding utf8 $wlog
  Write-Host ("  model warm-up: {0}" -f $outcome)
}

# 2. Authoring server.
$urls = [ordered]@{}
$authLog = Join-Path $runDir "authoring.log"
$aport = Find-Port 8790
$repo = Join-Path $here "repo"
$p = Start-Process -FilePath $node.Source -ArgumentList @("--disable-warning=ExperimentalWarning", "`"$(Join-Path $repo 'authoring\server.ts')`"", "--port", "$aport", "--provider", $provider, "--model", $Model) `
  -WorkingDirectory $repo -WindowStyle Hidden -PassThru -RedirectStandardOutput $authLog -RedirectStandardError "$authLog.err"
$up = $false
for ($i = 0; $i -lt 60 -and -not $up; $i++) { Start-Sleep -Milliseconds 250; $up = Get-Ok "http://127.0.0.1:$aport/" }
if (-not $up) { Write-Host "FAIL authoring server did not answer (see $authLog.err)" -ForegroundColor Red; exit 1 }
$urls["authoring"] = "http://127.0.0.1:$aport/"

# 3. Preserved RC2 static site (copied byte for byte from the R2.1 judge ZIP).
$rport = Find-Port 8791
$rc2 = Join-Path $here "apps\RC2\site"
$q = Start-Process -FilePath $node.Source -ArgumentList @("`"$(Join-Path $here 'tools\review-server.mjs')`"", "--root", "`"$rc2`"", "--port", "$rport", "--name", "r22a-rc2") `
  -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $runDir "rc2.log") -RedirectStandardError (Join-Path $runDir "rc2.log.err")
$up = $false
for ($i = 0; $i -lt 40 -and -not $up; $i++) { Start-Sleep -Milliseconds 250; $up = Get-Ok "http://127.0.0.1:$rport/BUILD_MANIFEST.json" }
if (-not $up) { Write-Host "FAIL RC2 server did not answer" -ForegroundColor Red; exit 1 }
$urls["rc2"] = "http://127.0.0.1:$rport/"
("{0}`t{1}`n{2}`t{3}" -f "authoring", $p.Id, "rc2", $q.Id) | Set-Content -Encoding ascii (Join-Path $runDir "servers.tsv")
($urls | ConvertTo-Json) | Set-Content -Encoding ascii (Join-Path $runDir "urls.json")

Write-Host "Confirmed URLs (each answered just now):"
Write-Host ("  Authoring MVP   {0}   generator: {1}" -f $urls["authoring"], $(if ($provider -eq "ollama") { "local Ollama $Model (127.0.0.1:11434)" } else { "none -> HOLD_LIVE_PROVIDER" }))
Write-Host ("  RC2 (preserved) {0}" -f $urls["rc2"])
Write-Host "Stop: STOP_REVIEW.ps1"
if (-not $NoBrowser) {
  $edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
  if ($edge) { Start-Process -FilePath $edge -ArgumentList $urls["authoring"] } else { Start-Process $urls["authoring"] }
}
exit 0
