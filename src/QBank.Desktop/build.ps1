# 构建桌面端：先编 Web 前端，再把产物随 Wails.Net 桌面程序一起发布。
#
# 用法：
#   powershell -ExecutionPolicy Bypass -File src/QBank.Desktop/build.ps1
#   powershell -ExecutionPolicy Bypass -File src/QBank.Desktop/build.ps1 -Configuration Debug
param(
    [string]$Configuration = "Release"
)

$ErrorActionPreference = "Stop"
$root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$frontend = Join-Path $root "frontend"
$desktop = Join-Path $root "src/QBank.Desktop"
$webDist = Join-Path $desktop "web-dist"
$out = Join-Path $root "out/desktop"

Write-Host "==> 构建 Web 前端"
Push-Location $frontend
try {
    $env:WEB_OUT_DIR = $webDist
    corepack pnpm install --frozen-lockfile
    corepack pnpm build
}
finally {
    Pop-Location
    Remove-Item Env:WEB_OUT_DIR -ErrorAction SilentlyContinue
}

Write-Host "==> 发布桌面端（$Configuration）"
# 工程是多目标（Windows / Linux / macOS），本地脚本只产出 Windows 版本
dotnet publish (Join-Path $desktop "QBank.Desktop.csproj") -c $Configuration `
    -f net10.0-windows10.0.19041.0 -o $out

Write-Host ""
Write-Host "完成：$out/QBank.Desktop.exe"
Write-Host "本地账号默认 local / local；数据库在 %LOCALAPPDATA%/QBank/web-desktop.sqlite"
