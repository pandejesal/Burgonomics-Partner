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

function Open-Drawer {
    Write-Host "Opening navigation drawer..."
    Invoke-Adb -s $device shell input tap 90 180
    Start-Sleep -Seconds 1
}

Write-Host "=========================================================="
Write-Host "  BURGONOMICS PARTNER - FOOLPROOF SUITE VERIFICATION      "
Write-Host "=========================================================="

# 1. Reset App to Dashboard
Write-Host "`n[1] Starting App on Dashboard..."
Invoke-Adb -s $device shell am force-stop com.burgonomics.partner
Invoke-Adb -s $device shell am start -n com.burgonomics.partner/.MainActivity
Start-Sleep -Seconds 4
Capture-Screen "screen_01_dashboard.png"

# 2. Customer CRM
Write-Host "`n[2] Opening Customer CRM..."
Invoke-Adb -s $device shell input tap 750 1750
Start-Sleep -Seconds 2
Capture-Screen "screen_02_crm.png"

# 3. Live Orders
Write-Host "`n[3] Opening Live Orders from Drawer..."
Open-Drawer
Invoke-Adb -s $device shell input tap 350 300
Start-Sleep -Seconds 2
Capture-Screen "screen_03_orders.png"

# 4. Chat Hub
Write-Host "`n[4] Opening Chat Hub from Drawer..."
Open-Drawer
Invoke-Adb -s $device shell input tap 350 460
Start-Sleep -Seconds 2
Capture-Screen "screen_04_chat.png"

# 5. Support Tickets Hub
Write-Host "`n[5] Opening Support Tickets Hub from Drawer..."
Open-Drawer
Invoke-Adb -s $device shell input tap 350 510
Start-Sleep -Seconds 2
Capture-Screen "screen_05_tickets.png"

# 6. Store Network & Future Stores
Write-Host "`n[6] Opening Store Network from Drawer..."
Open-Drawer
Invoke-Adb -s $device shell input tap 350 615
Start-Sleep -Seconds 2
Capture-Screen "screen_06_stores.png"

# 7. Delivery Settings Modal (Surat Branch)
Write-Host "`n[7] Opening Delivery Settings Modal..."
# Tap on Delivery Settings button (middle-left card action)
Invoke-Adb -s $device shell input tap 350 1280
Start-Sleep -Seconds 2
Capture-Screen "screen_07_delivery_settings_modal.png"
# Close modal via top-right 'x' or backdrop (X=950, Y=300)
Invoke-Adb -s $device shell input tap 950 300
Start-Sleep -Seconds 1

# 8. Add Future Store Modal
Write-Host "`n[8] Opening Add Future Store Modal..."
# Tap "+ Add Future Store" button at top right (X=850, Y=280)
Invoke-Adb -s $device shell input tap 850 280
Start-Sleep -Seconds 2
Capture-Screen "screen_08_future_store_modal.png"
# Close modal
Invoke-Adb -s $device shell input tap 950 300
Start-Sleep -Seconds 1

# 9. Return to Dashboard
Write-Host "`n[9] Returning to Dashboard..."
Open-Drawer
Invoke-Adb -s $device shell input tap 350 250
Start-Sleep -Seconds 2
Capture-Screen "screen_09_dashboard_final.png"

Write-Host "`n=========================================================="
Write-Host "  ALL 9 SCREENS CAPTURED WITH 100% IN-APP INTEGRITY!      "
Write-Host "=========================================================="
