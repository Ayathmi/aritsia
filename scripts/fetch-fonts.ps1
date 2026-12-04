$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent $PSScriptRoot
$FontDest = Join-Path $RootDir "src\renderer\assets\fonts"
$NotoSrc = "d:\DevOpus\Gits\aritsia-docs\fonts"

New-Item -ItemType Directory -Force -Path $FontDest | Out-Null

# 1. Copy Noto Sans CJK OTF fonts from aritsia-docs/fonts with clean ASCII filenames
$NotoMap = @{
    "谷歌版思源黑体-Thin.otf"    = "NotoSansCJK-Thin.otf"
    "谷歌版思源黑体-Light.otf"   = "NotoSansCJK-Light.otf"
    "谷歌版思源黑体-Regular.otf" = "NotoSansCJK-Regular.otf"
    "谷歌版思源黑体-Medium.otf"  = "NotoSansCJK-Medium.otf"
    "谷歌版思源黑体-Bold.otf"    = "NotoSansCJK-Bold.otf"
    "谷歌版思源黑体-Black.otf"   = "NotoSansCJK-Black.otf"
}

foreach ($srcName in $NotoMap.Keys) {
    $srcPath = Join-Path $NotoSrc $srcName
    $dstPath = Join-Path $FontDest $NotoMap[$srcName]
    if ((Test-Path $srcPath) -and (-not (Test-Path $dstPath))) {
        Copy-Item -Path $srcPath -Destination $dstPath -Force
        Write-Host "[Fonts] Copied $($NotoMap[$srcName])"
    }
}

# 2. Fetch official open-source Google Sans (latin woff2) from Google Fonts CSS2
$CssUrl = "https://fonts.googleapis.com/css2?family=Google+Sans:wght@400;500;600;700&display=swap"
$TmpCss = Join-Path $RootDir "tmp\google-sans.css"
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $TmpCss) | Out-Null

# Use a modern Chrome UA so Google Fonts serves woff2 variable/static fonts
curl.exe -fsSL -A "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36" $CssUrl -o $TmpCss
if ($LASTEXITCODE -eq 0 -and (Test-Path $TmpCss)) {
    $cssContent = Get-Content -Raw -Path $TmpCss
    # Extract the latin block's woff2 URL(s)
    $blocks = $cssContent -split '/\*\s*'
    $downloaded = 0
    foreach ($block in $blocks) {
        if ($block -match '^latin\s*\*/') {
            $weightMatch = [regex]::Match($block, 'font-weight:\s*([0-9\s]+);')
            $urlMatch = [regex]::Match($block, 'url\((https://[^)]+\.woff2)\)')
            if ($urlMatch.Success) {
                $w = if ($weightMatch.Success) { ($weightMatch.Groups[1].Value -replace '\s+', '-') } else { "400-700" }
                $outFile = Join-Path $FontDest "GoogleSans-Latin-$w.woff2"
                if (-not (Test-Path $outFile)) {
                    curl.exe -fsSL $urlMatch.Groups[1].Value -o $outFile
                    Write-Host "[Fonts] Downloaded GoogleSans-Latin-$w.woff2"
                }
                $downloaded++
            }
        }
    }
    Write-Host "[Fonts] Google Sans latin blocks processed: $downloaded"
} else {
    Write-Warning "[Fonts] Could not fetch Google Sans CSS from Google Fonts."
}

# Also copy/list what fonts we now have
Get-ChildItem -Path $FontDest | Select-Object Name, Length
