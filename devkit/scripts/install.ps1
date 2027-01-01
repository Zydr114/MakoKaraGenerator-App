<#
.SYNOPSIS
  单文件 CLI（mkfx.exe）一键安装脚本（Windows x64）。

.EXAMPLE
  .\scripts\install.ps1
  .\scripts\install.ps1 -Version v0.1.0 -Mirror "https://ghfast.top/"
#>
[CmdletBinding()]
param(
    [string]$Repo = "",
    [string]$Version = "latest",
    [string]$Mirror = "",
    [string]$InstallDir = "$env:LOCALAPPDATA\Programs\mkfx-cli",
    [switch]$NoPath
)

$ErrorActionPreference = "Stop"

if (-not [Environment]::Is64BitOperatingSystem -or $env:PROCESSOR_ARCHITECTURE -ne "AMD64") {
    throw "当前仅提供 win-x64 (AMD64) 预编译包，检测到架构：$($env:PROCESSOR_ARCHITECTURE)"
}

$Asset = "mkfx-win-x64.zip"
if ($Version -eq "latest") {
    if ($PSScriptRoot -and (Test-Path (Join-Path $PSScriptRoot "cli-version.txt"))) {
        $Version = (Get-Content (Join-Path $PSScriptRoot "cli-version.txt") -Raw).Trim()
    } else {
        $Version = (Invoke-RestMethod -Uri "${Mirror}https://raw.githubusercontent.com/Zydr114/MakoKaraGenerator-App/main/devkit/scripts/cli-version.txt" -UseBasicParsing).Trim()
    }
}
if ($Version -cmatch '^mkfx-v[0-9]+\.[0-9]+\.[0-9]+$') {
    if (-not $Repo) { $Repo = "Zydr114/MakoKaraGenerator-App" }
} elseif ($Version -cmatch '^v[0-9]+\.[0-9]+\.[0-9]+$') {
    if (-not $Repo) { $Repo = "Zydr114/MakoKaraGenerator-MkfxDevKit" }
} else {
    throw "无效的 CLI 版本号 $Version"
}
$BaseUrl = "${Mirror}https://github.com/${Repo}/releases/download/${Version}"

$TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("mkfx-install-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $TempDir -Force | Out-Null

try {
    $ZipPath = Join-Path $TempDir $Asset
    Write-Host "正在下载 ${BaseUrl}/${Asset} ..."
    Invoke-WebRequest -Uri "${BaseUrl}/${Asset}" -OutFile $ZipPath -UseBasicParsing

    $SumsPath = Join-Path $TempDir "SHA256SUMS.txt"
    Invoke-WebRequest -Uri "${BaseUrl}/SHA256SUMS.txt" -OutFile $SumsPath -UseBasicParsing
    $Lines = @(Get-Content $SumsPath | Where-Object { $_ -cmatch "^\S+\s+$([regex]::Escape($Asset))$" })
    $Actual = (Get-FileHash -Path $ZipPath -Algorithm SHA256).Hash
    if ($Lines.Count -ne 1 -or ($Lines[0] -split '\s+')[0] -ne $Actual) {
        throw "SHA-256 校验清单缺少唯一的匹配记录或校验失败。"
    }
    Write-Host "SHA-256 校验通过：$($Actual.Substring(0, 16))..."

    $ExtractDir = Join-Path $TempDir "extract"
    Expand-Archive -Path $ZipPath -DestinationPath $ExtractDir -Force

    New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
    $ExeDest = Join-Path $InstallDir "mkfx.exe"
    Copy-Item -Path (Join-Path $ExtractDir "mkfx.exe") -Destination $ExeDest -Force

    $UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
    if (-not $NoPath -and -not ($UserPath -split ';' | Where-Object { $_.TrimEnd('\') -ieq $InstallDir.TrimEnd('\') })) {
        $NewPath = if ([string]::IsNullOrWhiteSpace($UserPath)) { $InstallDir } else { "$UserPath;$InstallDir" }
        [Environment]::SetEnvironmentVariable("Path", $NewPath, "User")
        Write-Host "已将 $InstallDir 添加到用户 PATH（重新打开终端后生效）。"
    }

    Write-Host "已安装 mkfx.exe 到：$ExeDest"
    & $ExeDest --version
    if ($LASTEXITCODE -ne 0) { throw "mkfx --version 启动失败。" }
}
finally {
    if (Test-Path $TempDir) {
        Remove-Item -Path $TempDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
