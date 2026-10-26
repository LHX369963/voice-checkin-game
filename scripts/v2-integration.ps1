# AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-27
#Requires -Version 7.0
[CmdletBinding()]
param(
    [ValidateSet('start', 'stop', 'status', 'test')][string]$Action = 'start',
    [ValidateRange(1, 65535)][int]$Port = 18183
)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$baseUrl = "http://127.0.0.1:$Port"
$databasePath = Join-Path $projectRoot 'work/v2-integration/game.sqlite'
$logPath = Join-Path $projectRoot 'work/v2-integration/server.log'
$entryPath = Join-Path $projectRoot 'server/local_integration.py'

function Get-LocalStatus {
    try { return Invoke-RestMethod -Uri "$baseUrl/integration/status" -NoProxy -TimeoutSec 1 }
    catch { return $null }
}

function Assert-LocalStatus($status) {
    if (-not $status -or $status.service -ne 'voice-checkin-v2-local' -or
        $status.database -ine $databasePath -or $status.schema_version -ne 2 -or
        $status.mocks_enabled -ne $true) {
        throw "No verified integration service at $baseUrl; no process was stopped."
    }
}

function Assert-RouteReadiness {
    $health = Invoke-RestMethod -Uri "$baseUrl/api/health" -NoProxy -TimeoutSec 2
    $ranking = Invoke-WebRequest -Uri "$baseUrl/api/rankings" -Headers @{ 'X-Client-Protocol' = '2' } `
        -NoProxy -TimeoutSec 2 -SkipHttpErrorCheck
    if ($health.protocols -notcontains 2 -or $health.capabilities -notcontains 'rankings' -or $ranking.StatusCode -ne 401) {
        throw 'Service is listening but the V2 route readiness contract failed.'
    }
}

function Start-LocalService {
    $status = Get-LocalStatus
    if ($status) { Assert-LocalStatus $status; Assert-RouteReadiness; return $status }
    $pythonPath = Join-Path $env:USERPROFILE '.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe'
    if (-not (Test-Path -LiteralPath $pythonPath)) { $pythonPath = (Get-Command python -ErrorAction Stop).Source }
    $previousPythonPath = $env:PYTHONPATH
    $previousEncoding = $env:PYTHONIOENCODING
    try {
        $env:PYTHONPATH = Join-Path $projectRoot 'work/test-dependencies'
        $env:PYTHONIOENCODING = 'utf-8'
        $process = Start-Process -FilePath $pythonPath -ArgumentList @('-B', ('"' + $entryPath + '"'), '--port', $Port) `
            -WorkingDirectory (Join-Path $projectRoot 'server') -WindowStyle Hidden -PassThru
    } finally {
        $env:PYTHONPATH = $previousPythonPath
        $env:PYTHONIOENCODING = $previousEncoding
    }
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while ($timer.Elapsed.TotalSeconds -lt 15) {
        $process.Refresh()
        if ($process.HasExited) {
            $tail = if (Test-Path -LiteralPath $logPath) { (Get-Content -LiteralPath $logPath -Tail 8) -join "`n" }
            throw "Integration process exited ($($process.ExitCode)). $tail"
        }
        $status = Get-LocalStatus
        if ($status) {
            Assert-LocalStatus $status
            if ($status.pid -ne $process.Id) { throw 'The listening service does not belong to the process just started.' }
            Assert-RouteReadiness
            return $status
        }
        Start-Sleep -Milliseconds 100
    }
    throw "Integration startup timed out; inspect $logPath before retrying."
}

switch ($Action) {
    'status' {
        $status = Get-LocalStatus
        Assert-LocalStatus $status
        @{ url = $baseUrl; status = $status } | ConvertTo-Json -Depth 3 -Compress
    }
    'start' {
        $status = Start-LocalService
        @{ url = $baseUrl; status = $status } | ConvertTo-Json -Depth 3 -Compress
    }
    'stop' {
        $status = Get-LocalStatus
        if (-not $status) { @{ url = $baseUrl; stopped = $true; already_stopped = $true } | ConvertTo-Json -Compress; return }
        Assert-LocalStatus $status
        $process = Get-Process -Id $status.pid -ErrorAction SilentlyContinue
        Invoke-RestMethod -Method Post -Uri "$baseUrl/integration/stop" -Headers @{ 'X-Integration-Control' = 'local' } `
            -NoProxy -TimeoutSec 2 | Out-Null
        $timer = [Diagnostics.Stopwatch]::StartNew()
        while ($timer.Elapsed.TotalSeconds -lt 10) {
            if ($process) { $process.Refresh() }
            if (-not (Get-LocalStatus) -and (-not $process -or $process.HasExited)) {
                @{ url = $baseUrl; stopped = $true } | ConvertTo-Json -Compress; return
            }
            Start-Sleep -Milliseconds 100
        }
        throw 'Graceful shutdown did not finish; the verified service was not force-killed.'
    }
    'test' {
        $status = Start-LocalService
        $nodePath = (Get-Command node -ErrorAction SilentlyContinue).Source
        if (-not $nodePath) { $nodePath = Join-Path $env:ProgramFiles 'nodejs/node.exe' }
        $previousUrl = $env:VOICE_CHECKIN_INTEGRATION_URL
        try {
            $env:VOICE_CHECKIN_INTEGRATION_URL = $baseUrl
            & $nodePath --test --test-reporter=tap (Join-Path $PSScriptRoot 'v2-integration.test.js')
            if ($LASTEXITCODE -ne 0) { throw 'HTTP integration tests failed.' }
        } finally { $env:VOICE_CHECKIN_INTEGRATION_URL = $previousUrl }
    }
}
