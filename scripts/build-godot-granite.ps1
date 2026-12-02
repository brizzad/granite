$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $PSScriptRoot
$GodotDir = Join-Path $RootDir "godot-granite"

if (-not (Test-Path $GodotDir)) {
    Write-Error "godot-granite directory not found at $GodotDir"
}

if (-not (Get-Command scons -ErrorAction SilentlyContinue)) {
    Write-Error "SCons is required. Install with: pip install scons"
}

Write-Host "Building Godot 4.4 Granite Edition (Windows editor)..." -ForegroundColor Cyan
Push-Location $GodotDir
try {
    scons platform=windows target=editor -j $env:NUMBER_OF_PROCESSORS
    Write-Host "Done! Binary is in $GodotDir\bin\" -ForegroundColor Green
} finally {
    Pop-Location
}
