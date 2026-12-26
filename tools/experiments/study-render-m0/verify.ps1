# M0 技术验证：仅临时合成数据，不启动服务器也不读取题库。
param(
  [string]$DesktopOutput = (Join-Path $PSScriptRoot '..\..\..\src\QBank.Desktop\bin\Debug\net10.0-windows10.0.19041.0')
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new()
$DesktopOutput = (Resolve-Path -LiteralPath $DesktopOutput).Path
$assembly = Join-Path $DesktopOutput 'QBank.Rendering.dll'
$assets = Join-Path $DesktopOutput 'rendering'
$typst = Join-Path $assets 'bin\typst.exe'
$fonts = Join-Path $assets 'fonts'
foreach($p in @($assembly,$typst,(Join-Path $assets 'bin\render-svg.exe'),(Join-Path $fonts 'NotoSansSC-Regular.otf'),(Join-Path $fonts 'NotoSansSC-Bold.otf'))){
  if(-not (Test-Path -LiteralPath $p)){ throw "缺少桌面渲染资源：$p" }
}
$null = Get-Command -Name dotnet,pdftotext,pdfinfo
$root = Join-Path ([IO.Path]::GetTempPath()) ('FenbiM0Render-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $root | Out-Null
foreach($name in @('M0Probe.csproj','Program.cs','fold.typ','fold-rows.json')){
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination (Join-Path $root $name)
}
Write-Output "M0 输出：$root"
& $typst --version
Push-Location $root
try{
  & dotnet run --project (Join-Path $root 'M0Probe.csproj') "-p:RendererAssembly=$assembly" -- $root $assets 2>&1 | Tee-Object "$root\cross-result.txt"
  if($LASTEXITCODE -ne 0){throw '现有整卷渲染器探针失败'}
  & $typst compile --root $root --font-path $fonts "$root\fold.typ" "$root\fold.pdf"
  if($LASTEXITCODE -ne 0){throw '对折 PDF 原型编译失败'}
  & $typst compile --format svg --root $root --font-path $fonts "$root\fold.typ" "$root\fold-page-{p}.svg"
  if($LASTEXITCODE -ne 0){throw '对折 SVG 原型编译失败'}
  $report = @()
  foreach($name in @('cross-student','cross-practice','fold')){
    $info = & pdfinfo -box "$root\$name.pdf"
    if($LASTEXITCODE -ne 0){throw "$name PDF geometry unavailable"}
    $expectedPages = if($name -eq 'fold'){5}else{3}
    if(($info -join "`n") -notmatch "(?m)^Pages:\s+$expectedPages\s*$" -or ($info -join "`n") -notmatch '(?m)^Page size:.*595\.27\d?\s+x\s+841\.89\d?\s+pts\s+\(A4\)'){
      throw "$name A4 geometry/page count mismatch"
    }
    & pdftotext -layout -enc UTF-8 "$root\$name.pdf" "$root\$name.txt"
    if($LASTEXITCODE -ne 0){throw "$name 文字层读取失败"}
    $report += "$name PDF: $expectedPages pages A4"
    if($name -eq 'fold'){continue}
    $text = Get-Content -Raw -Encoding UTF8 "$root\$name.txt"
    $q = [regex]::Matches($text,'PAPER_[AB]_Q\d+') | ForEach-Object Value
    $a = [regex]::Matches($text,'ROW_A_\d+') | ForEach-Object Value
    $b = [regex]::Matches($text,'ROW_B_\d+') | ForEach-Object Value
    $qaExpected = 'PAPER_A_Q01,PAPER_A_Q02,PAPER_B_Q01'
    $aExpected = (1..52|ForEach-Object{'ROW_A_{0:D2}' -f $_}) -join ','
    $bExpected = (1..13|ForEach-Object{'ROW_B_{0:D2}' -f $_}) -join ','
    if(($q -join ',') -ne $qaExpected -or ($a -join ',') -ne $aExpected -or ($b -join ',') -ne $bExpected){throw "$name 题目或材料顺序不符"}
    $secrets = [regex]::Matches($text,'SECRET_[AB]\d|EXPLAIN_[AB]\d').Count
    $expectedSecrets = if($name -eq 'cross-student'){0}else{6}
    if($secrets -ne $expectedSecrets -or $text.Contains('图片未导入')){throw "$name 答案隔离或媒体失败"}
    $report += "${name}: 3 ordered questions, 52 table rows, 13 paragraphs, $secrets answer markers"
  }
  function Numbers([string]$source){
    [regex]::Matches($source,'[-+]?\d+(?:\.\d+)?')|ForEach-Object{[double]::Parse($_.Value,[cultureinfo]::InvariantCulture)}
  }
  $pages = (Get-Content -Raw -Encoding UTF8 "$root\fold.txt") -split [char]12
  $total = 0
  $allPairs = @()
  for($i=1;$i -le 5;$i++){
    [xml]$svg = Get-Content -Raw "$root\fold-page-$i.svg"
    $line = $svg.SelectSingleNode("//*[local-name()='path' and @stroke-dasharray]")
    $t = @(Numbers $line.transform)
    $size = @(Numbers $line.d)
    $x=$t[0]*25.4/72; $y=$t[1]*25.4/72; $len=$size[-1]*25.4/72
    if([math]::Abs($x-105) -gt 0.01 -or [math]::Abs($y-18) -gt 0.01 -or [math]::Abs($len-261) -gt 0.01){throw "折线或上下边距不符，页码 $i"}
    $left = @([regex]::Matches($pages[$i-1],'LEFT_\d+(?:_\d+)?')|ForEach-Object{$_.Value.Substring(5)})
    $right = @([regex]::Matches($pages[$i-1],'RIGHT_\d+(?:_\d+)?')|ForEach-Object{$_.Value.Substring(6)})
    if(($left -join ',') -ne ($right -join ',')){throw "左右词组错页，页码 $i"}
    $rows = @($svg.DocumentElement.ChildNodes | Where-Object {
      if($_.LocalName -ne 'g' -or $_.transform -notmatch '^translate\('){return $false}
      $xy=@(Numbers $_.transform)
      $xy.Count -eq 2 -and [math]::Abs($xy[0]*25.4/72-18) -le 0.01
    })
    if($rows.Count -ne $left.Count){throw "SVG 词组行数不符，页码 $i"}
    foreach($row in $rows){
      $l=$row.ChildNodes[0]; $r=$row.ChildNodes[1]
      $rx=@(Numbers $r.transform)
      if($l.transform -or $rx.Count -ne 1 -or [math]::Abs($rx[0]*25.4/72-95) -gt 0.01 -or $l.ChildNodes[0].transform -ne $r.ChildNodes[0].transform){
        throw "SVG 左右起点不同高或折边不符，页码 $i"
      }
      $xy=@(Numbers $row.transform)
      if($xy[1]*25.4/72 -lt 17.99){throw "超出正文页边距，页码 $i"}
      $total++
    }
    $allPairs += $left
    $report += ('FOLD PAGE {0}: x={1:F3}mm y={2:F3}mm length={3:F3}mm bottom={4:F3}mm same-y pairs=[{5}]' -f $i,$x,$y,$len,(297-$y-$len),($left -join ','))
  }
  $expectedPairs = @((1..15|ForEach-Object{'{0:D2}' -f $_}))+@('16_1','16_2','16_3','16_4')
  if($total -ne 19 -or ($allPairs -join ',') -ne ($expectedPairs -join ',')){throw '有遗漏或重复词组'}
  $report += "Row pairs exact y alignment = $total; x starts 18mm and 113mm; 16mm gutter; no lost rows"
  $report | Tee-Object "$root\inspection.txt"
  if(Get-Command pdftoppm -ErrorAction SilentlyContinue){
    & pdftoppm -f 2 -l 2 -r 110 -png "$root\cross-practice.pdf" "$root\cross-preview"
    & pdftoppm -f 1 -l 1 -r 110 -png "$root\fold.pdf" "$root\fold-preview"
    & pdftoppm -f 5 -l 5 -r 110 -png "$root\fold.pdf" "$root\fold-preview"
  }
} finally {Pop-Location}
