#!/usr/bin/env bash
# Builds the Chrome Web Store upload: dist/release-finder-for-github-<version>.zip
set -euo pipefail
cd "$(dirname "$0")/.."

version=$(node -p 'require("./extension/manifest.json").version')
out="dist/release-finder-for-github-${version}.zip"
mkdir -p dist
rm -f "$out"
# manifest.json must be at the root of the zip; leave out hidden files.
(cd extension && zip -q -X -r "../$out" . -x '.*' -x '*/.*')
unzip -l "$out"
echo "Wrote $out"
