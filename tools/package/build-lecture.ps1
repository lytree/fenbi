[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version,
    [Parameter(Mandatory)][string]$OutputDirectory
)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$project = Join-Path $repo 'src/QBank.Lecture.Desktop'
$bundleName = "qbank-lecture-$Version-win-x64"
$out = [IO.Path]::GetFullPath($OutputDirectory)
New-Item -ItemType Directory -Path $out -Force | Out-Null
$bundle = Join-Path $out $bundleName
$zip = "$bundle.zip"
if ((Test-Path -LiteralPath $bundle) -or (Test-Path -LiteralPath $zip)) { throw "Use a fresh output directory: $bundle" }
$app = Join-Path $bundle 'app'
New-Item -ItemType Directory -Path $app | Out-Null
& dotnet publish (Join-Path $project 'QBank.Lecture.Desktop.csproj') -c Release -r win-x64 --self-contained true "-p:RenderingRid=win-x64" "-p:Version=$Version" -p:DebugType=none -p:DebugSymbols=false -o $app
if ($LASTEXITCODE -ne 0) { throw 'Lecture publish failed.' }
foreach ($file in @('Install-Protocol.ps1','Uninstall-Protocol.ps1')) {
    Copy-Item -LiteralPath (Join-Path $project $file) -Destination $app
}
foreach ($file in @('QBank.Lecture.exe','QBank.Lecture.dll','QBank.Rendering.dll','coreclr.dll','PresentationFramework.dll','rendering/bin/render-svg.exe','rendering/bin/typst.exe','rendering/fonts/NotoSansSC-Regular.otf','rendering/fonts/NotoSansSC-Bold.otf','Install-Protocol.ps1','Uninstall-Protocol.ps1')) {
    if (!(Test-Path -LiteralPath (Join-Path $app $file) -PathType Leaf)) { throw "Missing lecture package file: $file" }
}
@"
Fenbi 独立 Windows 讲题工具 $Version (win-x64)

解压到固定目录，双击 app\QBank.Lecture.exe。纯原生 WPF 自包含，不需要 WebView2 或单独安装 .NET。
独立讲题需要已运行的中心服务以及授权管理账号，默认 http://127.0.0.1:8787；远程使用 HTTPS。
如需从 Web 唤起，在 app 目录打开 PowerShell，显式运行：
  .\Install-Protocol.ps1 -Executable (Resolve-Path .\QBank.Lecture.exe)
脚本不会覆盖其他应用的现有协议关联。要解除当前注册，执行 Uninstall-Protocol.ps1 并指定相同程序。
保留原安装目录、数据与本机待同步稿，不要卸载或覆盖其他协议关联。
"@ | Set-Content -LiteralPath (Join-Path $bundle 'README.txt') -Encoding utf8
Copy-Item -LiteralPath (Join-Path $project 'README.md') -Destination $bundle
Compress-Archive -LiteralPath $bundle -DestinationPath $zip -CompressionLevel Optimal
$hash = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
"$hash  $bundleName.zip" | Set-Content -LiteralPath "$zip.sha256" -Encoding ascii
Write-Output "Created $zip ($hash)"
