# Hackathon AI — Windows 11 Setup Script
$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $RepoRoot

Write-Host "== Hackathon AI Setup ==" -ForegroundColor Green

# 1. Check Python
$py = Get-Command python -ErrorAction SilentlyContinue
if (-not $py) {
    Write-Error "Python 3.10+ is required but was not found on PATH."
    exit 1
}
Write-Host ("Python: " + (& python --version))

# 2. Check Node.js
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
    Write-Error "Node.js 18+ is required but was not found on PATH."
    exit 1
}
Write-Host ("Node.js: " + (& node --version))

# 3. Create local data directories
$dirs = @("data\database", "data\documents", "data\projects", "data\logs", ".pids")
foreach ($d in $dirs) {
    New-Item -ItemType Directory -Force -Path (Join-Path $RepoRoot $d) | Out-Null
}

# 4. Create .env from .env.example if missing
$envPath = Join-Path $RepoRoot ".env"
$envExamplePath = Join-Path $RepoRoot ".env.example"
if (-not (Test-Path $envPath)) {
    Copy-Item $envExamplePath $envPath
    Write-Host "Created .env from .env.example. Remember to set NVIDIA_API_KEY in .env or Settings UI." -ForegroundColor Yellow
}

# 5. Python virtual environment & backend deps
$venvPath = Join-Path $RepoRoot "backend\.venv"
$venvPython = Join-Path $venvPath "Scripts\python.exe"
if (-not (Test-Path $venvPython)) {
    Write-Host "Creating Python virtual environment..."
    & python -m venv $venvPath
}
Write-Host "Installing backend dependencies..."
& $venvPython -m pip install --upgrade pip
& $venvPython -m pip install -r (Join-Path $RepoRoot "backend\requirements.txt")

# 6. Initialize SQLite database
Write-Host "Initializing SQLite database..."
Push-Location (Join-Path $RepoRoot "backend")
& $venvPython -c "from app.database.session import init_db; init_db(); print('Database initialized successfully.')"
Pop-Location

# 7. Install frontend dependencies
Write-Host "Installing frontend dependencies..."
Push-Location (Join-Path $RepoRoot "frontend")
& npm install
Pop-Location

Write-Host "`nSetup complete! Run .\scripts\start.ps1 to launch Hackathon AI." -ForegroundColor Green
