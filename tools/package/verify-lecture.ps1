[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version,
    [Parameter(Mandatory)][string]$PackageDirectory,
    [Parameter(Mandatory)][string]$EvidenceDirectory,
    [switch]$CrossProcess
)
$ErrorActionPreference = 'Stop'
$package = (Resolve-Path -LiteralPath $PackageDirectory).ProviderPath
$evidence = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($EvidenceDirectory)
if (Test-Path -LiteralPath $evidence) { throw "Use a fresh verification directory: $evidence" }
[IO.Directory]::CreateDirectory($evidence)|Out-Null
$fullName = "qbank-lecture-$Version-win-x64"
$slimName = "qbank-lecture-tools-$Version-win-x64"
$wanted = @("$fullName.zip","$fullName.zip.sha256","$slimName.zip","$slimName.zip.sha256")
$actual = @(Get-ChildItem -LiteralPath $package -File | Where-Object { $_.Name -like '*.zip' -or $_.Name -like '*.zip.sha256' } | Select-Object -ExpandProperty Name)
if (@(Compare-Object ($wanted|Sort-Object) ($actual|Sort-Object)).Count -ne 0) { throw 'Lecture asset set differs from the full and slim pair.' }

function Require-File([string]$root,[string]$relative) {
    $p = Join-Path $root $relative
    if (!(Test-Path -LiteralPath $p -PathType Leaf) -or (Get-Item -LiteralPath $p).Length -eq 0) { throw "Missing or empty package file: $relative" }
    return $p
}
function Expand-Verified([string]$name){
    $zip = Require-File $package "$name.zip"
    $sum = Require-File $package "$name.zip.sha256"
    $hash = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
    if ((Get-Content -LiteralPath $sum -Raw).Trim() -cne "$hash  $name.zip") { throw "SHA256 mismatch or invalid sidecar: $name" }
    $archive = [IO.Compression.ZipFile]::OpenRead($zip)
    try {
        $seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        foreach($entry in $archive.Entries){
            $n=$entry.FullName.Replace('\','/')
            if (!$n.StartsWith("$name/",[StringComparison]::Ordinal) -or $n -match '(^|/)\.\.?(/|$)|:|//') { throw "Unexpected archive entry: $n" }
            if (!$seen.Add($n)) { throw "Duplicate archive entry: $n" }
        }
    } finally {$archive.Dispose()}
    $dest=Join-Path $evidence $name
    Expand-Archive -LiteralPath $zip -DestinationPath $dest
    return (Join-Path $dest $name)
}
function Test-X64([string]$p,[bool]$nativeGui){
    $stream=[IO.File]::OpenRead($p)
    $reader=[IO.BinaryReader]::new($stream)
    try{
        if($reader.ReadUInt16() -ne 0x5a4d){throw "Not a PE image: $p"}
        $stream.Position=0x3c;$pe=$reader.ReadInt32()
        if($pe -lt 64 -or $pe -gt $stream.Length-264){throw "Invalid PE offset: $p"}
        $stream.Position=$pe
        if($reader.ReadUInt32() -ne 0x4550 -or $reader.ReadUInt16() -ne 0x8664){throw "Not a Windows x64 PE: $p"}
        $stream.Position=$pe+24
        if($reader.ReadUInt16() -ne 0x20b){throw "Not a PE32+ image: $p"}
        if($nativeGui){
            $stream.Position=$pe+24+68
            if($reader.ReadUInt16() -ne 2){throw 'Resident executable must be GUI subsystem.'}
            $stream.Position=$pe+24+112+(14*8)
            if($reader.ReadUInt32() -ne 0 -or $reader.ReadUInt32() -ne 0){throw 'Resident executable must not have a managed CLR header.'}
        }
    }finally{$reader.Dispose();$stream.Dispose()}
    $fileVersion=[Diagnostics.FileVersionInfo]::GetVersionInfo($p).FileVersion
    if($fileVersion -ne "$Version.0"){throw "File version mismatch: $p = $fileVersion"}
}
$full=Expand-Verified $fullName
$slim=Expand-Verified $slimName
$fullExe=Require-File $full 'app/QBank.Lecture.exe'
$slimExe=Require-File $slim 'app/QBank.Lecture.exe'
Test-X64 $fullExe $true
Test-X64 $slimExe $true
if((Get-FileHash -LiteralPath $fullExe).Hash -ne (Get-FileHash -LiteralPath $slimExe).Hash){throw 'Full and slim resident executables differ'}
$fullResident=@(Get-ChildItem -LiteralPath (Join-Path $full 'app') -Force | Select-Object -ExpandProperty Name)
$slimResident=@(Get-ChildItem -LiteralPath (Join-Path $slim 'app') -Force | Select-Object -ExpandProperty Name)
$expected=@('QBank.Lecture.exe','Install-Protocol.ps1','Uninstall-Protocol.ps1')
if(@(Compare-Object ($expected|Sort-Object) ($slimResident|Sort-Object)).Count -ne 0){throw 'Slim package contains unintended files or lacks protocol scripts'}
if(@(Compare-Object (@($expected+'export')|Sort-Object) ($fullResident|Sort-Object)).Count -ne 0){throw 'Full resident root is not isolated from export worker'}
foreach($item in @('README.txt','app/Install-Protocol.ps1','app/Uninstall-Protocol.ps1')){
    $null=Require-File $full $item;$null=Require-File $slim $item
}
$worker=Require-File $full 'app/export/QBank.Lecture.Export.exe'
Test-X64 $worker $false
foreach($item in @('QBank.Lecture.Export.dll','QBank.Rendering.dll','coreclr.dll','PresentationFramework.dll','rendering/bin/render-svg.exe','rendering/bin/typst.exe','rendering/fonts/NotoSansSC-Regular.otf','rendering/fonts/NotoSansSC-Bold.otf')){
    $null=Require-File $full "app/export/$item"
}
# Worker must refuse accidental manual execution; no server, Office, or credentials needed.
$process=Start-Process -FilePath $worker -WindowStyle Hidden -PassThru
try{if(!$process.WaitForExit(15000) -or $process.ExitCode -ne 2){throw 'Export worker did not reject invocation without framed stdin'}}finally{if(!$process.HasExited){Stop-Process -Id $process.Id -ErrorAction SilentlyContinue};$process.Dispose()}
& (Join-Path $PSScriptRoot 'test-lecture-native.ps1') -Executable $slimExe -EvidenceDirectory (Join-Path $evidence 'smoke') -CrossProcess:$CrossProcess
"PASS: both ZIP checksums, unpacked contents, native x64 GUI and file versions, identical resident EXE, isolated worker and native smoke verified."