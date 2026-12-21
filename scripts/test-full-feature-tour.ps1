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
    Write-Host "Capturing screen: $name"
    Invoke-Adb -s $device shell screencap -p /sdcard/temp_screen.png
    Invoke-Adb -s $device pull /sdcard/temp_screen.png $outPath
}

Write-Host "=========================================================="
Write-Host "  BURGONOMICS PARTNER - FULL ON-DEVICE VERIFICATION TOUR  "
Write-Host "=========================================================="

# 1. Dashboard
Write-Host "`n[1] Launching Dashboard..."
Invoke-Adb -s $device shell am force-stop com.burgonomics.partner
Invoke-Adb -s $device shell am start -n com.burgonomics.partner/.MainActivity
Start-Sleep -Seconds 3
Capture-Screen "screen_01_dashboard.png"

# 2. Live Orders (Command Center: Top-Left)
Write-Host "`n[2] Tapping Live Orders (X=290, Y=1750)..."
Invoke-Adb -s $device shell input tap 290 1750
Start-Sleep -Seconds 2
Capture-Screen "screen_02_orders.png"
Invoke-Adb -s $device shell input keyevent 4
Start-Sleep -Seconds 1

# 3. Customer CRM (Command Center: Top-Right)
Write-Host "`n[3] Tapping Customer CRM (X=750, Y=1750)..."
Invoke-Adb -s $device shell input tap 750 1750
Start-Sleep -Seconds 2
Capture-Screen "screen_03_crm.png"
Invoke-Adb -s $device shell input keyevent 4
Start-Sleep -Seconds 1

# 4. Chat Hub (Command Center: Bottom-Left)
Write-Host "`n[4] Tapping Chat Hub (X=290, Y=2100)..."
Invoke-Adb -s $device shell input tap 290 2100
Start-Sleep -Seconds 2
Capture-Screen "screen_04_chat.png"

# Send a test chat message
Write-Host "`n[4b] Typing and sending live chat message..."
# Tap on input box (bottom approx X=400, Y=2250)
Invoke-Adb -s $device shell input tap 400 2250
Start-Sleep -Seconds 1
Invoke-Adb -s $device shell input text "Branch%sready%sfor%sdinner%srush!"
Start-Sleep -Seconds 1
# Tap Send button (approx X=980, Y=2250)
Invoke-Adb -s $device shell input tap 980 2250
Start-Sleep -Seconds 2
Capture-Screen "screen_05_chat_sent.png"
Invoke-Adb -s $device shell input keyevent 4
Start-Sleep -Seconds 1

# 5. Support Tickets (Command Center: Bottom-Right)
Write-Host "`n[5] Tapping Support Tickets (X=750, Y=2100)..."
Invoke-Adb -s $device shell input tap 750 2100
Start-Sleep -Seconds 2
Capture-Screen "screen_06_tickets.png"
Invoke-Adb -s $device shell input keyevent 4
Start-Sleep -Seconds 1

# 6. Scroll Dashboard to reach Store Network
Write-Host "`n[6] Scrolling down to reach Store Network..."
Invoke-Adb -s $device shell input swipe 540 1800 540 800 300
Start-Sleep -Seconds 1
Capture-Screen "screen_06b_dashboard_scrolled.png"

# Tap Store Network (now near X=290, Y=1200 or Y=1400)
Write-Host "`n[6b] Tapping Store Network..."
Invoke-Adb -s $device shell input tap 290 1400
Start-Sleep -Seconds 2
Capture-Screen "screen_07_stores.png"

# 7. Delivery Settings Modal
Write-Host "`n[7] Opening Delivery Settings Modal on Surat branch..."
Invoke-Adb -s $device shell input tap 320 1350
Start-Sleep -Seconds 2
Capture-Screen "screen_08_delivery_settings_modal.png"
# Close modal
Invoke-Adb -s $device shell input keyevent 4
Start-Sleep -Seconds 1

# 8. Add Future Store
Write-Host "`n[8] Opening Add Future Store modal..."
# Tap Add Future Store button (approx X=850, Y=350)
Invoke-Adb -s $device shell input tap 850 350
Start-Sleep -Seconds 2
Capture-Screen "screen_09_future_store_modal.png"

Write-Host "`n=========================================================="
Write-Host "  FULL TOUR FINISHED AND ALL SCREEN ARTIFACTS CAPTURED!   "
Write-Host "=========================================================="
