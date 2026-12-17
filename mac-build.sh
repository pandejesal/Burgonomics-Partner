#!/bin/bash

# Exit immediately if a command exits with a non-zero status
set -e

echo "================================================="
echo "   Burgonomics Partner Mac Build Automation Script"
echo "================================================="
echo ""

# 1. Check for Node.js
if ! command -v node &> /dev/null; then
    echo "❌ Node.js is not installed."
    echo "Please install Node.js from https://nodejs.org/ or via Homebrew (brew install node)"
    exit 1
fi
echo "✅ Node.js is installed ($(node -v))"

# 2. Check for npm
if ! command -v npm &> /dev/null; then
    echo "❌ npm is not installed."
    exit 1
fi
echo "✅ npm is installed ($(npm -v))"

# 3. Capacitor 8 uses Swift Package Manager (CapApp-SPM). CocoaPods is not
#    required; the old `pod install` bootstrap is intentionally removed. Xcode
#    resolves the package when the project is opened/archived.
echo "i. CocoaPods not required (Capacitor 8 uses Swift Package Manager)"

echo ""
echo "================================================="
echo "   Installing Dependencies & Building Partner App"
echo "================================================="
echo ""

# Install dependencies. Lifecycle scripts stay disabled (DEPENDENCIES.md):
# a native build host must not run arbitrary package install hooks.
if [ -f "package-lock.json" ]; then
    echo "📦 Running npm ci --ignore-scripts..."
    npm ci --ignore-scripts
else
    echo "📦 Running npm install --ignore-scripts..."
    npm install --ignore-scripts
fi

# Build the Vite React app
echo "🔨 Building partner web assets..."
npm run build:mobile

echo ""
echo "================================================="
echo "   Syncing Capacitor iOS Native Project"
echo "================================================="
echo ""

# Run capacitor sync
echo "🔄 Running npx cap sync ios..."
npx cap sync ios

# Firebase/SPM configuration MUST run after `cap sync` (it regenerates
# Package.swift) -- the same order as `npm run cap:sync:ios`. It fails
# closed when ios/App/App/GoogleService-Info.plist is absent on a fresh
# clone (gitignored): supply GOOGLE_SERVICE_INFO_PLIST_BASE64 or drop in
# the real plist, or this script stops here instead of opening a broken
# Xcode project.
echo "🔧 Configuring Firebase iOS packages (fails closed without GoogleService-Info.plist)..."
node scripts/configure-ios-firebase.mjs

echo ""
echo "================================================="
echo "   Success! Launching Xcode for Partner App..."
echo "================================================="
echo ""
echo "In Xcode, please do the following:"
echo "1. Click 'App' in the left navigator (with the blue icon)"
echo "2. Go to 'Signing & Capabilities' tab"
echo "3. Select your Apple Developer Team in the dropdown"
echo "4. In the top menu bar, go to Product -> Destination -> Any iOS Device (arm64)"
echo "5. Finally, go to Product -> Archive"
echo ""

# Open Xcode workspace
npx cap open ios
