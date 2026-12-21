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

Write-Host "=========================================================="
Write-Host "  EXECUTING END-TO-END FEATURE VERIFICATION SUITE         "
Write-Host "=========================================================="

# STEP 1: Launch App to Dashboard
Write-Host "`n[1] Capturing Dashboard..."
Invoke-Adb -s $device shell am force-stop com.burgonomics.partner
Invoke-Adb -s $device shell am start -n com.burgonomics.partner/.MainActivity
Start-Sleep -Seconds 3
Capture-Screen "screen_01_dashboard.png"

# STEP 2: Tap Customer CRM Card (X=750, Y=1800)
Write-Host "`n[2] Navigating to Customer CRM..."
Invoke-Adb -s $device shell input tap 750 1800
Start-Sleep -Seconds 2
Capture-Screen "screen_02_crm_hub.png"

# STEP 3: Tap Chat Hub
Write-Host "`n[3] Opening Chat Hub via Sidebar..."
Invoke-Adb -s $device shell input tap 90 180
Start-Sleep -Seconds 1
# Tap Chat Hub in Sidebar
Invoke-Adb -s $device shell input tap 300 750
Start-Sleep -Seconds 2
Capture-Screen "screen_03_chat_hub.png"

# STEP 4: Open Support Tickets Hub via Sidebar
Write-Host "`n[4] Opening Support Tickets Hub..."
Invoke-Adb -s $device shell input tap 90 180
Start-Sleep -Seconds 1
# Tap Support Tickets in Sidebar (approx Y=830)
Invoke-Adb -s $device shell input tap 300 830
Start-Sleep -Seconds 2
Capture-Screen "screen_04_tickets_hub.png"

# STEP 5: Open Store Network & Future Stores
Write-Host "`n[5] Opening Store Network..."
Invoke-Adb -s $device shell input tap 90 180
Start-Sleep -Seconds 1
# Tap Stores in Sidebar (approx Y=620)
Invoke-Adb -s $device shell input tap 300 620
Start-Sleep -Seconds 2
Capture-Screen "screen_05_stores_network.png"

# STEP 6: Open Delivery Settings Modal
Write-Host "`n[6] Opening Delivery Settings Modal..."
# Tap on Delivery Settings button on the branch card
Invoke-Adb -s $device shell input tap 320 1350
Start-Sleep -Seconds 2
Capture-Screen "screen_06_delivery_settings.png"

# STEP 7: Tap Future Store Tab
Write-Host "`n[7] Opening Add Future Store..."
# Close modal
Invoke-Adb -s $device shell input keyevent 4
Start-Sleep -Seconds 1
# Scroll or tap Add Future Store button (approx X=800, Y=350)
Invoke-Adb -s $device shell input tap 850 350
Start-Sleep -Seconds 2
Capture-Screen "screen_07_future_store.png"

Write-Host "`n=========================================================="
Write-Host "  FULL ON-DEVICE VERIFICATION SUITE COMPLETE!             "
Write-Host "=========================================================="
