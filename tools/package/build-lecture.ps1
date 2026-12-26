[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version,
    [Parameter(Mandatory)][string]$OutputDirectory
)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$assistant = Join-Path $repo 'src/QBank.Lecture.Assistant'
$protocol = Join-Path $repo 'src/QBank.Lecture.Desktop'
$name = "qbank-lecture-tools-$Version-win-x64"
$out = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDirectory)
New-Item -ItemType Directory -Path $out -Force | Out-Null
$folder = Join-Path $out $name
$zip = "$folder.zip"
if ((Test-Path -LiteralPath $folder) -or (Test-Path -LiteralPath $zip)) { throw 'Use a fresh output directory.' }
$app = Join-Path $folder 'app'
New-Item -ItemType Directory -Path $app -Force | Out-Null
& dotnet publish (Join-Path $assistant 'QBank.Lecture.Assistant.csproj') -c Release -r win-x64 -p:PublishProfile=WinX64Native "-p:Version=$Version" -o $app
if($LASTEXITCODE -ne 0){throw 'NativeAOT assistant publish failed.'}
if(@(Get-ChildItem -LiteralPath $app -Force | Where-Object Name -ne 'QBank.Lecture.exe').Count -ne 0){throw 'Assistant must be single-file.'}
if(!(Test-Path -LiteralPath (Join-Path $app 'QBank.Lecture.exe') -PathType Leaf)){throw 'Missing NativeAOT executable.'}
foreach($f in @('Install-Protocol.ps1','Uninstall-Protocol.ps1')) { Copy-Item -LiteralPath (Join-Path $protocol $f) -Destination $app }
@"
Fenbi Windows PPT 放映助手 $Version (win-x64)
运行 app\QBank.Lecture.exe 后驻留托盘；先在 PowerPoint/WPS 打开已保存的课件并开始放映，助手自动附加前台放映窗口。包含 Win32 原生批注，无需 .NET 或渲染资源。
题库课件在 Web 生成并下载，使用 PowerPoint/WPS 打开放映。助手不打开课件、不接收账号或票据。
右键任务栏通知区域 Fenbi 图标选择恢复、暂停或退出；自动识别 WPS/PowerPoint，无设置窗口。底部单行图标悬停显示名称；图标平时无底色，按下或选中才出现半透明圆角反馈；完整图标区域可点击，图标间隙不拦截鼠标。四组透明单行浮栏，点当前画笔打开色彩/粗细快捷面板。更多工具为原生菜单。关闭批注或暂停不结束 Office 放映；本场墨迹保留在内存，真正结束后无提示清空，需留存请在放映中手动截图 PNG。再次放映同一文件从空白开始，旧文件不读写。
网页唤起请在 app 目录显式运行 Install-Protocol.ps1；切换安装路径时先从原路径注销原关联。
"@ | Set-Content -LiteralPath (Join-Path $folder 'README.txt') -Encoding utf8
Compress-Archive -LiteralPath $folder -DestinationPath $zip -CompressionLevel Optimal
$hash=(Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
[IO.File]::WriteAllText("$zip.sha256","$hash  $name.zip"+[char]10,[Text.Encoding]::ASCII)
Write-Output "Created $zip ($hash)"
