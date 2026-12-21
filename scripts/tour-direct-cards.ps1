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

Write-Host "=========================================================="
Write-Host "  TESTING FEATURES VIA DIRECT DASHBOARD COMMAND CARDS     "
Write-Host "=========================================================="

# 1. Start App
Write-Host "`n[1] Starting App..."
Invoke-Adb -s $device shell am force-stop com.burgonomics.partner
Invoke-Adb -s $device shell am start -n com.burgonomics.partner/.MainActivity
Start-Sleep -Seconds 3

# 2. Open Chat Hub directly (Bottom-Left card in Command Center: X=290, Y=2100)
Write-Host "`n[2] Tapping Chat Hub (X=290, Y=2100)..."
Invoke-Adb -s $device shell input tap 290 2100
Start-Sleep -Seconds 2
Capture-Screen "screen_04_chat_hub.png"

# Return to Dashboard
Invoke-Adb -s $device shell input keyevent 4
Start-Sleep -Seconds 1

# 3. Open Support Tickets directly (Bottom-Right card in Command Center: X=750, Y=2100)
Write-Host "`n[3] Tapping Support Tickets (X=750, Y=2100)..."
Invoke-Adb -s $device shell input tap 750 2100
Start-Sleep -Seconds 2
Capture-Screen "screen_05_tickets_hub.png"

# Return to Dashboard
Invoke-Adb -s $device shell input keyevent 4
Start-Sleep -Seconds 1

# 4. Scroll down in middle of screen (X=540, Y=1400 to Y=700)
Write-Host "`n[4] Scrolling dashboard to reveal Store Network..."
Invoke-Adb -s $device shell input swipe 540 1400 540 700 300
Start-Sleep -Seconds 1
Capture-Screen "screen_05b_dashboard_scrolled.png"

# 5. Open Store Network (X=290, Y=1750 on scrolled screen)
Write-Host "`n[5] Tapping Store Network card..."
Invoke-Adb -s $device shell input tap 290 1750
Start-Sleep -Seconds 2
Capture-Screen "screen_06_store_network.png"

# 6. Open Delivery Settings modal on Surat Branch
Write-Host "`n[6] Opening Delivery Settings modal on branch card..."
Invoke-Adb -s $device shell input tap 330 1350
Start-Sleep -Seconds 2
Capture-Screen "screen_07_delivery_settings_modal.png"
Invoke-Adb -s $device shell input keyevent 4
Start-Sleep -Seconds 1

# 7. Open Add Future Store Modal
Write-Host "`n[7] Opening Add Future Store modal..."
Invoke-Adb -s $device shell input tap 850 350
Start-Sleep -Seconds 2
Capture-Screen "screen_08_future_store_modal.png"
Invoke-Adb -s $device shell input keyevent 4
Start-Sleep -Seconds 1

Write-Host "`n=========================================================="
Write-Host "  DIRECT COMMAND CARDS TOUR COMPLETE!                     "
Write-Host "=========================================================="
