#!/usr/bin/env bash
set -euo pipefail

# Prepares an offline, relocatable Python 3.12 runtime for Linux (x86_64 or aarch64)
# with Pillow, psd-tools, numpy, scipy, aggdraw, and Office document libs pre-installed
# into resources/python-runtime-linux.tar.gz.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
ARCH="${1:-$(uname -m)}"

if [[ "$ARCH" == "arm64" || "$ARCH" == "aarch64" ]]; then
  PBS_ARCH="aarch64-unknown-linux-gnu"
else
  PBS_ARCH="x86_64-unknown-linux-gnu"
fi

PY_TAG="20250409"
PY_VER="3.12.10"
ARCHIVE_NAME="cpython-${PY_VER}+${PY_TAG}-${PBS_ARCH}-install_only_stripped.tar.gz"
DOWNLOAD_URL="https://github.com/astral-sh/python-build-standalone/releases/download/${PY_TAG}/${ARCHIVE_NAME}"

WORK_DIR="${PROJECT_ROOT}/build/linux-python-stage"
OUT_ARCHIVE="${PROJECT_ROOT}/resources/python-runtime-linux.tar.gz"

echo "[Aritsia] Preparing offline Linux Python ${PY_VER} (${PBS_ARCH})..."
rm -rf "$WORK_DIR"
mkdir -p "$WORK_DIR" "${PROJECT_ROOT}/resources"

curl -fsSL "$DOWNLOAD_URL" -o "${WORK_DIR}/${ARCHIVE_NAME}"
tar -xzf "${WORK_DIR}/${ARCHIVE_NAME}" -C "$WORK_DIR"

PY_BIN="${WORK_DIR}/python/bin/python3"
chmod +x "$PY_BIN"

echo "[Aritsia] Installing Pillow, psd-tools, numpy, scipy, aggdraw & Office libs..."
"$PY_BIN" -m pip install --no-cache-dir --upgrade pip
"$PY_BIN" -m pip install --no-cache-dir pillow psd-tools numpy scipy aggdraw python-docx openpyxl python-pptx xlrd olefile pypdf==6.20.0

echo "[Aritsia] Verifying Linux Python imports..."
"$PY_BIN" -c "import sys, PIL, numpy, scipy, aggdraw, psd_tools, docx, openpyxl, pptx, xlrd, olefile, pypdf; print('Python:', sys.version); print('Pillow:', PIL.__version__, 'docx:', docx.__version__, 'openpyxl:', openpyxl.__version__, 'pptx:', pptx.__version__, 'pypdf:', pypdf.__version__)"

echo "[Aritsia] Packing ${OUT_ARCHIVE}..."
rm -rf "${PROJECT_ROOT}/python-runtime"
mv "${WORK_DIR}/python" "${PROJECT_ROOT}/python-runtime"
tar -czf "$OUT_ARCHIVE" -C "${PROJECT_ROOT}/python-runtime" .
rm -rf "$WORK_DIR"

echo "[Aritsia] Ready: ${OUT_ARCHIVE}"
