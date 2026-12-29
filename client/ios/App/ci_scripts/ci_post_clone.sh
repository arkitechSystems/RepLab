#!/bin/sh
# Xcode Cloud: runs after the repo is cloned, before Xcode resolves Swift
# packages and builds. The iOS project is a Capacitor wrapper, so the web app
# has to be built and synced into it first:
#   npm ci → vite build (client/dist) → npx cap sync ios
# `cap sync` also regenerates CapApp-SPM/Package.swift with macOS paths (the
# Windows-generated copy can contain backslashes, which break SPM).
set -e

echo "== Installing Node =="
# Official build, pinned and checksum-checked. Homebrew's node@22 crashed at
# startup here (missing libsimdjson, 2026-12-29). To update, take the
# darwin-arm64.tar.gz line from https://nodejs.org/dist/<version>/SHASUMS256.txt
NODE_VERSION=v22.24.0
NODE_SHA256=3c50870c74752340f1413be9b5005f1b1d71dbbe8e1a890a9425568614a75b5b
NODE_DIR="$(mktemp -d)"
curl -fsSL --retry 3 -o "$NODE_DIR/node.tar.gz" \
  "https://nodejs.org/dist/$NODE_VERSION/node-$NODE_VERSION-darwin-arm64.tar.gz"
echo "$NODE_SHA256  $NODE_DIR/node.tar.gz" | shasum -a 256 -c -
tar -xzf "$NODE_DIR/node.tar.gz" -C "$NODE_DIR" --strip-components=1
export PATH="$NODE_DIR/bin:$PATH"
node -v
npm -v

cd "$CI_PRIMARY_REPOSITORY_PATH/client"

echo "== npm ci =="
npm ci

echo "== Building web app =="
npm run build

echo "== Syncing into the iOS project =="
npx cap sync ios

echo "== Resolving Swift packages =="
# Xcode Cloud turns automatic package resolution off and expects a committed
# Package.resolved. When the repo has none, turn it back on and create it here.
RESOLVED="$CI_PRIMARY_REPOSITORY_PATH/client/ios/App/App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved"
if [ ! -f "$RESOLVED" ]; then
  defaults write com.apple.dt.Xcode IDEPackageOnlyUseVersionsFromResolvedFile -bool NO
  defaults write com.apple.dt.Xcode IDEDisableAutomaticPackageResolution -bool NO
  xcodebuild -resolvePackageDependencies \
    -project "$CI_PRIMARY_REPOSITORY_PATH/client/ios/App/App.xcodeproj" -scheme App
  # Printed so it can be copied into the repo.
  cat "$RESOLVED"
fi

echo "== Done =="
