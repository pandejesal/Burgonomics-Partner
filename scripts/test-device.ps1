param([string]$Device = $env:PARTNER_DEVICE)

# On-device harness. No machine-specific values are committed here:
#   ANDROID_HOME   -> Android SDK root; adb is resolved under platform-tools.
#   PARTNER_DEVICE -> adb serial (or pass -Device <serial>); `adb devices` lists them.
# Screenshots land in scripts/artifacts/ (gitignored).
$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($env:ANDROID_HOME)) {
    throw "ANDROID_HOME is not set. Point it at the Android SDK root (the folder that contains platform-tools)."
}
if ([string]::IsNullOrWhiteSpace($Device)) {
    throw "No device selected. Set PARTNER_DEVICE or pass -Device <adb serial> (run: adb devices)."
}

$adb = Join-Path -Path (Join-Path -Path $env:ANDROID_HOME -ChildPath "platform-tools") -ChildPath "adb.exe"
if (-not (Test-Path -LiteralPath $adb)) {
    throw "adb not found at $adb. Check that ANDROID_HOME points at the Android SDK root."
}
$device = $Device
$artifactDir = Join-Path -Path $PSScriptRoot -ChildPath "artifacts"
New-Item -ItemType Directory -Force -Path $artifactDir | Out-Null
function Invoke-Adb {
    param([Parameter(ValueFromRemainingArguments = $true)][object[]]$AdbArgs)
    & $adb @AdbArgs
    if ($LASTEXITCODE -ne 0) {
        throw "adb failed with exit code ${LASTEXITCODE}: $($AdbArgs -join ' ')"
    }
}

function Capture-Screen($name) {
    $outPath = Join-Path $artifactDir $name
    Write-Host "Capturing screen: $name -> $outPath"
    Invoke-Adb -s $device shell screencap -p /sdcard/temp_screen.png
    Invoke-Adb -s $device pull /sdcard/temp_screen.png $outPath
}

Write-Host "=== Starting On-Device Automated Test Suite on $device ==="

# 1. Restart App
Invoke-Adb -s $device shell am force-stop com.burgonomics.partner
Invoke-Adb -s $device shell am start -n com.burgonomics.partner/.MainActivity
Start-Sleep -Seconds 3

# Capture 1: Dashboard
Capture-Screen "screen_01_dashboard.png"

# 2. Get Window dump to inspect resolution and active hierarchy
Invoke-Adb -s $device shell wm size
Invoke-Adb -s $device shell uiautomator dump /sdcard/ui.xml
Invoke-Adb -s $device pull /sdcard/ui.xml "$artifactDir\ui_dump.xml"

Write-Host "Initial dashboard captured successfully!"
