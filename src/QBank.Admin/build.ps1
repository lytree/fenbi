# 构建桌面管理端 bundle：管理端 + 服务端同目录，共用一份 .NET 运行时。
#
# 用法：
#   powershell -ExecutionPolicy Bypass -File src/QBank.Admin/build.ps1
#   powershell -ExecutionPolicy Bypass -File src/QBank.Admin/build.ps1 -Configuration Debug
#   powershell -ExecutionPolicy Bypass -File src/QBank.Admin/build.ps1 -Runtime win-x64
#   powershell -ExecutionPolicy Bypass -File src/QBank.Admin/build.ps1 -SelfContained -Runtime win-x64
#   powershell -ExecutionPolicy Bypass -File src/QBank.Admin/build.ps1 -SelfContained -Runtime win-x64 -Web
#
# -SelfContained 的含义：两个 exe 仍按「框架依赖 + 单文件」发布（托管程序集与原生库都在 exe 里），
# 但同时把一份 host/ + shared/ 的 .NET 运行时铺进 bundle，目标机器不需要预装 .NET。
# 这是发布包用的形态；不带它时产物直接使用机器上安装的 .NET。
#
# 产物（out/admin）：
#   QBank.Admin[.exe] / QBank.Server[.exe]   -SelfContained 时是两个单文件 exe
#   QBank.Cli[.exe]                          导入用的命令行（一次性进程，导完即退出）
#   host/ shared/                            三个 exe 共用的一份 .NET 运行时（-SelfContained）
#   wwwroot/ rendering/                      编辑器静态文件与渲染资产
#   data/                                    首次运行自动创建：qbank.sqlite 与 media/
param(
    [string]$Configuration = "Release",
    [string]$Runtime = "",
    [switch]$SelfContained,
    [switch]$Web
)

$ErrorActionPreference = "Stop"
$root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$admin = Join-Path $root "src/QBank.Admin"
$server = Join-Path $root "src/QBank.Server"
$out = Join-Path $root "out/admin"

if ($SelfContained -and [string]::IsNullOrWhiteSpace($Runtime)) {
    throw "-SelfContained 需要同时指定 -Runtime（例如 -Runtime win-x64）：共享运行时是按 RID 铺的。"
}

$common = @("-c", $Configuration, "-o", $out, "-p:DebugType=none", "-p:DebugSymbols=false")
if ($Runtime) { $common += @("-r", $Runtime) }
if ($SelfContained) {
    # 单文件 + 框架依赖：exe 自带托管程序集，运行时由 bundle 根上的 host/ + shared/ 提供。
    $common += @(
        "-p:SelfContained=false",
        "-p:PublishSingleFile=true",
        "-p:IncludeNativeLibrariesForSelfExtract=true",
        "-p:AppHostDotNetSearch=AppRelative",
        "-p:AppHostRelativeDotNet=.",
        "-p:RestoreForce=true"
    )
}

if ($Web) {
    Write-Host "==> 构建题库编辑器（写进 src/QBank.Server/wwwroot/editor）"
    Push-Location (Join-Path $root "frontend")
    try {
        $env:WEB_OUT_DIR = Join-Path $server "wwwroot/editor"
        corepack pnpm install --frozen-lockfile
        if ($LASTEXITCODE -ne 0) { throw "pnpm install 失败" }
        corepack pnpm build
        if ($LASTEXITCODE -ne 0) { throw "Web 构建失败" }
    }
    finally {
        Pop-Location
        Remove-Item Env:WEB_OUT_DIR -ErrorAction SilentlyContinue
    }
}

# dotnet publish 到固定目录是增量复制，不清理上一次的散落依赖；每次从干净目录开始。
if (Test-Path $out) { Remove-Item $out -Recurse -Force }

# 顺序有讲究：先服务端后管理端。管理端发布只多一个 exe，不会覆盖服务端的 appsettings/wwwroot。
Write-Host "==> 发布服务端（$Configuration）"
& dotnet publish (Join-Path $server "QBank.Server.csproj") @common
if ($LASTEXITCODE -ne 0) { throw "服务端发布失败" }

# 命令行导入器：管理端本地模式的导入全交给它，必须躺在同一个目录里（ServerHost.ResolveCliPath 按目录找）。
Write-Host "==> 发布命令行导入器（$Configuration）"
& dotnet publish (Join-Path $root "src/QBank.Cli/QBank.Cli.csproj") @common
if ($LASTEXITCODE -ne 0) { throw "命令行导入器发布失败" }

Write-Host "==> 发布管理端（$Configuration）"
& dotnet publish (Join-Path $admin "QBank.Admin.csproj") @common
if ($LASTEXITCODE -ne 0) { throw "管理端发布失败" }

# 原生包自带的符号与 IIS 辅助文件对桌面 bundle 没用，清掉能省几十 MB。
Get-ChildItem $out -File -Filter *.pdb -ErrorAction SilentlyContinue | Remove-Item -Force
Remove-Item (Join-Path $out "web.config") -ErrorAction SilentlyContinue

if ($SelfContained) {
    Write-Host "==> 铺共享 .NET 运行时（$Runtime）"
    & (Join-Path $root "tools/package/stage-runtime.ps1") -Rid $Runtime -Dest $out
}

Write-Host ""
Write-Host "完成：$out"
$adminName = if ([string]::IsNullOrWhiteSpace($Runtime) -or $Runtime -like "win-*") { "QBank.Admin.exe" } else { "QBank.Admin" }
Write-Host "运行：$out/$adminName（服务端会被自动拉起，端口默认 8787）"
if ($SelfContained) {
    Write-Host "本次产物自带 host/ + shared/，两个 exe 共用一份运行时，目标机无需安装 .NET。"
}
if (-not (Test-Path (Join-Path $out "wwwroot/editor"))) {
    Write-Host "提示：没带 -Web 时包里没有题库编辑器，浏览器打开 /web/ 会是空白；"
    Write-Host "      需要的话重跑一次加 -Web，或先构建 frontend 到 src/QBank.Server/wwwroot/editor。"
}
