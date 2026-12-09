#!/usr/bin/env bash
set -euo pipefail

# Downloads official psd-tools wheel and repacks it as a pure-Python py3-none-any wheel
# for Chaquopy Android builds (uses psd-tools' built-in pure-Python RLE fallback).

VERSION="${1:-1.27.0}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
PY_BIN="${CHAQUOPY_BUILD_PYTHON:-$(command -v python3 || command -v python)}"

WHEEL_OUT_DIR="${ROOT_DIR}/tmp/android-wheels"
mkdir -p "$WHEEL_OUT_DIR"
PURE_WHEEL="${WHEEL_OUT_DIR}/psd_tools-${VERSION}-py3-none-any.whl"

if [[ -f "$PURE_WHEEL" ]]; then
  echo "[Aritsia Android] Pure-Python wheel already ready: ${PURE_WHEEL}"
  exit 0
fi

TMP_WORK="${ROOT_DIR}/tmp/psd-wheel-repack"
rm -rf "$TMP_WORK"
mkdir -p "$TMP_WORK"

echo "[Aritsia Android] Downloading official psd-tools==${VERSION} wheel with ${PY_BIN}..."
"$PY_BIN" -m pip download --no-deps "psd-tools==${VERSION}" -d "$TMP_WORK"

SRC_WHEEL="$(find "$TMP_WORK" -maxdepth 1 -name 'psd_tools-*.whl' | head -n 1)"
if [[ -z "$SRC_WHEEL" ]]; then
  echo "Failed to locate downloaded psd-tools wheel in ${TMP_WORK}" >&2
  exit 1
fi

"$PY_BIN" - "$SRC_WHEEL" "$PURE_WHEEL" "$VERSION" <<'PYEOF'
import base64
import csv
import hashlib
import io
import sys
import zipfile

src_whl, dst_whl, version = sys.argv[1], sys.argv[2], sys.argv[3]
SKIP_SUFFIXES = ('.pyd', '.so', '.dll', '.dylib', '.cpp', '.c', '.pyx')
records = []

def sha256_b64(data: bytes) -> str:
    digest = hashlib.sha256(data).digest()
    return 'sha256=' + base64.urlsafe_b64encode(digest).rstrip(b'=').decode('ascii')

record_name = None
with zipfile.ZipFile(src_whl, 'r') as zin, zipfile.ZipFile(dst_whl, 'w', compression=zipfile.ZIP_DEFLATED) as zout:
    for item in zin.infolist():
        name = item.filename
        if name.endswith('/'):
            continue
        if name.startswith('psd_tools.libs/') or name.startswith('psd_tools.libs\\'):
            continue
        if any(name.lower().endswith(ext) for ext in SKIP_SUFFIXES):
            print('Skipping native file:', name)
            continue
        if name.endswith('.dist-info/RECORD'):
            record_name = name
            continue

        data = zin.read(name)
        if name.endswith('.dist-info/WHEEL'):
            lines = []
            for ln in data.decode('utf-8').splitlines():
                if ln.startswith('Root-Is-Purelib:'):
                    lines.append('Root-Is-Purelib: true')
                elif ln.startswith('Tag:'):
                    lines.append('Tag: py3-none-any')
                else:
                    lines.append(ln)
            data = ('\n'.join(lines) + '\n').encode('utf-8')

        zout.writestr(name, data)
        records.append((name, sha256_b64(data), str(len(data))))

    if not record_name:
        record_name = f'psd_tools-{version}.dist-info/RECORD'

    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator='\n')
    for row in records:
        writer.writerow(row)
    writer.writerow((record_name, '', ''))
    zout.writestr(record_name, buf.getvalue().encode('utf-8'))

print('Built pure-Python wheel:', dst_whl, 'files:', len(records))
PYEOF

rm -rf "$TMP_WORK"
echo "[Aritsia Android] Pure-Python psd-tools wheel ready: ${PURE_WHEEL}"
