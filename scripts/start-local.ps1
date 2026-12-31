$ErrorActionPreference = 'Stop'
$settingsRoot = Split-Path $PSScriptRoot -Parent
$checkout = Join-Path (Split-Path $settingsRoot -Parent) 'nexus-ai-blitz-staging'
$site = 'http://localhost:5173/'
$logDir = Join-Path $env:LOCALAPPDATA 'NexusAI\Launcher'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
$started = @()
$lock = New-Object System.Threading.Mutex($false, 'Local\NexusAI-LocalLauncher')
$locked = $false

function Test-ServiceReady($name, $url) {
    try {
        $reply = Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 3
        if ($name -eq 'backend') {
            $health = $reply.Content | ConvertFrom-Json
            return ($health.service -eq 'nexus-ai backend' -and $health.status -eq 'ok')
        }
        return ($reply.Content -match '<title>Nexus AI' -and $reply.Content -match '/@vite/client')
    } catch { return $false }
}

function Start-NexusService($name, $url, $port, $folder, $program, $arguments) {
    if (Test-ServiceReady $name $url) {
        Write-Host "Nexus AI $name is already running."
        return
    }
    if (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) {
        throw "Port $port is in use and did not return the expected Nexus AI $name response."
    }
    $stderr = Join-Path $logDir "$name-$stamp.err.log"
    $stdout = Join-Path $logDir "$name-$stamp.out.log"
    Write-Host "Starting Nexus AI $name..."
    $process = Start-Process -FilePath $program -WorkingDirectory $folder -ArgumentList $arguments -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru
    $script:started += $process
    $deadline = [DateTime]::UtcNow.AddSeconds(120)
    do {
        if ($process.HasExited) { throw "$name exited during startup. See $stderr and $stdout" }
        if (Test-ServiceReady $name $url) { return }
        Start-Sleep -Milliseconds 500
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "$name did not become ready. See $stderr and $stdout"
}

try {
    try { $locked = $lock.WaitOne(260000) }
    catch [System.Threading.AbandonedMutexException] { $locked = $true }
    if (!$locked) { throw 'Another Nexus AI launch is still in progress.' }
    $null = New-Item -ItemType Directory -Force -Path $logDir
    $python = Join-Path $settingsRoot 'backend\.venv\Scripts\python.exe'
    $apiEnv = Join-Path $settingsRoot 'backend\.env'
    $webEnv = Join-Path $settingsRoot 'frontend\.env'
    $backend = Join-Path $checkout 'backend'
    $frontend = Join-Path $checkout 'frontend'
    $vite = Join-Path $frontend 'node_modules\vite\bin\vite.js'
    foreach ($path in @($python,$apiEnv,$webEnv,$vite,(Join-Path $backend 'app\main.py'))) {
        if (!(Test-Path -LiteralPath $path -PathType Leaf)) { throw "Required file missing: $path" }
    }
    $node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
    $env:VITE_API_BASE_URL = 'http://localhost:8000'
    Start-NexusService 'backend' 'http://127.0.0.1:8000/health' 8000 $backend $python "-m uvicorn app.main:app --env-file `"$apiEnv`" --host 127.0.0.1 --port 8000"
    Start-NexusService 'frontend' $site 5173 $frontend $node "--env-file=`"$webEnv`" `"$vite`" --host localhost --port 5173 --strictPort"
    Start-Process $site
    Write-Host "Nexus AI is ready at $site"
} catch {
    foreach ($process in $started) {
        if (!$process.HasExited) { Stop-Process -InputObject $process -ErrorAction SilentlyContinue }
    }
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
} finally {
    if ($locked) { $lock.ReleaseMutex() }
    $lock.Dispose()
}
