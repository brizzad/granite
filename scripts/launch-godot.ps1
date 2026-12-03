#Requires -Version 5.1
<#
.SYNOPSIS
    Bulletproof Windows launcher for Godot 4.4 C# (Granite Edition).
    - Zero cmd.exe parenthesis/escaping bugs
    - Checks GodotSharp & .NET 8 SDK
    - Auto-opens Documents\OurGame\project.godot if present
    - Detects immediate startup crash (e.g. Vulkan driver issue) and retries with OpenGL3 or shows console output
#>
[CmdletBinding()]
param(
    [string]$ProjectPath = "",
    [switch]$OpenGL,
    [switch]$Console
)

$ErrorActionPreference = "Continue"
$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location -LiteralPath $RootDir

$GodotDir = Join-Path $RootDir "godot-granite"
$GodotExe = Join-Path $GodotDir "Godot_v4.4-granite_mono_win64.exe"
$GodotConsoleExe = Join-Path $GodotDir "Godot_v4.4-granite_mono_win64_console.exe"
$GodotSharpApi = Join-Path $GodotDir "GodotSharp\Api"

if (-not (Test-Path -LiteralPath $GodotExe)) {
    Write-Host ""
    Write-Host "[ERROR] Godot Granite binary not found at:" -ForegroundColor Red
    Write-Host "  $GodotExe" -ForegroundColor Yellow
    Write-Host "Make sure you extracted the full ZIP or run 'granite-update' to repair." -ForegroundColor Cyan
    Write-Host ""
    exit 1
}

if (-not (Test-Path -LiteralPath $GodotSharpApi)) {
    Write-Host ""
    Write-Host "[ERROR] The 'godot-granite\GodotSharp\Api' folder is missing!" -ForegroundColor Red
    Write-Host "Do not move the .exe out of its folder. Run 'granite-update' to repair." -ForegroundColor Yellow
    Write-Host ""
    exit 1
}

function Test-Dotnet8Sdk {
    if (Get-Command dotnet -ErrorAction SilentlyContinue) {
        try {
            $sdks = & dotnet --list-sdks 2>$null
            if ($sdks -match "^(8|9|10)\.") { return $true }
        } catch {}
    }
    return $false
}

function Format-StartProcessArgs {
    param([string[]]$Items)
    $quoted = foreach ($item in $Items) {
        if ($item -match '[\s"]') {
            '"' + ($item -replace '"', '\"') + '"'
        } else {
            $item
        }
    }
    return ($quoted -join ' ')
}

# Ensure .NET 8+ SDK is available for C# builds
$hasDotnet8 = Test-Dotnet8Sdk
if (-not $hasDotnet8) {
    Write-Host ""
    Write-Host "[WARNING] .NET 8+ SDK not detected. Godot 4.4 C# requires .NET 8 SDK." -ForegroundColor Yellow
    if (Get-Command winget -ErrorAction SilentlyContinue) {
        Write-Host "Installing Microsoft.DotNet.SDK.8 via winget..." -ForegroundColor Cyan
        & winget install --id Microsoft.DotNet.SDK.8 -e --accept-source-agreements --accept-package-agreements
        $machinePath = [Environment]::GetEnvironmentVariable("Path", "Machine")
        $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
        $env:PATH = (@($machinePath, $userPath) | Where-Object { $_ }) -join ';'
        $hasDotnet8 = Test-Dotnet8Sdk
    } else {
        Write-Host "Install .NET 8 SDK from https://dotnet.microsoft.com/download/dotnet/8.0" -ForegroundColor Yellow
    }
}

# Locate OurGame\project.godot cleanly across standard and OneDrive Documents folders
$targetProject = $ProjectPath
if (-not $targetProject) {
    $docCandidates = @(
        ([Environment]::GetFolderPath("MyDocuments")),
        (Join-Path $env:USERPROFILE "Documents"),
        (Join-Path $env:USERPROFILE "OneDrive\Documents")
    ) | Where-Object { $_ } | Select-Object -Unique

    foreach ($doc in $docCandidates) {
        $candidate = Join-Path $doc "OurGame"
        if (Test-Path -LiteralPath (Join-Path $candidate "project.godot")) {
            $targetProject = $candidate
            break
        }
    }
}

$argsList = New-Object System.Collections.Generic.List[string]
if ($targetProject) {
    # Pre-build C# assembly on fresh clones so Godot 4.4 does not spam missing-C#-script errors on first open
    $csproj = Get-ChildItem -LiteralPath $targetProject -Filter "*.csproj" -File -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($csproj -and $hasDotnet8) {
        $dllName = [IO.Path]::GetFileNameWithoutExtension($csproj.Name) + ".dll"
        $builtDll = Join-Path $targetProject ".godot\mono\temp\bin\Debug\$dllName"
        if (-not (Test-Path -LiteralPath $builtDll)) {
            Write-Host "[Godot Granite] Running initial C# build (prevents first-open script errors)..." -ForegroundColor Cyan
            Push-Location -LiteralPath $targetProject
            try {
                & dotnet build $csproj.Name --nologo -v minimal
            } finally {
                Pop-Location
            }
        }
    }
    $argsList.Add("--path")
    $argsList.Add($targetProject)
    $argsList.Add("--editor")
    Write-Host "[Godot Granite] Opening project: $targetProject" -ForegroundColor Green
} else {
    $argsList.Add("--project-manager")
    Write-Host "[Godot Granite] Opening Project Manager..." -ForegroundColor Green
}

if ($OpenGL) {
    $argsList.Add("--rendering-driver")
    $argsList.Add("opengl3")
}

if ($Console -and (Test-Path -LiteralPath $GodotConsoleExe)) {
    & $GodotConsoleExe @argsList
    exit $LASTEXITCODE
}

try {
    $argStr = Format-StartProcessArgs -Items ($argsList.ToArray())
    $proc = Start-Process -FilePath $GodotExe -ArgumentList $argStr -WorkingDirectory $GodotDir -PassThru
    $null = $proc.Handle
    Start-Sleep -Seconds 3
    if ($proc.HasExited -and $null -ne $proc.ExitCode -and $proc.ExitCode -ne 0) {
        Write-Host ""
        Write-Host "[WARNING] Godot Granite exited early (code $($proc.ExitCode))." -ForegroundColor Yellow
        if (-not $OpenGL) {
            Write-Host "[Godot Granite] Retrying with OpenGL3 compatibility renderer (fixes outdated Vulkan drivers)..." -ForegroundColor Cyan
            $glArgs = New-Object System.Collections.Generic.List[string]
            foreach ($a in $argsList) { $glArgs.Add($a) }
            $glArgs.Add("--rendering-driver")
            $glArgs.Add("opengl3")
            $glArgStr = Format-StartProcessArgs -Items ($glArgs.ToArray())
            $proc2 = Start-Process -FilePath $GodotExe -ArgumentList $glArgStr -WorkingDirectory $GodotDir -PassThru
            $null = $proc2.Handle
            Start-Sleep -Seconds 3
            if (-not $proc2.HasExited) {
                Write-Host "[Godot Granite] Launched successfully with OpenGL3!" -ForegroundColor Green
                exit 0
            }
        }
        Write-Host ""
        Write-Host "[ERROR] Godot Granite failed to start. Running console diagnostic..." -ForegroundColor Red
        if (Test-Path -LiteralPath $GodotConsoleExe) {
            & $GodotConsoleExe --verbose @argsList
        }
        exit 1
    }
} catch {
    Write-Host "[ERROR] Failed to launch Godot Granite: $_" -ForegroundColor Red
    exit 1
}

exit 0
