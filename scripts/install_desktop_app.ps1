# Installs Pikachu as a ready-to-launch Windows Desktop Application (Desktop + Start Menu shortcuts)
$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$PythonW = Join-Path $RepoRoot "backend\.venv\Scripts\pythonw.exe"
$PythonExe = Join-Path $RepoRoot "backend\.venv\Scripts\python.exe"
$LauncherPy = Join-Path $RepoRoot "desktop\pikachu_desktop.py"
$PngIcon = Join-Path $RepoRoot "frontend\public\tom-icon.png"
$IcoPath = Join-Path $RepoRoot "desktop\pikachu.ico"

if (-not (Test-Path $PythonW)) {
    $PythonW = $PythonExe
}

# Convert PNG icon to Windows .ico using Pillow
if (Test-Path $PngIcon) {
    & $PythonExe -c "from PIL import Image; img = Image.open(r'$PngIcon'); img.save(r'$IcoPath', format='ICO', sizes=[(256,256),(64,64),(32,32),(16,16)])"
}

$WshShell = New-Object -ComObject WScript.Shell

$DesktopShortcutPath = Join-Path ([Environment]::GetFolderPath("Desktop")) "Pikachu.lnk"
$StartMenuDir = Join-Path ([Environment]::GetFolderPath("Programs")) "Pikachu"
if (-not (Test-Path $StartMenuDir)) {
    New-Item -ItemType Directory -Path $StartMenuDir -Force | Out-Null
}
$StartMenuShortcutPath = Join-Path $StartMenuDir "Pikachu.lnk"

foreach ($ShortcutPath in @($DesktopShortcutPath, $StartMenuShortcutPath)) {
    $Shortcut = $WshShell.CreateShortcut($ShortcutPath)
    $Shortcut.TargetPath = $PythonW
    $Shortcut.Arguments = "`"$LauncherPy`""
    $Shortcut.WorkingDirectory = $RepoRoot
    $Shortcut.Description = "Pikachu AI Desktop Assistant"
    if (Test-Path $IcoPath) {
        $Shortcut.IconLocation = $IcoPath
    }
    $Shortcut.Save()
}

Write-Output "DESKTOP_SHORTCUT=$DesktopShortcutPath"
Write-Output "STARTMENU_SHORTCUT=$StartMenuShortcutPath"
