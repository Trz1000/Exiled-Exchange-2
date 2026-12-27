param(
  [switch]$SkipSync,
  [switch]$SkipTests,
  [switch]$Package
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $repoRoot

if (-not $SkipSync) {
  Write-Host '=== Fetching upstream/master and rebasing main ===' -ForegroundColor Cyan
  git fetch upstream master
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  git checkout main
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
  # client-log.test.ts is CRLF/UTC-sensitive on Windows; full suite runs on Linux CI
  npx vitest run --exclude specs/web/client-log.test.ts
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
    # Leading 0 sorts below numeric -fork.<N> releases in SemVer so local builds auto-update to CI releases
    $forkVer = "$upstreamVer-fork.0.local"
    $updated = $origPkg -replace '"version"\s*:\s*"[^"]+"', "`"version`": `"$forkVer`""
    Set-Content -Path $pkgPath -Value $updated -NoNewline
    npx electron-builder build --config electron-builder-fork.yml --win --publish never
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    Write-Host "Packaged artifacts in $repoRoot\main\dist" -ForegroundColor Green
  } finally {
    Set-Content -Path $pkgPath -Value $origPkg -NoNewline
  }
}
