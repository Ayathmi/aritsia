param(
  [string]$Version = '1.27.0'
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$py = Join-Path $root 'tmp\android-build-python\python\python.exe'
if (-not (Test-Path $py)) {
  & (Join-Path $PSScriptRoot 'prepare-android-python.ps1')
}

$wheelOutDir = Join-Path $root 'tmp\android-wheels'
New-Item -ItemType Directory -Force -Path $wheelOutDir | Out-Null
$pureWheel = Join-Path $wheelOutDir "psd_tools-$Version-py3-none-any.whl"

if (Test-Path $pureWheel) {
  Write-Host "[Aritsia Android] Pure-Python wheel already ready: $pureWheel"
  exit 0
}

$tmpWork = Join-Path $root 'tmp\psd-wheel-repack'
if (Test-Path $tmpWork) { Remove-Item -Recurse -Force $tmpWork }
New-Item -ItemType Directory -Force -Path $tmpWork | Out-Null

Write-Host "[Aritsia Android] Downloading official psd-tools==$Version wheel..."
& $py -m pip download --no-deps "psd-tools==$Version" -d $tmpWork
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$srcWheel = Get-ChildItem $tmpWork -Filter 'psd_tools-*.whl' | Select-Object -First 1
if (-not $srcWheel) {
  throw "Failed to locate downloaded psd-tools wheel in $tmpWork"
}

$repackScript = @"
import base64
import csv
import hashlib
import io
import os
import zipfile

src_whl = r'$($srcWheel.FullName)'
dst_whl = r'$pureWheel'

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
        record_name = f'psd_tools-$Version.dist-info/RECORD'

    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator='\n')
    for row in records:
        writer.writerow(row)
    writer.writerow((record_name, '', ''))
    zout.writestr(record_name, buf.getvalue().encode('utf-8'))

print('Built pure-Python wheel:', dst_whl, 'files:', len(records))
"@

& $py -c $repackScript
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Remove-Item -Recurse -Force $tmpWork -ErrorAction SilentlyContinue
Write-Host "[Aritsia Android] Pure-Python psd-tools wheel ready: $pureWheel"
