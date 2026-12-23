#!/usr/bin/env bash
set -euo pipefail
version=$1 part=$2 count=${3:-20} pause=${4:-30}
here=$(cd "$(dirname "$0")" && pwd)
work=$(cygpath -m "$RUNNER_TEMP")/check
mkdir -p "$work/out" target/check
file="Ardia-$version-windows-x64-setup.exe"
curl -fsSL --retry 3 -o "$work/$file" "https://github.com/$GITHUB_REPOSITORY/releases/download/v$version/$file"
status=0
python -I "$here/check.py" "$work" "$file" "$part" "$count" "$pause" > "$work/out/output.txt" 2>&1 || status=$?
echo "$status" > "$work/out/status.txt"
(cd "$work" && tar -czf out.tgz out)
openssl cms -encrypt -binary -stream -aes256 -in "$work/out.tgz" -outform DER -out target/check/result.bin "$here/box.txt"
echo "finished"
