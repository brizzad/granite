#Requires -Version 5.1
<#
.SYNOPSIS
    Bulletproof Windows launcher for Granite Studio.
    Invoked by "Launch Granite.bat" so cmd.exe never trips on parentheses or PATH characters.
#>
[CmdletBinding()]
param(
    [switch]$SkipPrereqs
)

$ErrorActionPreference = "Continue"
$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location -LiteralPath $RootDir

$GraniteExe = Join-Path $RootDir "Granite.exe"
if (-not (Test-Path -LiteralPath $GraniteExe)) {
    Write-Host ""
    Write-Host "[ERROR] Granite.exe was not found next to this script!" -ForegroundColor Red
    Write-Host "If you opened this from inside a ZIP preview, right-click the .zip -> Extract All..." -ForegroundColor Yellow
    Write-Host "Or run the 1-command installer/updater in PowerShell:" -ForegroundColor Cyan
    Write-Host "  irm https://raw.githubusercontent.com/brizzad/granite/main/scripts/update-granite.ps1 | iex" -ForegroundColor White
    Write-Host ""
    exit 1
}

function Refresh-SessionPath {
    $machinePath = [Environment]::GetEnvironmentVariable("Path", "Machine")
    $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
    $combined = @($machinePath, $userPath) | Where-Object { $_ } | ForEach-Object { $_.TrimEnd(';') }
    if ($combined.Count -gt 0) {
        $env:PATH = ($combined -join ';')
    }
}

function Find-RealPython {
    # Inspect candidate binaries BEFORE executing so Windows 11's Microsoft Store alias never pops up
    foreach ($cmdName in @("python", "python3")) {
        $cmds = Get-Command $cmdName -All -CommandType Application -ErrorAction SilentlyContinue
        foreach ($cmd in $cmds) {
            $src = $cmd.Source
            if ($src -and ($src -notmatch "WindowsApps") -and (Test-Path -LiteralPath $src)) {
                try {
                    $out = (& $src -c "import sys; print(sys.executable)" 2>$null) | Select-Object -First 1
                    if ($out -and ($out -notmatch "WindowsApps") -and (Test-Path -LiteralPath $out.Trim())) {
                        return $out.Trim()
                    }
                } catch {}
            }
        }
    }
    $pyCmd = Get-Command py -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($pyCmd -and $pyCmd.Source -and ($pyCmd.Source -notmatch "WindowsApps")) {
        try {
            $out = (& $pyCmd.Source -3 -c "import sys; print(sys.executable)" 2>$null) | Select-Object -First 1
            if ($out -and ($out -notmatch "WindowsApps") -and (Test-Path -LiteralPath $out.Trim())) {
                return $out.Trim()
            }
        } catch {}
    }
    return $null
}

function Test-WebView2Installed {
    $keys = @(
        "HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
        "HKLM:\SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
        "HKCU:\Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
    )
    foreach ($k in $keys) {
        try {
            $pv = (Get-ItemProperty -Path $k -Name pv -ErrorAction Stop).pv
            if ($pv -and $pv -ne "0.0.0.0") { return $true }
        } catch {}
    }
    return $false
}

