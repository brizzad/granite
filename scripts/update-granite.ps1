#Requires -Version 5.1
<#
.SYNOPSIS
    1-Command Granite Studio + Godot Granite Edition Installer & Auto-Updater for Windows.
    Works EVEN IF Granite or Godot won't launch!

.EXAMPLE
    # Install or update from anywhere in PowerShell (1 command):
    irm https://raw.githubusercontent.com/brizzad/granite/main/scripts/update-granite.ps1 | iex

    # Or after first install, from ANY terminal:
    granite-update
#>
[CmdletBinding()]
param(
    [string]$InstallDir = "",
    [string]$Version = "",
    [switch]$Force,
    [switch]$Relaunch,
    [switch]$SkipShortcuts
)

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Repo = "brizzad/granite"
$ApiUrl = if ($Version) {
    "https://api.github.com/repos/$Repo/releases/tags/$Version"
} else {
    "https://api.github.com/repos/$Repo/releases/latest"
}

Write-Host ""
Write-Host "====================================================================" -ForegroundColor Cyan
Write-Host "  Granite Studio & Godot Granite Edition — Windows Updater" -ForegroundColor Cyan
Write-Host "====================================================================" -ForegroundColor Cyan

# Determine target install directory:
# 1. Explicit -InstallDir
# 2. If running from inside an existing portable folder containing Granite.exe, update in-place!
# 3. Default standard per-user install dir: %LOCALAPPDATA%\Granite
if (-not $InstallDir) {
    $scriptDir = $null
    if ($MyInvocation.MyCommand.Path) {
        $scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
    }
    if ($scriptDir -and (Test-Path -LiteralPath (Join-Path $scriptDir "Granite.exe"))) {
        $InstallDir = $scriptDir
    } else {
        $InstallDir = Join-Path $env:LOCALAPPDATA "Granite"
    }
}

Write-Host "Target directory: $InstallDir" -ForegroundColor Gray

# Optional GitHub auth token (supports private repos & avoids API rate limits)
$GitHubToken = $env:GITHUB_TOKEN
if (-not $GitHubToken) {
    $ghAuthFile = Join-Path (Join-Path $env:APPDATA "granite") "github-auth.json"
    if (Test-Path -LiteralPath $ghAuthFile) {
        try {
            $parsed = Get-Content -LiteralPath $ghAuthFile -Raw | ConvertFrom-Json
            if ($parsed.token) { $GitHubToken = $parsed.token }
        } catch {}
    }
}
if (-not $GitHubToken -and (Get-Command gh -ErrorAction SilentlyContinue)) {
    try {
        $tok = (& gh auth token 2>$null)
        if ($tok) { $GitHubToken = $tok.Trim() }
    } catch {}
}

$Headers = @{
    "User-Agent" = "Granite-Updater/2.0"
    "Accept"     = "application/vnd.github+json"
}
if ($GitHubToken) {
    $Headers["Authorization"] = "Bearer $GitHubToken"
}

Write-Host "[1/5] Checking latest release on github.com/$Repo..." -ForegroundColor White
try {
    $release = Invoke-RestMethod -Uri $ApiUrl -Headers $Headers -TimeoutSec 30
} catch {
    Write-Host "[ERROR] Failed to query GitHub Releases ($ApiUrl): $_" -ForegroundColor Red
    if (-not $GitHubToken) {
        Write-Host "Tip: If $Repo is private, run 'gh auth login' or set `$env:GITHUB_TOKEN." -ForegroundColor Yellow
    }
    exit 1
}

$latestTag = [string]$release.tag_name
$versionFile = Join-Path $InstallDir "version.txt"
$currentTag = if (Test-Path -LiteralPath $versionFile) { (Get-Content -LiteralPath $versionFile -Raw).Trim() } else { "" }

Write-Host "  Installed: $(if ($currentTag) { $currentTag } else { '(not installed / legacy)' })" -ForegroundColor Gray
Write-Host "  Latest:    $latestTag" -ForegroundColor Green

