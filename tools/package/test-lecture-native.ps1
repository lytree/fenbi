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
        $passed = @($result | Where-Object { $_ -like 'PASS *' }).Count
        if ($process.ExitCode -ne 0 -or $result.Count -eq 0 -or $result[-1] -ne 'PASS' -or $passed -ne $count) {
            throw "Native smoke failed: $mode (exit=$($process.ExitCode), passed=$passed, expected=$count, last='$($result[-1])')"
        }
    } finally {
        if (!$process.HasExited) { Stop-Process -Id $process.Id -ErrorAction SilentlyContinue }
        $process.Dispose()
    }
}
Invoke-Smoke '--smoke-model' (Join-Path $out 'model') 22
Invoke-Smoke '--smoke-ui' (Join-Path $out 'ui') 42
# Verify the actual premultiplied DIB submitted to UpdateLayeredWindow.
# Gaps are alpha 0, resting hit targets alpha 1, active fill 220, glyphs 255.
Add-Type -AssemblyName System.Drawing
foreach($name in @('toolbar.png','toolbar-narrow.png','toolbar-board.png','toolbar-pressed.png')){
    $image=[Drawing.Bitmap]::FromFile((Join-Path $out "ui/$name"))
    try{
        $alphas=[Collections.Generic.HashSet[int]]::new()
        for($y=0;$y -lt $image.Height;$y+=2){
            for($x=0;$x -lt $image.Width;$x+=2){$null=$alphas.Add($image.GetPixel($x,$y).A)}
        }
        if($image.GetPixel(0,0).A -ne 0 -or @($alphas | Where-Object {$_ -notin @(0,1,220,255)}).Count -gt 0 -or @(@(0,1,220,255)|Where-Object {!$alphas.Contains($_)}).Count -gt 0){throw "Unexpected toolbar alpha: $name ($alphas)"}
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
        Invoke-Smoke '--smoke-native' (Join-Path $out 'native') 24 $value
    } finally {
        if (Test-Path -LiteralPath $under -PathType Container) { [IO.File]::WriteAllText((Join-Path $under 'stop-underlay'),'stop') }
        if (!$owner.WaitForExit(5000)) { Stop-Process -Id $owner.Id -ErrorAction SilentlyContinue }
        $owner.Dispose()
    }
}
