param(
  [switch]$SkipSync,
  [switch]$SkipTests,
  [switch]$Package
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $repoRoot

if (-not $SkipSync) {
  Write-Host '=== Fetching upstream/master and rebasing custom ===' -ForegroundColor Cyan
  git fetch upstream master
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  git checkout custom
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  git rebase upstream/master
  if ($LASTEXITCODE -ne 0) {
    Write-Error 'Rebase hit conflicts. Resolve conflicts then run: git rebase --continue'
    exit $LASTEXITCODE
  }
}

Write-Host '=== Building renderer ===' -ForegroundColor Cyan
Set-Location "$repoRoot\renderer"
npm run check-types
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm run lint
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
if (-not $SkipTests) {
  npx vitest run specs/Parser/ specs/web/price-check/ specs/data/
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
npm run build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host '=== Building main ===' -ForegroundColor Cyan
Set-Location "$repoRoot\main"
npm run check-types
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm run build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

if ($Package) {
  Write-Host '=== Packaging Windows fork installer ===' -ForegroundColor Cyan
  $pkgPath = "$repoRoot\main\package.json"
  $origPkg = Get-Content -Raw $pkgPath
  try {
    $upstreamVer = (ConvertFrom-Json $origPkg).version
    $forkVer = "$upstreamVer-fork.local"
    $updated = $origPkg -replace '"version"\s*:\s*"[^"]+"', "`"version`": `"$forkVer`""
    Set-Content -Path $pkgPath -Value $updated -NoNewline
    npx electron-builder build --config electron-builder-fork.yml --win --publish never
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    Write-Host "Packaged artifacts in $repoRoot\main\dist" -ForegroundColor Green
  } finally {
    Set-Content -Path $pkgPath -Value $origPkg -NoNewline
  }
}