if (-not $Force -and $currentTag -and ($currentTag -eq $latestTag) -and (Test-Path -LiteralPath (Join-Path $InstallDir "Granite.exe"))) {
    Write-Host ""
    Write-Host "You are already on the latest version ($latestTag)! Pass -Force to reinstall." -ForegroundColor Green
    if ($Relaunch) {
        Start-Process -FilePath (Join-Path $InstallDir "Granite.exe") -WorkingDirectory $InstallDir
    }
    exit 0
}

# Pick the best Windows asset (All-In-One preferred so BOTH Granite + Godot Granite stay in sync)
$assets = @($release.assets)
$asset = $assets | Where-Object { $_.name -match "All-In-One.*Windows.*\.zip$" } | Select-Object -First 1
if (-not $asset) {
    $asset = $assets | Where-Object { $_.name -match "Windows-Portable.*\.zip$" } | Select-Object -First 1
}
if (-not $asset) {
    $asset = $assets | Where-Object { $_.name -match "windows.*\.zip$" } | Select-Object -First 1
}
if (-not $asset) {
    Write-Host "[ERROR] No Windows .zip asset found in release $latestTag!" -ForegroundColor Red
    Write-Host "Available assets: $(($assets | ForEach-Object { $_.name }) -join ', ')" -ForegroundColor Yellow
    exit 1
}

