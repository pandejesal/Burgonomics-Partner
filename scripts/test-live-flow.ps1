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
    Write-Host "Capturing: $name -> $outPath"
    Invoke-Adb -s $device shell screencap -p /sdcard/temp_screen.png
    Invoke-Adb -s $device pull /sdcard/temp_screen.png $outPath
}

function Go-Dashboard {
    Write-Host "Returning to Dashboard..."
    Invoke-Adb -s $device shell input tap 90 180
    Start-Sleep -Milliseconds 800
    Invoke-Adb -s $device shell input tap 350 250
    Start-Sleep -Seconds 1
}

Write-Host "=========================================================="
Write-Host "  TESTING TICKETS & CHAT ROOM LIVE ON-DEVICE              "
Write-Host "=========================================================="

# 1. Open Support Tickets
Write-Host "`n[1] Opening Support Tickets (X=750, Y=2100)..."
Invoke-Adb -s $device shell input tap 750 2100
Start-Sleep -Seconds 2
Capture-Screen "screen_tickets_live.png"

# Return to Dashboard
Go-Dashboard

# 2. Open Chat Hub
Write-Host "`n[2] Opening Chat Hub (X=290, Y=2100)..."
Invoke-Adb -s $device shell input tap 290 2100
Start-Sleep -Seconds 2
Capture-Screen "screen_chat_live.png"

# 3. Tap "+ Join Surat Adajan Hub" (X=400, Y=620)
Write-Host "`n[3] Tapping Join Surat Adajan Hub (X=400, Y=620)..."
Invoke-Adb -s $device shell input tap 400 620
Start-Sleep -Seconds 2
Capture-Screen "screen_chat_room_live.png"

# Type and send message in Chat Room
Write-Host "`n[3b] Sending message in Surat Adajan chat room..."
Invoke-Adb -s $device shell input tap 400 2250
Start-Sleep -Seconds 1
Invoke-Adb -s $device shell input text "Surat%sKitchen%sready%sfor%sdinner%sorders"
Start-Sleep -Seconds 1
Invoke-Adb -s $device shell input tap 990 2250
Start-Sleep -Seconds 2
Capture-Screen "screen_chat_message_sent.png"

Write-Host "`n=========================================================="
Write-Host "  TEST COMPLETE!                                          "
Write-Host "=========================================================="
