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

function Capture-Screen($name) {
    $outPath = Join-Path $artifactDir $name
    Write-Host "Capturing: $name -> $outPath"
    & $adb -s $device shell screencap -p /sdcard/temp_screen.png
    & $adb -s $device pull /sdcard/temp_screen.png $outPath
}

# 1. Start App
Write-Host "Starting App..."
& $adb -s $device shell am force-stop com.burgonomics.partner
& $adb -s $device shell am start -n com.burgonomics.partner/.MainActivity
Start-Sleep -Seconds 3

# 2. Tap Chat Hub (X=290, Y=2000)
Write-Host "Tapping Chat Hub..."
& $adb -s $device shell input tap 290 2000
Start-Sleep -Seconds 2
Capture-Screen "screen_04_chat_hub.png"

# 3. Tap "+ Join Surat Adajan Hub" (X=500, Y=650)
Write-Host "Joining Surat Adajan Room..."
& $adb -s $device shell input tap 500 650
Start-Sleep -Seconds 2
Capture-Screen "screen_04b_chat_room_opened.png"

# 4. Type and send a message
Write-Host "Sending operational chat message..."
& $adb -s $device shell input tap 400 2250
Start-Sleep -Milliseconds 800
& $adb -s $device shell input text "Surat%sKitchen%sis%sready%sfor%sdinner%sorders!"
Start-Sleep -Milliseconds 800
& $adb -s $device shell input tap 990 2250
Start-Sleep -Seconds 2
Capture-Screen "screen_04c_chat_message_sent.png"

Write-Host "Chat room flow completed!"
