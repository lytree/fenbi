# 为管理端/服务端 bundle 铺一份共用的 .NET 运行时（host/ + shared/）。
#
# 背景：bundle 里的 exe 都按「RID 指定、框架依赖、单文件」发布 —— 托管程序集与原生库
# 都进了 exe，运行时不在 exe 里。所有 exe 通过 AppHostRelativeDotNet 指向 bundle 根，
# 共用这里铺出来的 host/ + shared/，一个 bundle 只保留一份运行时。
#
# 用法：
#   pwsh -NoProfile -File tools/package/stage-runtime.ps1 -Rid win-x64 -Dest out/admin
#
# 目录形状与 dotnet-install 装出来的 .NET 安装目录一致：
#   <Dest>/host/fxr/<coreVer>/hostfxr.dll
#   <Dest>/shared/Microsoft.NETCore.App/<coreVer>/...
#   <Dest>/shared/Microsoft.AspNetCore.App/<aspVer>/...
#
# 内容直接取自 NuGet 的 runtime pack。版本不猜：先按 RID 做一次自包含 restore，
# 从 project.assets.json 的 downloadDependencies 读出 SDK 实际选定的运行时版本。
param(
    [Parameter(Mandatory = $true)][string]$Rid,
    [Parameter(Mandatory = $true)][string]$Dest,
    [string]$Project = ""
)

$ErrorActionPreference = "Stop"

$root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
if ([string]::IsNullOrWhiteSpace($Project)) {
    $Project = Join-Path $root "src/QBank.Server/QBank.Server.csproj"
}
$Project = [System.IO.Path]::GetFullPath($Project)
$Dest = [System.IO.Path]::GetFullPath($Dest)
$assetsPath = Join-Path (Split-Path $Project -Parent) "obj/project.assets.json"

Write-Host "==> 还原 runtime pack（$Rid）"
& dotnet restore $Project -p:RuntimeIdentifier=$Rid -p:SelfContained=true -p:RestoreForce=true --nologo
if ($LASTEXITCODE -ne 0) { throw "dotnet restore 失败（RID=$Rid）" }
if (-not (Test-Path $assetsPath)) { throw "找不到 $assetsPath" }

Write-Host "==> 读取 runtime pack 版本"
$assets = Get-Content $assetsPath -Raw | ConvertFrom-Json
$coreVersion = ""
$aspVersion = ""
foreach ($fw in $assets.project.frameworks.PSObject.Properties) {
    $deps = $fw.Value.downloadDependencies
    if (-not $deps) { continue }
    foreach ($dep in $deps) {
        $name = [string]$dep.name
        $version = ([string]$dep.version).Trim('[', ']').Split(',')[0].Trim()
        if ([string]::IsNullOrWhiteSpace($version)) { continue }
        if ($name -eq "Microsoft.NETCore.App.Runtime.$Rid") { $coreVersion = $version }
        if ($name -eq "Microsoft.AspNetCore.App.Runtime.$Rid") { $aspVersion = $version }
    }
}
if ([string]::IsNullOrWhiteSpace($coreVersion) -or [string]::IsNullOrWhiteSpace($aspVersion)) {
    throw "无法为 '$Rid' 解析运行时版本（core='$coreVersion', aspnetcore='$aspVersion'）"
}

$nuget = $env:NUGET_PACKAGES
if ([string]::IsNullOrWhiteSpace($nuget)) {
    $nuget = Join-Path $HOME ".nuget/packages"
}
$corePack = Join-Path $nuget "microsoft.netcore.app.runtime.$Rid/$coreVersion"
$aspPack = Join-Path $nuget "microsoft.aspnetcore.app.runtime.$Rid/$aspVersion"
foreach ($entry in @(@($corePack, "Microsoft.NETCore.App"), @($aspPack, "Microsoft.AspNetCore.App"))) {
    if (-not (Test-Path $entry[0])) {
        throw "找不到 $($entry[1]) 的 runtime pack：$($entry[0])"
    }
}
Write-Host "    Microsoft.NETCore.App      $coreVersion"
Write-Host "    Microsoft.AspNetCore.App   $aspVersion"

function Copy-RuntimePack {
    param(
        [string]$PackRoot,
        [string]$Framework,
        [string]$Version
    )

    $sharedDir = Join-Path $Dest "shared/$Framework/$Version"
    $fxrDir = Join-Path $Dest "host/fxr/$Version"
    New-Item -ItemType Directory -Force -Path $sharedDir | Out-Null

    # native：hostfxr 是加载器本身，放 host/fxr；其余原生库属于框架，放 shared。
    $nativeDir = Join-Path $PackRoot "runtimes/$Rid/native"
    if (Test-Path $nativeDir) {
        Get-ChildItem $nativeDir -File | ForEach-Object {
            if ($_.Name -like "hostfxr.*" -or $_.Name -like "libhostfxr.*") {
                New-Item -ItemType Directory -Force -Path $fxrDir | Out-Null
                Copy-Item $_.FullName (Join-Path $fxrDir $_.Name) -Force
            }
            else {
                Copy-Item $_.FullName (Join-Path $sharedDir $_.Name) -Force
            }
        }
    }

    # lib/<tfm>/*.dll —— 框架的托管程序集，与真实安装目录里的 shared/<framework>/<ver> 对应。
    $libRoot = Join-Path $PackRoot "runtimes/$Rid/lib"
    if (Test-Path $libRoot) {
        Get-ChildItem $libRoot -Directory | ForEach-Object {
            Get-ChildItem $_.FullName -File | ForEach-Object {
                Copy-Item $_.FullName (Join-Path $sharedDir $_.Name) -Force
            }
        }
    }
}

Write-Host "==> 清理旧的 host/ shared/"
foreach ($entry in @("host", "shared")) {
    $path = Join-Path $Dest $entry
    if (Test-Path $path) { Remove-Item $path -Recurse -Force }
}
New-Item -ItemType Directory -Force -Path $Dest | Out-Null

Write-Host "==> 铺共享运行时到 $Dest"
Copy-RuntimePack -PackRoot $corePack -Framework "Microsoft.NETCore.App" -Version $coreVersion
Copy-RuntimePack -PackRoot $aspPack -Framework "Microsoft.AspNetCore.App" -Version $aspVersion

$runtimeFiles = @()
foreach ($entry in @("host", "shared")) {
    $runtimeFiles += Get-ChildItem (Join-Path $Dest $entry) -Recurse -File
}
Write-Host "完成：共享运行时已就绪（$Dest，共 $($runtimeFiles.Count) 个文件）"