$tempRoot = Join-Path ([IO.Path]::GetTempPath()) ("granite-update-" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $tempRoot -Force | Out-Null
$zipPath = Join-Path $tempRoot $asset.name
$extractDir = Join-Path $tempRoot "extracted"

try {
    $sizeMB = [Math]::Round($asset.size / 1MB, 1)
    Write-Host "[2/5] Downloading $($asset.name) ($sizeMB MB)..." -ForegroundColor White

    $dlHeaders = @{ "User-Agent" = "Granite-Updater/2.0" }
    $dlUrl = $asset.browser_download_url
    if ($GitHubToken) {
        # Use API asset URL with octet-stream for private repo support
        $dlUrl = $asset.url
        $dlHeaders["Authorization"] = "Bearer $GitHubToken"
        $dlHeaders["Accept"] = "application/octet-stream"
    }

    $ProgressPreference = "SilentlyContinue"
    Invoke-WebRequest -Uri $dlUrl -Headers $dlHeaders -OutFile $zipPath -UseBasicParsing -TimeoutSec 600
    $ProgressPreference = "Continue"

    Write-Host "[3/5] Extracting package..." -ForegroundColor White
    Expand-Archive -LiteralPath $zipPath -DestinationPath $extractDir -Force

    # Locate the payload root (may be wrapped in a single top-level folder inside the ZIP)
    $payloadDir = $extractDir
    if (-not (Test-Path -LiteralPath (Join-Path $payloadDir "Granite.exe"))) {
        $subDirs = Get-ChildItem -LiteralPath $extractDir -Directory
        foreach ($d in $subDirs) {
            if (Test-Path -LiteralPath (Join-Path $d.FullName "Granite.exe")) {
                $payloadDir = $d.FullName
                break
            }
        }
    }

    if (-not (Test-Path -LiteralPath (Join-Path $payloadDir "Granite.exe"))) {
        throw "Downloaded archive does not contain Granite.exe!"
    }

    Write-Host "[4/5] Stopping running Granite/Godot processes & installing to $InstallDir..." -ForegroundColor White
    foreach ($procName in @("Granite", "cc-switch", "Godot_v4.4-granite_mono_win64", "Godot_v4.4-granite_mono_win64_console")) {
        Get-Process -Name $procName -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Milliseconds 800

    New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null

    # Mirror payload into InstallDir (robocopy handles locked/deep node_modules cleanly on Windows)
    $rc = Start-Process -FilePath "robocopy.exe" -ArgumentList @(
        "`"$payloadDir`"",
        "`"$InstallDir`"",
        "/E", "/IS", "/IT", "/R:3", "/W:1", "/NFL", "/NDL", "/NJH", "/NJS", "/NP"
    ) -Wait -NoNewWindow -PassThru
    if ($rc.ExitCode -ge 8) {
        throw "robocopy failed with exit code $($rc.ExitCode)"
    }

    # Unblock all downloaded binaries & scripts so SmartScreen doesn't nag on every launch
    Get-ChildItem -LiteralPath $InstallDir -Recurse -File -ErrorAction SilentlyContinue |
        Unblock-File -ErrorAction SilentlyContinue

    Set-Content -LiteralPath $versionFile -Value $latestTag -Encoding UTF8

    Write-Host "[5/5] Registering 'granite-update' CLI command & shortcuts..." -ForegroundColor White
    $binDir = Join-Path $InstallDir "bin"
    New-Item -ItemType Directory -Path $binDir -Force | Out-Null

    $updaterScript = Join-Path $InstallDir "update-granite.ps1"
    if (-not (Test-Path -LiteralPath $updaterScript)) {
        try {
            Invoke-WebRequest -Uri "https://raw.githubusercontent.com/$Repo/main/scripts/update-granite.ps1" -Headers $Headers -OutFile $updaterScript -UseBasicParsing -TimeoutSec 30
        } catch {}
    }

    $cmdWrapper = @"
@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "$updaterScript" -InstallDir "$InstallDir" %*
"@
    Set-Content -LiteralPath (Join-Path $binDir "granite-update.cmd") -Value $cmdWrapper -Encoding ASCII

    # Add binDir to User PATH if not already present
    $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
    if (-not $userPath) { $userPath = "" }
    $pathParts = $userPath -split ';' | Where-Object { $_ }
    if ($pathParts -notcontains $binDir) {
        $newPath = (($pathParts + $binDir) -join ';')
        [Environment]::SetEnvironmentVariable("Path", $newPath, "User")
        $env:PATH = "$env:PATH;$binDir"
    }

    if (-not $SkipShortcuts) {
        try {
            $wsh = New-Object -ComObject WScript.Shell
            $desktop = [Environment]::GetFolderPath("Desktop")
            $startMenu = Join-Path ([Environment]::GetFolderPath("Programs")) "Granite Studio"
            New-Item -ItemType Directory -Path $startMenu -Force | Out-Null

            foreach ($dir in @($desktop, $startMenu)) {
                $sc1 = $wsh.CreateShortcut((Join-Path $dir "Granite Studio.lnk"))
                $sc1.TargetPath = Join-Path $InstallDir "Launch Granite.bat"
                $sc1.WorkingDirectory = $InstallDir
                $sc1.IconLocation = (Join-Path $InstallDir "Granite.exe") + ",0"
                $sc1.Save()

                $godotBat = Join-Path $InstallDir "Launch Godot Granite.bat"
                $godotExe = Join-Path $InstallDir "godot-granite\Godot_v4.4-granite_mono_win64.exe"
                if (Test-Path -LiteralPath $godotBat) {
                    $sc2 = $wsh.CreateShortcut((Join-Path $dir "Godot Granite Edition.lnk"))
                    $sc2.TargetPath = $godotBat
                    $sc2.WorkingDirectory = $InstallDir
                    if (Test-Path -LiteralPath $godotExe) { $sc2.IconLocation = "$godotExe,0" }
                    $sc2.Save()
                }
            }
        } catch {
            Write-Host "  (Shortcut creation skipped: $_)" -ForegroundColor Yellow
        }
    }

    Write-Host ""
    Write-Host "====================================================================" -ForegroundColor Green
    Write-Host "  SUCCESS! Granite Studio & Godot Granite updated to $latestTag" -ForegroundColor Green
    Write-Host "  Install Dir:     $InstallDir" -ForegroundColor Gray
    Write-Host "  Terminal Update: granite-update" -ForegroundColor Cyan
    Write-Host "====================================================================" -ForegroundColor Green
    Write-Host ""

    if ($Relaunch) {
        Write-Host "Relaunching Granite Studio..." -ForegroundColor Cyan
        Start-Process -FilePath (Join-Path $InstallDir "Granite.exe") -WorkingDirectory $InstallDir
    }
} finally {
    Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
}
