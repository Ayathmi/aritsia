param(
    [string]$PythonVersion = "3.13.3",
    [string]$Tag = "20250409",
    [switch]$Force
)

$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent $PSScriptRoot
$TargetDir = Join-Path $RootDir "tmp\android-build-python"
$CacheDir = Join-Path $RootDir "tmp\python-build-cache"
$PyExe = Join-Path $TargetDir "python\python.exe"

New-Item -ItemType Directory -Force -Path $CacheDir | Out-Null

if ((-not $Force) -and (Test-Path $PyExe)) {
    & $PyExe --version
    Write-Host "[Aritsia Android] buildPython already ready at $PyExe"
    exit 0
}

$ArchiveName = "cpython-$PythonVersion+$Tag-x86_64-pc-windows-msvc-install_only_stripped.tar.gz"
$Url = "https://github.com/astral-sh/python-build-standalone/releases/download/$Tag/$ArchiveName"
$ArchivePath = Join-Path $CacheDir $ArchiveName

if (-not (Test-Path $ArchivePath)) {
    Write-Host "[Aritsia Android] Downloading standalone buildPython $PythonVersion..."
    curl.exe -fL --retry 3 $Url -o $ArchivePath
    if ($LASTEXITCODE -ne 0) { throw "Failed to download $Url" }
}

if (Test-Path $TargetDir) {
    Remove-Item -Recurse -Force $TargetDir
}
New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null

Write-Host "[Aritsia Android] Extracting $ArchiveName -> $TargetDir ..."
tar.exe -xzf $ArchivePath -C $TargetDir
if ($LASTEXITCODE -ne 0) { throw "Failed to extract $ArchivePath" }

if (-not (Test-Path $PyExe)) {
    throw "Expected python.exe not found at $PyExe"
}

& $PyExe --version
& $PyExe -m pip --version
Write-Host "[Aritsia Android] buildPython ready: $PyExe"
