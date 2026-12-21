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

Write-Host "=========================================================="
Write-Host "  BURGONOMICS PARTNER - LIVE ON-DEVICE VERIFICATION SUITE "
Write-Host "  Target Device: $device                                  "
Write-Host "=========================================================="

# STEP 1: Launch App
Write-Host "`n[Step 1] Launching App on Phone..."
Invoke-Adb -s $device shell am force-stop com.burgonomics.partner
Invoke-Adb -s $device shell am start -n com.burgonomics.partner/.MainActivity
Start-Sleep -Seconds 3

# Capture 1: Dashboard & Live Stats
Capture-Screen "screen_01_dashboard_live.png"

# STEP 2: Open Outlet & Delivery Parameters from Dashboard Quick Actions
Write-Host "`n[Step 2] Opening Store Network..."
# Tap on Store Network quick action (approx X=800, Y=1450)
Invoke-Adb -s $device shell input tap 800 1450
Start-Sleep -Seconds 3
Capture-Screen "screen_02_store_network_live.png"

# STEP 3: Open Delivery Settings Modal on Surat Branch
Write-Host "`n[Step 3] Opening Delivery Settings on Surat Outlet..."
# Tap Delivery Settings button on the card (approx X=350, Y=1300)
Invoke-Adb -s $device shell input tap 350 1300
Start-Sleep -Seconds 2
Capture-Screen "screen_03_delivery_settings_live.png"

# Close modal
Invoke-Adb -s $device shell input keyevent 4
Start-Sleep -Seconds 1

# STEP 4: Navigate to Simple Chat Hub
Write-Host "`n[Step 4] Opening Simple Chat Hub..."
# Open sidebar menu (hamburger top left approx X=90, Y=180)
Invoke-Adb -s $device shell input tap 90 180
Start-Sleep -Seconds 1
# Tap Chat Hub in sidebar (approx X=300, Y=650)
Invoke-Adb -s $device shell input tap 300 650
Start-Sleep -Seconds 2
Capture-Screen "screen_04_chat_hub_live.png"

# STEP 5: Navigate to Support Tickets Hub
Write-Host "`n[Step 5] Opening Support Tickets Hub..."
# Open sidebar menu
Invoke-Adb -s $device shell input tap 90 180
Start-Sleep -Seconds 1
# Tap Support Tickets in sidebar (approx X=300, Y=730)
Invoke-Adb -s $device shell input tap 300 730
Start-Sleep -Seconds 2
Capture-Screen "screen_05_tickets_hub_live.png"

# STEP 6: Navigate to Customer CRM
Write-Host "`n[Step 6] Opening Customer CRM Hub..."
# Open sidebar menu
Invoke-Adb -s $device shell input tap 90 180
Start-Sleep -Seconds 1
# Tap Customer CRM in sidebar (approx X=300, Y=570)
Invoke-Adb -s $device shell input tap 300 570
Start-Sleep -Seconds 2
Capture-Screen "screen_06_crm_hub_live.png"

Write-Host "`n=========================================================="
Write-Host "  ON-DEVICE SUITE EXECUTED AND ALL 6 SCREENS CAPTURED!    "
Write-Host "=========================================================="
