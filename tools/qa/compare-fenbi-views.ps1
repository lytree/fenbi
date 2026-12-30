param([Parameter(Mandatory)][string]$Actual,[Parameter(Mandatory)][string]$Reference)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
if (-not ('FenbiPixels' -as [type])) {
Add-Type -TypeDefinition @"
public static class FenbiPixels {
    public static long[] Compare(int[] actual, int[] design, int width) {
        long[] totals = new long[6];
        for(int i=0;i<actual.Length;i++) {
            int a=actual[i], b=design[i], max=0;
            for(int shift=0;shift<=16;shift+=8) {
                int d=System.Math.Abs(((a>>shift)&255)-((b>>shift)&255));
                totals[0]+=d;
                max=System.Math.Max(d,max);
            }
            if(max!=0) totals[1]++;
            if(max>16) {
                totals[2]++;
                totals[3+System.Math.Min(2,(i/width)*3/(actual.Length/width))]++;
            }
        }
        return totals;
    }
}
"@
}
function Read-FenbiBitmap([string]$path) {
    $bitmap=[Drawing.Bitmap]::new($path)
    try {
        $area=[Drawing.Rectangle]::new(0,0,$bitmap.Width,$bitmap.Height)
        $data=$bitmap.LockBits($area,[Drawing.Imaging.ImageLockMode]::ReadOnly,[Drawing.Imaging.PixelFormat]::Format32bppArgb)
        try {
            $pixels=[int[]]::new($bitmap.Width*$bitmap.Height)
            [Runtime.InteropServices.Marshal]::Copy($data.Scan0,$pixels,0,$pixels.Length)
            return [pscustomobject]@{width=$bitmap.Width;height=$bitmap.Height;pixels=$pixels}
        } finally { $bitmap.UnlockBits($data) }
    } finally { $bitmap.Dispose() }
}
$root=(Resolve-Path -LiteralPath $Actual).Path
$referenceRoot=(Resolve-Path -LiteralPath $Reference).Path
$files=@(Get-ChildItem -LiteralPath $root -Filter '*.png' -File)
$android=Join-Path $root 'android'
if(Test-Path -LiteralPath $android){$files+=@(Get-ChildItem -LiteralPath $android -Filter '*.png' -File)}
function Read-FenbiSize([string]$path){$im=[Drawing.Image]::FromFile($path);try{"$($im.Width)x$($im.Height)"}finally{$im.Dispose()}}
$rows=foreach($file in $files) {
    if ($file.BaseName -notmatch '^(wv-)?((?:Web|Android)?-\d+-\d+)-(dark|light)$') {continue}
    $id=$Matches[2]
    $theme=$Matches[3]
    $sub=if($theme -eq 'dark'){'design'}else{'design-light'}
    $ref=Join-Path $referenceRoot "$sub/$id.png"
    if(!(Test-Path -LiteralPath $ref)){continue}
    $row=[ordered]@{file=$file.FullName.Substring($root.Length+1).Replace('\','/');id=$id;theme=$theme;actual=(Read-FenbiSize $file.FullName);reference=(Read-FenbiSize $ref);MAE=$null;changed=$null;over16=$null;top=$null;middle=$null;bottom=$null;sha256=(Get-FileHash $file.FullName).Hash;refHash=(Get-FileHash $ref).Hash}
    if($row.actual -eq $row.reference) {
        $a=Read-FenbiBitmap $file.FullName
        $b=Read-FenbiBitmap $ref
        $m=[FenbiPixels]::Compare($a.pixels,$b.pixels,$a.width)
        $row.MAE=[Math]::Round($m[0]/(3*$a.pixels.Length),3)
        $row.changed=$m[1]; $row.over16=$m[2]
        $row.top=$m[3]; $row.middle=$m[4]; $row.bottom=$m[5]
    }
    [pscustomobject]$row
}
$rows | Export-Csv (Join-Path $Actual 'differences.csv') -NoTypeInformation -Encoding utf8

