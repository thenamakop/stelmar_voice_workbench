# Writes the Queue screen screenshots of the 6a fixes (1536x864, mock bridge) to docs/evidence/phase-6/screenshots.
# The files are produced by the Playwright specs; nobody edits them. Run it with the build lock held (the specs build
# the app with vite) and not while a gate runs.
#   pwsh scripts\phase6a-queue-screenshots.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$out = Join-Path $root 'docs\evidence\phase-6\screenshots'
New-Item -ItemType Directory -Force -Path $out | Out-Null
$env:WB_SCREENSHOT_DIR = $out
Push-Location $root
try {
    pnpm playwright test e2e/queue.spec.ts --grep 'Queue screen'
    if ($LASTEXITCODE -ne 0) { throw "playwright exited with $LASTEXITCODE" }
} finally {
    Pop-Location
    Remove-Item Env:\WB_SCREENSHOT_DIR -ErrorAction SilentlyContinue
}
Get-ChildItem $out -Filter queue-*.png | Select-Object Name, Length
