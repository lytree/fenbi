# 构建桌面管理端：把「管理端 + 服务端」发布到同一个目录（结构照 OpenList.Net 的 desktop 包）。
#
# 用法：
#   powershell -ExecutionPolicy Bypass -File admin/build.ps1
#   powershell -ExecutionPolicy Bypass -File admin/build.ps1 -Configuration Debug
#   powershell -ExecutionPolicy Bypass -File admin/build.ps1 -SelfContained -Runtime win-x64
#   powershell -ExecutionPolicy Bypass -File admin/build.ps1 -Web      # 顺带把题库编辑器打进 wwwroot/editor
#
# 产物：out/admin/QBank.Admin.exe 与 out/admin/QBank.Server.exe 同级，
# 双击管理端它会自己把同级服务端拉起来；不加 -SelfContained 时目标机器需要有 .NET 10 运行时。
param(
    [string]$Configuration = "Release",
    [string]$Runtime = "",
    [switch]$SelfContained,
    [switch]$Web
)

$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
$admin = Join-Path $root "admin/QBank.Admin"
$server = Join-Path $root "server"
$out = Join-Path $root "out/admin"

$common = @("-c", $Configuration, "-o", $out, "-p:DebugType=none", "-p:DebugSymbols=false")
if ($Runtime) { $common += @("-r", $Runtime) }
if ($SelfContained) { $common += "--self-contained", "true" }

if ($Web) {
    Write-Host "==> 构建题库编辑器（写进 server/wwwroot/editor）"
    Push-Location (Join-Path $root "web/frontend")
    try {
        $env:WEB_OUT_DIR = Join-Path $server "wwwroot/editor"
        corepack pnpm install --frozen-lockfile
        corepack pnpm build
    }
    finally {
        Pop-Location
        Remove-Item Env:WEB_OUT_DIR -ErrorAction SilentlyContinue
    }
}

# 顺序有讲究：先服务端后管理端。管理端不含 ASP.NET 的依赖，反过来的话
# 服务端的 appsettings.json / wwwroot 会被后一次发布盖掉的概率更高。
Write-Host "==> 发布服务端（$Configuration）"
dotnet publish (Join-Path $server "QBank.Server.csproj") @common

Write-Host "==> 发布管理端（$Configuration）"
dotnet publish (Join-Path $admin "QBank.Admin.csproj") @common

Write-Host ""
Write-Host "完成：$out"
Write-Host "运行：$out/QBank.Admin.exe（服务端会被自动拉起，端口默认 8787）"
if (-not (Test-Path (Join-Path $out "wwwroot/editor"))) {
    Write-Host "提示：没带 -Web 时包里没有题库编辑器，浏览器打开 /web/ 会是空白；"
    Write-Host "      需要的话重跑一次加 -Web，或先构建 web/frontend 到 server/wwwroot/editor。"
}
