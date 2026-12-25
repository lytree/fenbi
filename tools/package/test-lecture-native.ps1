[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Executable,
    [Parameter(Mandatory)][string]$EvidenceDirectory,
    [switch]$CrossProcess
)
$ErrorActionPreference = 'Stop'
$exe = (Resolve-Path -LiteralPath $Executable).ProviderPath
if ([IO.Path]::GetFileName($exe) -ne 'QBank.Lecture.exe') { throw 'Select the published native assistant executable.' }
$out = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($EvidenceDirectory)
if (Test-Path -LiteralPath $out) { throw "Use a fresh evidence directory: $out" }
[IO.Directory]::CreateDirectory($out) | Out-Null
function Quote([string]$value) { '"' + $value + '"' }
function Invoke-Smoke([string]$mode,[string]$resultDir,[int]$count,[string]$hwnd='') {
    $arguments = @($mode)
    if ($hwnd) { $arguments += $hwnd }
    $arguments += (Quote $resultDir)
    $process = Start-Process -FilePath $exe -ArgumentList $arguments -WindowStyle Hidden -PassThru
    try {
        if (!$process.WaitForExit(45000)) { throw "Native smoke timed out: $mode" }
        $resultFile = Join-Path $resultDir 'result.txt'
        if (!(Test-Path -LiteralPath $resultFile -PathType Leaf)) { throw "No smoke evidence: $mode" }
        $result = @(Get-Content -LiteralPath $resultFile)
        $result | Write-Output
        if ($process.ExitCode -ne 0 -or $result.Count -eq 0 -or $result[-1] -ne 'PASS' -or @($result | Where-Object { $_ -like 'PASS *' }).Count -ne $count) {
            throw "Native smoke failed: $mode"
        }
    } finally {
        if (!$process.HasExited) { Stop-Process -Id $process.Id -ErrorAction SilentlyContinue }
        $process.Dispose()
    }
}
Invoke-Smoke '--smoke-model' (Join-Path $out 'model') 6
Invoke-Smoke '--smoke-ui' (Join-Path $out 'ui') 28
# Validate actual native PrintWindow PNGs: unpainted gaps are alpha 0, while
# each rounded control is alpha 205. A flat opaque or magenta-key image fails.
Add-Type -AssemblyName System.Drawing
foreach($name in @('toolbar.png','toolbar-narrow.png','toolbar-board.png')){
    $image=[Drawing.Bitmap]::FromFile((Join-Path $out "ui/$name"))
    try{
        $transparent=$false;$translucent=$false
        for($x=0;$x -lt $image.Width;$x++){
            $alpha=$image.GetPixel($x,[int]($image.Height/2)).A
            if($alpha -eq 0){$transparent=$true}
            elseif($alpha -eq 205){$translucent=$true}
            else{throw "Unexpected toolbar alpha ($alpha): $name"}
        }
        if($image.GetPixel(0,0).A -ne 0 -or !$transparent -or !$translucent){throw "Missing transparency or native control: $name"}
        "PASS actual transparent PNG: $name"
    }finally{$image.Dispose()}
}
if ($CrossProcess) {
    $under = Join-Path $out 'underlay'
    $owner = Start-Process -FilePath $exe -ArgumentList @('--smoke-underlay',(Quote $under)) -WindowStyle Hidden -PassThru
    try {
        $marker = Join-Path $under 'underlay-hwnd.txt'
        $timer = [Diagnostics.Stopwatch]::StartNew()
        while (!(Test-Path -LiteralPath $marker) -and !$owner.HasExited -and $timer.Elapsed.TotalSeconds -lt 15) { Start-Sleep -Milliseconds 200 }
        if (!(Test-Path -LiteralPath $marker)) { throw 'No synthetic owner window' }
        $value = (Get-Content -LiteralPath $marker -Raw).Trim()
        if ($value -notmatch '^[1-9][0-9]*$') { throw 'Invalid synthetic owner window handle' }
        Invoke-Smoke '--smoke-native' (Join-Path $out 'native') 19 $value
    } finally {
        if (Test-Path -LiteralPath $under -PathType Container) { [IO.File]::WriteAllText((Join-Path $under 'stop-underlay'),'stop') }
        if (!$owner.WaitForExit(5000)) { Stop-Process -Id $owner.Id -ErrorAction SilentlyContinue }
        $owner.Dispose()
    }
}