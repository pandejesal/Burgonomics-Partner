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
    Write-Host "Capturing: $name"
    Invoke-Adb -s $device shell screencap -p /sdcard/temp_screen.png
    Invoke-Adb -s $device pull /sdcard/temp_screen.png $outPath
}

function Open-Drawer {
    Write-Host "Opening navigation drawer..."
    Invoke-Adb -s $device shell input tap 90 180
    Start-Sleep -Seconds 1
}

Write-Host "=========================================================="
Write-Host "  BURGONOMICS PARTNER - SYSTEMATIC DRAWER TOUR & CAPTURE  "
Write-Host "=========================================================="

# 1. Reset App to Dashboard
Write-Host "`n[1] Starting App on Dashboard..."
Invoke-Adb -s $device shell am force-stop com.burgonomics.partner
Invoke-Adb -s $device shell am start -n com.burgonomics.partner/.MainActivity
Start-Sleep -Seconds 4
Capture-Screen "screen_01_dashboard.png"

# 2. Customer CRM
Write-Host "`n[2] Opening Customer CRM from drawer..."
Open-Drawer
Invoke-Adb -s $device shell input tap 300 650
Start-Sleep -Seconds 2
Capture-Screen "screen_02_crm.png"

# 3. Chat Hub
Write-Host "`n[3] Opening Chat Hub from drawer..."
Open-Drawer
Invoke-Adb -s $device shell input tap 300 720
Start-Sleep -Seconds 2
Capture-Screen "screen_03_chat.png"

# Type and send message
Write-Host "`n[3b] Sending test message in Chat Hub..."
Invoke-Adb -s $device shell input tap 400 2250
Start-Sleep -Seconds 1
Invoke-Adb -s $device shell input text "Surat%sBranch%sOnline%sand%sAccepting%sOrders"
Start-Sleep -Seconds 1
Invoke-Adb -s $device shell input tap 980 2250
Start-Sleep -Seconds 2
Capture-Screen "screen_03b_chat_active.png"

# 4. Support Tickets
Write-Host "`n[4] Opening Support Tickets from drawer..."
Open-Drawer
Invoke-Adb -s $device shell input tap 300 790
Start-Sleep -Seconds 2
Capture-Screen "screen_04_tickets.png"

# 5. Store Network & Future Stores
Write-Host "`n[5] Opening Store Network from drawer..."
Open-Drawer
Invoke-Adb -s $device shell input tap 300 930
Start-Sleep -Seconds 2
Capture-Screen "screen_05_stores.png"

# 6. Delivery Settings Modal (Surat Branch)
Write-Host "`n[6] Opening Delivery Settings Modal..."
# Tap on Delivery Settings button (middle-left card action)
Invoke-Adb -s $device shell input tap 330 1350
Start-Sleep -Seconds 2
Capture-Screen "screen_06_delivery_settings_modal.png"
# Close modal
Invoke-Adb -s $device shell input keyevent 4
Start-Sleep -Seconds 1

# 7. Add Future Store Modal
Write-Host "`n[7] Opening Add Future Store Modal..."
# Tap "Add Future Store" button at top right
Invoke-Adb -s $device shell input tap 850 350
Start-Sleep -Seconds 2
Capture-Screen "screen_07_future_store_modal.png"
# Close modal
Invoke-Adb -s $device shell input keyevent 4
Start-Sleep -Seconds 1

# 8. Settings Page
Write-Host "`n[8] Opening Settings Page from drawer..."
Open-Drawer
Invoke-Adb -s $device shell input tap 300 1070
Start-Sleep -Seconds 2
Capture-Screen "screen_08_settings.png"

Write-Host "`n=========================================================="
Write-Host "  DRAWER TOUR COMPLETED SUCCESSFULLY!                     "
Write-Host "=========================================================="
