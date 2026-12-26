#!/bin/sh
# Stáhne knihovnu acadrust (MPL 2.0) v pevné verzi a přidá úpravy CADiPadu z patches/.
set -eu
cd "$(dirname "$0")"
REV=198c1e27763f089f3d9f2884ed02c6fd0c601ff2
rm -rf vendor/acadrust && mkdir -p vendor/acadrust && cd vendor/acadrust
git init -q && git remote add origin https://github.com/hakanaktt/acadrust.git
git fetch -q --depth 1 origin "$REV" && git checkout -q FETCH_HEAD
git apply ../../patches/acadrust.patch