$installedAny = $false
if (-not $SkipPrereqs) {
    $missing = New-Object System.Collections.Generic.List[string]

    if (-not (Get-Command git -ErrorAction SilentlyContinue)) { $missing.Add("Git.Git") }
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) { $missing.Add("OpenJS.NodeJS.LTS") }
    $realPy = Find-RealPython
    if (-not $realPy) { $missing.Add("Python.Python.3.12") }

    $hasDotnet8 = $false
    if (Get-Command dotnet -ErrorAction SilentlyContinue) {
        try {
            $sdks = & dotnet --list-sdks 2>$null
            if ($sdks -match "^(8|9|10)\.") { $hasDotnet8 = $true }
        } catch {}
    }
    if (-not $hasDotnet8) { $missing.Add("Microsoft.DotNet.SDK.8") }
    if (-not (Get-Command uvx -ErrorAction SilentlyContinue)) { $missing.Add("astral-sh.uv") }
    if (-not (Test-WebView2Installed)) { $missing.Add("Microsoft.EdgeWebView2Runtime") }

    if ($missing.Count -gt 0) {
        Write-Host ""
        Write-Host "====================================================================" -ForegroundColor Cyan
        Write-Host "  [Granite First-Time Setup] Installing missing prerequisites:" -ForegroundColor Cyan
        Write-Host "  $($missing -join ', ')" -ForegroundColor Yellow
        Write-Host "====================================================================" -ForegroundColor Cyan
        Write-Host ""
        if (Get-Command winget -ErrorAction SilentlyContinue) {
            foreach ($pkg in $missing) {
                Write-Host "Installing $pkg via winget..." -ForegroundColor Gray
                & winget install --id $pkg -e --accept-source-agreements --accept-package-agreements
                if ($LASTEXITCODE -eq 0) {
                    $installedAny = $true
                } else {
                    Write-Host "  [WARNING] winget install $pkg exited with code $LASTEXITCODE" -ForegroundColor Yellow
                }
            }
            Write-Host "[Granite] Refreshing PATH..." -ForegroundColor Gray
            Refresh-SessionPath
        } else {
            Write-Host "[WARNING] winget is not available. Some features may need manual install." -ForegroundColor Yellow
        }
    }
}

# Enable Git LFS silently if git is present
if (Get-Command git -ErrorAction SilentlyContinue) {
    & git lfs install 2>$null | Out-Null
}

# Ensure OpenCode CLI is installed automatically so teammates can connect & prompt immediately
if (-not (Get-Command opencode -ErrorAction SilentlyContinue)) {
    if (Get-Command npm -ErrorAction SilentlyContinue) {
        Write-Host "[Granite] Installing OpenCode CLI (opencode-ai)..." -ForegroundColor Cyan
        & npm install -g opencode-ai 2>$null
        if ($LASTEXITCODE -eq 0) {
            Refresh-SessionPath
        } else {
            Write-Host "  [WARNING] OpenCode CLI install skipped (npm exit $LASTEXITCODE)." -ForegroundColor Yellow
        }
    }
}

# Export exact real Python & bundled Godot Granite paths for MCPs
$realPy = Find-RealPython
if ($realPy) {
    $env:GRANITE_PYTHON = $realPy
}

$GodotExe = Join-Path $RootDir "godot-granite\Godot_v4.4-granite_mono_win64.exe"
if (Test-Path -LiteralPath $GodotExe) {
    $env:GRANITE_GODOT_PATH = $GodotExe
}

Write-Host "[Granite] Launching Granite Studio..." -ForegroundColor Green
try {
    $proc = Start-Process -FilePath $GraniteExe -WorkingDirectory $RootDir -PassThru
    $null = $proc.Handle
    Start-Sleep -Milliseconds 1200
    if ($proc.HasExited -and $null -ne $proc.ExitCode -and $proc.ExitCode -ne 0) {
        Write-Host ""
        Write-Host "[ERROR] Granite.exe exited immediately with code $($proc.ExitCode)." -ForegroundColor Red
        Write-Host "Try running the 1-command updater to repair your install:" -ForegroundColor Yellow
        Write-Host "  granite-update" -ForegroundColor White
        Write-Host "  or: irm https://raw.githubusercontent.com/brizzad/granite/main/scripts/update-granite.ps1 | iex" -ForegroundColor White
        exit 1
    }
} catch {
    Write-Host "[ERROR] Failed to start Granite.exe: $_" -ForegroundColor Red
    exit 1
}

if ($installedAny) {
    Write-Host ""
    Write-Host "[Granite] Prerequisites installed and Granite has launched!" -ForegroundColor Green
    Write-Host "NOTE: Reopen any open terminals/IDEs so they pick up the new PATH." -ForegroundColor Yellow
    Start-Sleep -Seconds 4
}
exit 0
