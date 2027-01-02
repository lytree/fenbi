param([Parameter(Mandatory)][string]$Evidence)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @"
public static class FenbiWeb60Pixels {
    public static long[] Compare(int[] a,int[] b){
      long[] result=new long[3];
      for(int i=0;i<a.Length;i++){
        int max=0;
        for(int s=0;s<=16;s+=8){int d=System.Math.Abs(((a[i]>>s)&255)-((b[i]>>s)&255));result[0]+=d;max=System.Math.Max(max,d);}
        if(max!=0)result[1]++;if(max>16)result[2]++;
      }return result;
    }
}
"@
function pixels([Drawing.Bitmap]$bitmap,[int]$w,[int]$h){
 $r=[Drawing.Rectangle]::new(0,0,$w,$h)
 $copy=$bitmap.Clone($r,[Drawing.Imaging.PixelFormat]::Format32bppArgb)
 try{
  $data=$copy.LockBits($r,[Drawing.Imaging.ImageLockMode]::ReadOnly,[Drawing.Imaging.PixelFormat]::Format32bppArgb)
  try{$pix=[int[]]::new($w*$h);[Runtime.InteropServices.Marshal]::Copy($data.Scan0,$pix,0,$pix.Length);return ,$pix}
  finally{$copy.UnlockBits($data)}
 }finally{$copy.Dispose()}
}
$rows=foreach($theme in @('dark','light')){
 foreach($region in @('viewport','grid-common-top-left')){
  $suffix=if($region-eq 'viewport'){''}else{'-grid'}
  $aPath=Join-Path $Evidence ("actual-$theme$suffix.png")
  $bPath=Join-Path $Evidence ("reference-$theme$suffix.png")
  $a=[Drawing.Bitmap]::new($aPath);$b=[Drawing.Bitmap]::new($bPath)
  try{
   $w=[Math]::Min($a.Width,$b.Width);$h=[Math]::Min($a.Height,$b.Height)
   if($region-eq 'viewport' -and ($a.Width-ne $b.Width -or $a.Height-ne $b.Height)){throw 'Viewport pair not equal dimensions'}
   $x=pixels $a $w $h;$y=pixels $b $w $h
   $d=[FenbiWeb60Pixels]::Compare($x,$y);$n=$w*$h
   [pscustomobject]@{theme=$theme;region=$region;actualSize="$($a.Width)x$($a.Height)";referenceSize="$($b.Width)x$($b.Height)";comparisonSize="${w}x${h}";MAE=[Math]::Round($d[0]/(3*$n),3);changed=$d[1];over16=$d[2];changedPct=[Math]::Round(100*$d[1]/$n,3);over16Pct=[Math]::Round(100*$d[2]/$n,3);actualHash=(Get-FileHash -LiteralPath $aPath).Hash;referenceHash=(Get-FileHash -LiteralPath $bPath).Hash;strictAccepted=$false}
  }finally{$a.Dispose();$b.Dispose()}
 }
}
$rows|Export-Csv -LiteralPath (Join-Path $Evidence 'fresh-pixel-diagnostics.csv') -NoTypeInformation -Encoding utf8
$rows|Format-Table theme,region,actualSize,referenceSize,comparisonSize,MAE,changedPct,over16Pct -AutoSize
