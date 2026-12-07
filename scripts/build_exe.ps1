$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $RepoRoot

$PythonExe = Join-Path $RepoRoot "backend\.venv\Scripts\python.exe"
$RunnerPy = Join-Path $RepoRoot "scripts\run_pyinstaller.py"
$IcoPath = Join-Path $RepoRoot "desktop\pikachu.ico"
$PngIcon = Join-Path $RepoRoot "frontend\public\tom-icon.png"

if (-not (Test-Path $IcoPath) -and (Test-Path $PngIcon)) {
    & $PythonExe -c "from PIL import Image; Image.open(r'$PngIcon').save(r'$IcoPath', format='ICO', sizes=[(256,256),(64,64),(32,32),(16,16)])"
}

& $PythonExe "$RunnerPy" `
    --noconfirm `
    --clean `
    --onefile `
    --windowed `
    --name Pikachu `
    --icon "$IcoPath" `
    --paths "$RepoRoot\backend" `
    --add-data "$RepoRoot\frontend\dist;frontend\dist" `
    --add-data "$IcoPath;desktop" `
    --add-data "$RepoRoot\.env.example;." `
    --hidden-import "uvicorn.logging" `
    --hidden-import "uvicorn.loops" `
    --hidden-import "uvicorn.loops.auto" `
    --hidden-import "uvicorn.protocols" `
    --hidden-import "uvicorn.protocols.http" `
    --hidden-import "uvicorn.protocols.http.auto" `
    --hidden-import "uvicorn.protocols.websockets" `
    --hidden-import "uvicorn.protocols.websockets.auto" `
    --hidden-import "uvicorn.lifespan" `
    --hidden-import "uvicorn.lifespan.on" `
    --hidden-import "passlib.handlers.bcrypt" `
    --hidden-import "bcrypt" `
    --hidden-import "jwt" `
    --hidden-import "fitz" `
    --hidden-import "pdfplumber" `
    --hidden-import "pytesseract" `
    --hidden-import "PIL" `
    --hidden-import "webview" `
    --hidden-import "clr_loader" `
    --hidden-import "pythonnet" `
    --hidden-import "sqlalchemy.sql.default_comparator" `
    "$RepoRoot\desktop\pikachu_desktop.py"

$ExePath = Join-Path $RepoRoot "dist\Pikachu.exe"
if (Test-Path $ExePath) {
    $SizeMB = [math]::Round((Get-Item $ExePath).Length / 1MB, 2)
    Write-Output "BUILD_SUCCESS=$ExePath (${SizeMB} MB)"
} else {
    throw "Pikachu.exe was not produced."
}
