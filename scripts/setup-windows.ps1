# Granite Windows Setup Script
# Installs prerequisites for vibecoding our Godot 4 game with OpenCode + NVIDIA GLM-5.3-Flash.
# Run in PowerShell:
#   Set-ExecutionPolicy -Scope Process Bypass
#   .\scripts\setup-windows.ps1

$ErrorActionPreference = "Stop"

Write-Host ""
Write-Host "=== Granite Game Studio — Windows Setup ===" -ForegroundColor Cyan
Write-Host ""

function Ensure-WingetPackage {
    param(
        [string]$Id,
        [string]$Name,
        [string]$CheckCmd
    )
    if ($CheckCmd -and (Get-Command $CheckCmd -ErrorAction SilentlyContinue)) {
        Write-Host "[OK] $Name is already installed." -ForegroundColor Green
        return
    }
    Write-Host "[..] Installing $Name ($Id)..." -ForegroundColor Yellow
    winget install --id $Id -e --accept-package-agreements --accept-source-agreements
}

if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
    Write-Host "winget not found. Please install App Installer from the Microsoft Store first." -ForegroundColor Red
    exit 1
}

Ensure-WingetPackage -Id "Git.Git" -Name "Git" -CheckCmd "git"
Ensure-WingetPackage -Id "OpenJS.NodeJS.LTS" -Name "Node.js LTS" -CheckCmd "node"
Ensure-WingetPackage -Id "Python.Python.3.12" -Name "Python 3.12" -CheckCmd "python"
Ensure-WingetPackage -Id "astral-sh.uv" -Name "uv (uvx)" -CheckCmd "uvx"
Ensure-WingetPackage -Id "GodotEngine.GodotEngine" -Name "Godot 4" -CheckCmd "godot"

# Refresh PATH in this session
$env:Path = [System.Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path", "User")

# Install OpenCode CLI globally via npm
if (Get-Command opencode -ErrorAction SilentlyContinue) {
    Write-Host "[OK] OpenCode CLI is already installed." -ForegroundColor Green
} else {
    Write-Host "[..] Installing OpenCode CLI..." -ForegroundColor Yellow
    npm install -g opencode-ai
}

Write-Host ""
Write-Host "=== Setup Complete! ===" -ForegroundColor Green
Write-Host "Next steps:" -ForegroundColor Cyan
Write-Host "  1. Close and reopen your terminal (or restart Granite) so PATH updates apply."
Write-Host "  2. Launch Granite and click 'Setup NVIDIA Key' to paste your nvapi-... key."
Write-Host "  3. Start vibecoding our Godot game together!"
Write-Host ""
