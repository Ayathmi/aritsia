param(
  [ValidateSet('debug', 'release')]
  [string]$Variant = 'debug',
  [switch]$AllAbis
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$androidDir = Join-Path $root 'android'

# 1. Ensure standalone Python 3.13 build interpreter & pure-Python psd-tools wheel exist
$pyExe = Join-Path $root 'tmp\android-build-python\python\python.exe'
if (-not (Test-Path $pyExe)) {
  Write-Host '[Aritsia Android] Preparing isolated Python 3.13 build runtime...'
  & (Join-Path $PSScriptRoot 'prepare-android-python.ps1')
}
$psdWheel = Join-Path $root 'tmp\android-wheels\psd_tools-1.27.0-py3-none-any.whl'
if (-not (Test-Path $psdWheel)) {
  Write-Host '[Aritsia Android] Preparing pure-Python psd-tools 1.27.0 wheel...'
  & (Join-Path $PSScriptRoot 'prepare-android-psd-tools.ps1')
}

# 2. Build lightweight Android web assets (excludes 94MB desktop Noto CJK OTF fonts)
Write-Host '[Aritsia Android] Building lightweight web bundle...'
Push-Location $root
pnpm run build:android:web
if ($LASTEXITCODE -ne 0) { Pop-Location; exit $LASTEXITCODE }
Pop-Location

# 3. Resolve JDK 17 (Gradle 8.x + AGP 8.7 requires JDK 17 or 21, not JDK 25)
$jdk17Candidates = @(
  'C:\Program Files\Microsoft\jdk-17.0.19.10-hotspot',
  'C:\Program Files\Android\Android Studio\jbr'
)
foreach ($c in $jdk17Candidates) {
  if (Test-Path (Join-Path $c 'bin\java.exe')) {
    $env:JAVA_HOME = $c
    break
  }
}
if (-not $env:JAVA_HOME) {
  $found = Get-ChildItem 'C:\Program Files\Microsoft\jdk-17*' -Directory -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($found) { $env:JAVA_HOME = $found.FullName }
}
$env:PATH = "$env:JAVA_HOME\bin;$env:PATH"

if (-not $env:ANDROID_HOME) {
  $defaultSdk = Join-Path $env:LOCALAPPDATA 'Android\Sdk'
  if (Test-Path $defaultSdk) { $env:ANDROID_HOME = $defaultSdk }
}

Write-Host "[Aritsia Android] JAVA_HOME = $env:JAVA_HOME"
Write-Host "[Aritsia Android] ANDROID_HOME = $env:ANDROID_HOME"

$task = if ($Variant -eq 'release') { 'assembleRelease' } else { 'assembleDebug' }
$gradleArgs = @($task, '--no-daemon')
if ($AllAbis) { $gradleArgs += '-Pabi=all' }

Push-Location $androidDir
& .\gradlew.bat @gradleArgs
$code = $LASTEXITCODE
Pop-Location
exit $code
