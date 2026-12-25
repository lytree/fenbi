[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version,
    [Parameter(Mandatory)][string]$OutputDirectory
)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$worker = Join-Path $repo 'src/QBank.Lecture.Desktop'
$assistant = Join-Path $repo 'src/QBank.Lecture.Assistant'
$bundleName = "qbank-lecture-$Version-win-x64"
$slimName = "qbank-lecture-tools-$Version-win-x64"
$out = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDirectory)
New-Item -ItemType Directory -Path $out -Force | Out-Null
$bundle = Join-Path $out $bundleName
$slim = Join-Path $out $slimName
foreach($name in @($bundle,$slim,"$bundle.zip","$slim.zip")){
    if(Test-Path -LiteralPath $name){throw "Use a fresh output directory: $name"}
}
$app = Join-Path $bundle 'app'
$workerOut=Join-Path $app 'export'
New-Item -ItemType Directory -Path $app,$workerOut -Force | Out-Null
& dotnet publish (Join-Path $assistant 'QBank.Lecture.Assistant.csproj') -c Release -r win-x64 -p:PublishProfile=WinX64Native "-p:Version=$Version" -o $app
if($LASTEXITCODE -ne 0){throw 'NativeAOT assistant publish failed.'}
if(@(Get-ChildItem -LiteralPath $app -File | Where-Object Name -ne 'QBank.Lecture.exe').Count -ne 0){throw 'Resident assistant must be single-file.'}
if(!(Test-Path -LiteralPath (Join-Path $app 'QBank.Lecture.exe') -PathType Leaf) -or (Test-Path -LiteralPath (Join-Path $app 'coreclr.dll')) -or (Test-Path -LiteralPath (Join-Path $app 'PresentationFramework.dll'))){throw 'Assistant must be independently native without CLR/WPF.'}
& dotnet publish (Join-Path $worker 'QBank.Lecture.Desktop.csproj') -c Release -r win-x64 -p:PublishProfile=WinX64Export "-p:Version=$Version" -o $workerOut
if($LASTEXITCODE -ne 0){throw 'On-demand export worker publish failed.'}
foreach ($file in @('Install-Protocol.ps1','Uninstall-Protocol.ps1')) {
    Copy-Item -LiteralPath (Join-Path $worker $file) -Destination $app
}
foreach ($file in @('QBank.Lecture.Export.exe','QBank.Lecture.Export.dll','QBank.Rendering.dll','coreclr.dll','PresentationFramework.dll','rendering/bin/render-svg.exe','rendering/bin/typst.exe','rendering/fonts/NotoSansSC-Regular.otf','rendering/fonts/NotoSansSC-Bold.otf')) {
    if (!(Test-Path -LiteralPath (Join-Path $workerOut $file) -PathType Leaf)) { throw "Missing export worker file: $file" }
}
@"
Fenbi Windows PPT 放映助手 $Version (win-x64)
解压到固定目录，双击 app\QBank.Lecture.exe。C# NativeAOT + Win32 原生控制及墨迹；常驻进程不加载 WPF 或 .NET CLR。
完整包 app\export 为按需离屏渲染工具，仅导出题库 PPT 时启动；打开本地课件无需中心登录。
网页唤起在 app 目录显式执行：
  .\Install-Protocol.ps1 -Executable (Resolve-Path .\QBank.Lecture.exe)
现有历史草稿和墨迹不会被删除。协议注册脚本不会覆盖其他应用关联。
"@ | Set-Content -LiteralPath (Join-Path $bundle 'README.txt') -Encoding utf8
Copy-Item -LiteralPath (Join-Path $worker 'README.md') -Destination $bundle
$slimApp=Join-Path $slim 'app'
New-Item -ItemType Directory -Path $slimApp -Force|Out-Null
foreach($f in @('QBank.Lecture.exe','Install-Protocol.ps1','Uninstall-Protocol.ps1')){
    Copy-Item -LiteralPath (Join-Path $app $f) -Destination $slimApp
}
@"
Fenbi Windows PPT 放映助手轻量包 $Version
直接运行 app\QBank.Lecture.exe，连接 PowerPoint/WPS 放映；包含原生批注，无需 .NET 或渲染资源。
本包不包含题库离屏导出组件，请从 Web 导出 PPTX，或使用同版本完整包。
网页唤起请在 app 目录显式运行 Install-Protocol.ps1；切换安装路径时先从原路径注销原关联，避免覆盖其他关联。
"@ | Set-Content -LiteralPath (Join-Path $slim 'README.txt') -Encoding utf8
foreach($folder in @($bundle,$slim)){
    $zip="$folder.zip"
    Compress-Archive -LiteralPath $folder -DestinationPath $zip -CompressionLevel Optimal
    $hash=(Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
    [IO.File]::WriteAllText("$zip.sha256", "$hash  $(Split-Path $zip -Leaf)"+[char]10, [Text.Encoding]::ASCII)
    Write-Output "Created $zip ($hash)"
}
