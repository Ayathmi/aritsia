param(
    [string]$PythonVersion = "3.12.10",
    [switch]$Force
)

$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent $PSScriptRoot
$RuntimeDir = Join-Path $RootDir "python-runtime"
$ResourcesDir = Join-Path $RootDir "resources"
$ArchivePath = Join-Path $ResourcesDir "python-runtime.zip"
$CacheDir = Join-Path $RootDir "tmp\python-build-cache"

New-Item -ItemType Directory -Force -Path $ResourcesDir | Out-Null
New-Item -ItemType Directory -Force -Path $CacheDir | Out-Null

$PythonExe = Join-Path $RuntimeDir "python.exe"
$ReadyMarker = Join-Path $RuntimeDir ".aritsia-ready-office-pdf"
$OfficePdfVersion = "6.20.0"
$ExpectedRuntimeMarker = "python=$PythonVersion;pypdf=$OfficePdfVersion"
$PdfModulePath = "Lib/site-packages/pypdf/__init__.py"

function Test-OfficePdfArchive {
    if (-not (Test-Path -LiteralPath $ArchivePath -PathType Leaf)) { return $false }
    tar.exe -tf $ArchivePath $PdfModulePath 2>$null | Out-Null
    return $LASTEXITCODE -eq 0
}

if ((-not $Force) -and (Test-Path -LiteralPath $ReadyMarker -PathType Leaf) -and
    (Test-Path -LiteralPath (Join-Path $RuntimeDir $PdfModulePath) -PathType Leaf) -and
    (([string](Get-Content -LiteralPath $ReadyMarker -Raw)).Trim() -eq $ExpectedRuntimeMarker) -and
    (Test-OfficePdfArchive)) {
    Write-Host "[Aritsia] Offline Python $PythonVersion runtime and archive already prepared."
    exit 0
}

if (Test-Path $RuntimeDir) {
    Remove-Item -Recurse -Force $RuntimeDir
}
New-Item -ItemType Directory -Force -Path $RuntimeDir | Out-Null

$EmbedZipName = "python-$PythonVersion-embed-amd64.zip"
$EmbedZipUrl = "https://www.python.org/ftp/python/$PythonVersion/$EmbedZipName"
$EmbedZipPath = Join-Path $CacheDir $EmbedZipName

if (-not (Test-Path $EmbedZipPath)) {
    Write-Host "[Aritsia] Downloading official Windows embeddable Python $PythonVersion..."
    curl.exe -fL --retry 3 $EmbedZipUrl -o $EmbedZipPath
    if ($LASTEXITCODE -ne 0) { throw "Failed to download $EmbedZipUrl" }
}

Write-Host "[Aritsia] Extracting embeddable Python to $RuntimeDir..."
tar.exe -xf $EmbedZipPath -C $RuntimeDir
if ($LASTEXITCODE -ne 0) { throw "Failed to extract $EmbedZipPath" }

# Enable site-packages & local python scripts path in python3XX._pth
$PthFile = Get-ChildItem -Path $RuntimeDir -Filter "python*._pth" | Select-Object -First 1
if (-not $PthFile) { throw "Could not locate ._pth file in $RuntimeDir" }

$PthLines = Get-Content -Path $PthFile.FullName
$NewPth = @()
foreach ($line in $PthLines) {
    if ($line -match '^\s*#\s*import\s+site') {
        $NewPth += "Lib\site-packages"
        $NewPth += "import site"
    } else {
        $NewPth += $line
    }
}
Set-Content -Path $PthFile.FullName -Value $NewPth -Encoding ASCII

$SitePackages = Join-Path $RuntimeDir "Lib\site-packages"
New-Item -ItemType Directory -Force -Path $SitePackages | Out-Null

# Install required Python packages offline-ready into Lib\site-packages using uv (fast & clean, no pip bloat needed)
Write-Host "[Aritsia] Installing Python image & PSD dependencies into embedded runtime..."
$Requirements = @(
    "Pillow>=11.0.0",
    "numpy>=2.0.0",
    "scipy>=1.14.0",
    "aggdraw>=1.3.19",
    "psd-tools>=1.10.0",
    "python-docx>=1.1.2",
    "openpyxl>=3.1.5",
    "python-pptx>=1.0.2",
    "xlrd>=2.0.1",
    "olefile>=0.47",
    "pypdf==$OfficePdfVersion"
)

$UvExe = (Get-Command uv -ErrorAction SilentlyContinue)
if ($UvExe) {
    & uv pip install --python $PythonExe --target $SitePackages --only-binary :all: @Requirements
    if ($LASTEXITCODE -ne 0) {
        Write-Host "[Aritsia] Retrying without --only-binary..."
        & uv pip install --python $PythonExe --target $SitePackages @Requirements
        if ($LASTEXITCODE -ne 0) { throw "uv pip install failed" }
    }
} else {
    $GetPipPath = Join-Path $CacheDir "get-pip.py"
    if (-not (Test-Path $GetPipPath)) {
        curl.exe -fL --retry 3 https://bootstrap.pypa.io/get-pip.py -o $GetPipPath
    }
    & $PythonExe $GetPipPath --no-warn-script-location
    & $PythonExe -m pip install --target $SitePackages --no-warn-script-location @Requirements
    if ($LASTEXITCODE -ne 0) { throw "pip install failed" }
}

# Prune unnecessary __pycache__ / test bloat to keep installer lean
Get-ChildItem -Path $SitePackages -Recurse -Directory -Include "__pycache__","tests","test" -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -notmatch 'scipy\\.*\\tests' -or $_.Name -eq '__pycache__' -or $_.Name -eq 'tests' } |
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue

# Verify imports cleanly inside the isolated embeddable runtime
Write-Host "[Aritsia] Verifying embedded Python imports..."
& $PythonExe -c "import sys, PIL, numpy, scipy, aggdraw, psd_tools, docx, openpyxl, pptx, xlrd, olefile, pypdf; print('Python:', sys.version); print('Pillow:', PIL.__version__, 'psd-tools:', psd_tools.__version__, 'docx:', docx.__version__, 'openpyxl:', openpyxl.__version__, 'pptx:', pptx.__version__, 'pypdf:', pypdf.__version__)"
if ($LASTEXITCODE -ne 0) { throw "Embedded Python verification failed!" }

# Pack offline archive for electron-builder extraResources & installer extraction
if (Test-Path $ArchivePath) { Remove-Item -Force $ArchivePath }
Write-Host "[Aritsia] Packing offline archive -> $ArchivePath ..."
Push-Location $RuntimeDir
try {
    tar.exe -a -c -f $ArchivePath *
    if ($LASTEXITCODE -ne 0) { throw "Failed to pack python-runtime.zip" }
} finally {
    Pop-Location
}

$SizeMB = [Math]::Round((Get-Item $ArchivePath).Length / 1MB, 2)
if (-not (Test-OfficePdfArchive)) { throw "Bundled archive is missing the PDF editing dependency." }
Set-Content -Path $ReadyMarker -Value $ExpectedRuntimeMarker -Encoding UTF8
Write-Host "[Aritsia] Done! Offline Python archive ready ($SizeMB MB) at $ArchivePath"
