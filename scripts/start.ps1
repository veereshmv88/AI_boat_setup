# Hackathon AI - Windows 11 Startup Script
param(
    [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$PidDir = Join-Path $RepoRoot ".pids"
New-Item -ItemType Directory -Force -Path $PidDir | Out-Null

$venvPython = Join-Path $RepoRoot "backend\.venv\Scripts\python.exe"
if (-not (Test-Path $venvPython)) {
    Write-Error "Backend virtual environment not found. Run .\scripts\setup.ps1 first."
}

# Stop any prior tracked Hackathon AI processes
& (Join-Path $PSScriptRoot "stop.ps1")

Write-Host "Starting Hackathon AI Backend (http://127.0.0.1:8000)..." -ForegroundColor Green
$backendProc = Start-Process -FilePath $venvPython `
    -ArgumentList "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8000" `
    -WorkingDirectory (Join-Path $RepoRoot "backend") `
    -PassThru -WindowStyle Hidden
Set-Content -Path (Join-Path $PidDir "backend.pid") -Value $backendProc.Id

Write-Host "Starting Hackathon AI Frontend (http://localhost:3000)..." -ForegroundColor Green
$frontendProc = Start-Process -FilePath "cmd.exe" `
    -ArgumentList "/c", "npm run dev" `
    -WorkingDirectory (Join-Path $RepoRoot "frontend") `
    -PassThru -WindowStyle Hidden
Set-Content -Path (Join-Path $PidDir "frontend.pid") -Value $frontendProc.Id

# Poll backend health
$backendHealthy = $false
for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Milliseconds 500
    try {
        $resp = Invoke-RestMethod -Uri "http://127.0.0.1:8000/api/health" -TimeoutSec 2
        if ($resp.status -eq "ok") {
            $backendHealthy = $true
            break
        }
    } catch { }
}

# Poll frontend health
$frontendHealthy = $false
for ($i = 0; $i -lt 30; $i++) {
    try {
        $fResp = Invoke-WebRequest -Uri "http://127.0.0.1:3000" -UseBasicParsing -TimeoutSec 2
        if ($fResp.StatusCode -eq 200) {
            $frontendHealthy = $true
            break
        }
    } catch {
        Start-Sleep -Milliseconds 500
    }
}

if ($backendHealthy -and $frontendHealthy) {
    Write-Host "Backend (http://127.0.0.1:8000) and Frontend (http://localhost:3000) are healthy!" -ForegroundColor Green
    if (-not $NoBrowser) {
        Start-Process "http://localhost:3000"
    }
} else {
    Write-Warning "Health check incomplete (Backend=$backendHealthy, Frontend=$frontendHealthy). Check data/logs/hackathon_ai.log."
}
