# Hackathon AI - Windows 11 Stop Script
# Stops only the processes launched by scripts/start.ps1.
$ErrorActionPreference = "SilentlyContinue"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$PidDir = Join-Path $RepoRoot ".pids"

function Stop-TrackedProcess($pidFile, $label) {
    if (Test-Path $pidFile) {
        $pidVal = (Get-Content $pidFile | Select-Object -First 1).Trim()
        if ($pidVal -match "^\d+$") {
            $proc = Get-Process -Id ([int]$pidVal) -ErrorAction SilentlyContinue
            if ($proc) {
                Write-Host "Stopping $label (PID $pidVal)..."
                & taskkill /PID $pidVal /T /F | Out-Null
            }
        }
        Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
    }
}

Stop-TrackedProcess (Join-Path $PidDir "backend.pid") "Hackathon AI Backend"
Stop-TrackedProcess (Join-Path $PidDir "frontend.pid") "Hackathon AI Frontend"

Write-Host "Hackathon AI stopped." -ForegroundColor Green
