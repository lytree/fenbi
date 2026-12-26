# M6 独立合成渲染前置验收，无需服务、登录或真实题库。
param([string]$DesktopOutput = (Join-Path $PSScriptRoot '..\..\..\src\QBank.Desktop\bin\Debug\net10.0-windows10.0.19041.0'))
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
[Console]::OutputEncoding = [Text.UTF8Encoding]::new()
$repo=(Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
$assets=Join-Path (Resolve-Path -LiteralPath $DesktopOutput).Path 'rendering'
$typst=Join-Path $assets 'bin\typst.exe'
$fonts=Join-Path $assets 'fonts'
foreach($p in @($typst,(Join-Path $assets 'bin\render-svg.exe'),(Join-Path $fonts 'NotoSansSC-Regular.otf'),(Join-Path $fonts 'NotoSansSC-Bold.otf'))){
  if(!(Test-Path -LiteralPath $p)){throw "缺少渲染资产：$p"}
}
$null=Get-Command dotnet,pdfinfo,pdftotext,pdftoppm
$root=Join-Path ([IO.Path]::GetTempPath()) ('FenbiM6Render-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $root|Out-Null
Write-Output "M6 输出：$root"
foreach($name in @('M6Probe.csproj','Program.cs','StudyExportJobProbe.cs')){Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination (Join-Path $root $name)}
Copy-Item -LiteralPath (Join-Path $repo 'src\QBank.Rendering\TypstTemplates\study-fold.typ') -Destination $root
$renderer=Join-Path $root 'renderer'
& dotnet build (Join-Path $repo 'src\QBank.Rendering\QBank.Rendering.csproj') --nologo -o $renderer
if($LASTEXITCODE -ne 0){throw '渲染项目编译失败'}
& $typst --version
Push-Location $root
try {
  & dotnet run --project (Join-Path $root 'M6Probe.csproj') "-p:RendererAssembly=$renderer\QBank.Rendering.dll" -- $root $assets 2>&1|Tee-Object "$root\projection-render.txt"
  if($LASTEXITCODE -ne 0){throw '冻结选材投影或真实整卷渲染失败'}
  @('#import "study-fold.typ": study-fold-document','#study-fold-document(json("fixture.json"))')|Set-Content -LiteralPath "$root\fold.typ" -Encoding UTF8
  & $typst compile --root $root --font-path $fonts "$root\fold.typ" "$root\fold.pdf"
  if($LASTEXITCODE -ne 0){throw '未预拆长文 PDF 排版失败'}
  & $typst compile --format svg --root $root --font-path $fonts "$root\fold.typ" "$root\fold-page-{p}.svg"
  if($LASTEXITCODE -ne 0){throw '折页 SVG 排版失败'}
  $report=@()
  foreach($name in @('redo','review','fold')){
    $info=& pdfinfo -box "$root\$name.pdf"
    $m=[regex]::Match(($info -join "`n"),'(?m)^Pages:\s+(\d+)\s*$')
    if(!$m.Success -or ($info -join "`n") -notmatch '(?m)^Page size:.*595\.27\d?\s+x\s+841\.89\d?\s+pts\s+\(A4\)'){throw "$name 非 A4 或页数不可读"}
    $n=[int]$m.Groups[1].Value
    & pdftotext -layout -enc UTF-8 "$root\$name.pdf" "$root\$name.txt"
    if($LASTEXITCODE -ne 0){throw "$name 文字层读取失败"}
    $report+="$name PDF: $n pages A4"
    if($name -eq 'fold'){$foldPages=$n;continue}
    $t=Get-Content -Raw -Encoding UTF8 "$root\$name.txt"
    $q=@([regex]::Matches($t,'PAPER_[AB]_Q\d+')|ForEach-Object Value)
    $a=@([regex]::Matches($t,'ROW_A_\d+')|ForEach-Object Value)
    $b=@([regex]::Matches($t,'ROW_B_\d+')|ForEach-Object Value)
    if(($q -join ',') -ne 'PAPER_A_Q01,PAPER_A_Q02,PAPER_B_Q01' -or
       ($a -join ',') -ne ((1..52|ForEach-Object{'ROW_A_{0:D2}' -f $_}) -join ',') -or
       ($b -join ',') -ne ((1..13|ForEach-Object{'ROW_B_{0:D2}' -f $_}) -join ',')){throw "$name 原始题次或材料顺序错误"}
    $secrets=[regex]::Matches($t,'SECRET_[AB]\d|EXPLAIN_[AB]\d').Count
    $expectedSecrets=if($name -eq 'redo'){0}else{6}
    if($secrets -ne $expectedSecrets -or $t.Contains('HIDDEN_') -or $t.Contains('图片未导入') -or
       [regex]::Matches($t,'MATERIAL_A').Count -ne 1 -or [regex]::Matches($t,'MATERIAL_B').Count -ne 1){throw "$name 答案/材料/媒体验收失败"}
    $report+="$name ordered questions=3, 52 table rows once, 13 paragraphs, two versions, answer markers=$secrets, hidden fields=0"
  }
  function Numbers([string]$s){[regex]::Matches($s,'[-+]?\d+(?:\.\d+)?')|ForEach-Object{[double]::Parse($_.Value,[cultureinfo]::InvariantCulture)}}
  $text=Get-Content -Raw -Encoding UTF8 "$root\fold.txt"
  $expect=Get-Content -Raw -Encoding UTF8 "$root\fold-expect.json"|ConvertFrom-Json
  $tokensA=@([regex]::Matches($text,'LONGA\d{4}')|ForEach-Object Value)
  $tokensB=@([regex]::Matches($text,'LONGB\d{4}')|ForEach-Object Value)
  if(($tokensA -join ',') -ne ($expect.expectedLeft -join ',') -or ($tokensB -join ',') -ne ($expect.expectedRight -join ',')){
    throw '超长未预拆段落发生文字标记遗漏、重复或顺序错误'
  }
  foreach($tail in @('LONGTAIL','IMAGERIGHT','LASTLEFT','LASTRIGHT')){
    if([regex]::Matches($text,$tail).Count -ne 1){throw "内容缺失或重复: $tail"}
  }
  $pages=$text -split [char]12
  $allPairs=@();$maxYDelta=0.0;$imagePage=0;$lastPage=0;$imageCount=0;$imageWidthMm=0.0;$imageHeightMm=0.0
  for($i=1;$i -le $foldPages;$i++){
    [xml]$svg=Get-Content -Raw "$root\fold-page-$i.svg"
    $line=$svg.SelectSingleNode("//*[local-name()='path' and @stroke-dasharray]")
    $xy=@(Numbers $line.transform);$dim=@(Numbers $line.d)
    $x=$xy[0]*25.4/72;$y=$xy[1]*25.4/72;$len=$dim[-1]*25.4/72
    if([math]::Abs($x-105)-gt 0.01 -or [math]::Abs($y-18)-gt 0.01 -or [math]::Abs($len-261)-gt 0.01){throw "折线错位：页 $i"}
    function Labels($side,$p){
      @([regex]::Matches($p,"(?<n>\d+)\s*$side(?:\s*（第\s*(?<p>\d+)\s*/\s*(?<t>\d+)\s*段）)?")|ForEach-Object{
        if($_.Groups['p'].Success){"$($_.Groups['n'].Value):$($_.Groups['p'].Value)/$($_.Groups['t'].Value)"}else{$_.Groups['n'].Value}
      })
    }
    $left=@(Labels '词面' $pages[$i-1]);$right=@(Labels '释义' $pages[$i-1])
    if(($left -join ',') -ne ($right -join ',')){throw "左右词组未同时分页：页 $i"}
    $rows=@($svg.DocumentElement.ChildNodes|Where-Object{
      if($_.LocalName -ne 'g' -or $_.transform -notmatch '^translate\('){return $false}
      $r=@(Numbers $_.transform)
      $r.Count -eq 2 -and [math]::Abs($r[0]*25.4/72-18)-le 0.01
    })
    if($rows.Count -ne $left.Count){throw "SVG 词组行数与 PDF 不匹配，页 $i"}
    foreach($row in $rows){
      $l=$row.ChildNodes[0];$r=$row.ChildNodes[1]
      $rx=@(Numbers $r.transform);$lr=@(Numbers $l.ChildNodes[0].transform);$rr=@(Numbers $r.ChildNodes[0].transform)
      if($l.transform -or $rx.Count -ne 1 -or [math]::Abs($rx[0]*25.4/72-95)-gt 0.01 -or $lr.Count-ne $rr.Count){throw "左右栏位置错误，页 $i"}
      $delta=[math]::Abs(($lr[-1]-$rr[-1])*25.4/72);$maxYDelta=[math]::Max($maxYDelta,$delta)
      if($delta -gt 0.01){throw "左右标题基线不等高，页 $i"}
      $pos=@(Numbers $row.transform);$bottom=@(Numbers $row.ChildNodes[2].transform)
      if($pos[1]*25.4/72 -lt 17.99 -or ($pos[1]+$bottom[-1])*25.4/72 -gt 279.01){throw "行组超出正文边距，页 $i"}
    }
    $embeddedImages=@($svg.SelectNodes("//*[local-name()='image']"))
    if($embeddedImages.Count){
      $imageCount+=$embeddedImages.Count
      if(!$pages[$i-1].Contains('IMAGERIGHT') -or $embeddedImages.Count -ne 1){throw "图片被拆页或位置错误，页 $i"}
      $imageWidthMm=[double]::Parse($embeddedImages[0].width,[cultureinfo]::InvariantCulture)*25.4/72
      $imageHeightMm=[double]::Parse($embeddedImages[0].height,[cultureinfo]::InvariantCulture)*25.4/72
      if([math]::Abs($imageWidthMm/$imageHeightMm-0.2)-gt 0.0001 -or $imageWidthMm-gt 79.01 -or $imageHeightMm-gt 244.01){throw '高图缩放宽高比或边界错误'}
    }
    if($pages[$i-1].Contains('IMAGERIGHT')){$imagePage=$i}
    if($pages[$i-1].Contains('LASTLEFT')){$lastPage=$i}
    $allPairs+=$left
    $report+=("fold page {0}: fold x={1:F3}mm; pairs [{2}]" -f $i,$x,($left -join ','))
  }
  $longParts=@($allPairs|Where-Object{$_ -match '^16:'})
  if($longParts.Count -lt 2 -or $imagePage -eq 0 -or $lastPage -eq 0){throw '超长段未自动分页或图片/尾行缺失'}
  if($imageCount-ne 1){throw '应恰有 1 张完整不可拆图'}
  $report+=("fold image: {0:F3}x{1:F3}mm, original ratio 1:5 preserved" -f $imageWidthMm,$imageHeightMm)
  $expected=@(1..15|ForEach-Object{[string]$_})+@(1..$longParts.Count|ForEach-Object{"16:$_/$($longParts.Count)"})+@('17','18')
  if(($allPairs -join ',') -ne ($expected -join ',')){throw "词组序号、续页段号错误：$allPairs"}
  $report+=("fold aligned pairs={0}, max baseline delta={1:F3}mm; long group parts={2}; tokens left={3}, right={4}; image page={5}" -f $allPairs.Count,$maxYDelta,$longParts.Count,$tokensA.Count,$tokensB.Count,$imagePage)
  foreach($case in @('unreadable','missing','invalid')){
    @('#import "study-fold.typ": study-fold-document',('#study-fold-document(json("fold-{0}.json"))' -f $case))|Set-Content -LiteralPath "$root\reject-$case.typ" -Encoding UTF8
    & $typst compile --root $root --font-path $fonts "$root\reject-$case.typ" "$root\reject-$case.pdf" 2>&1|Set-Content -LiteralPath "$root\reject-$case.log" -Encoding UTF8
    if($LASTEXITCODE -eq 0 -or (Test-Path -LiteralPath "$root\reject-$case.pdf")){throw "异常图片被静默接受：$case"}
    $report+="rejected unsafe image case: $case"
  }
  $report|Tee-Object "$root\inspection.txt"
  & pdftoppm -f 1 -l $foldPages -r 100 -png "$root\fold.pdf" "$root\fold-preview"
  & pdftoppm -f 1 -l 3 -r 90 -png "$root\redo.pdf" "$root\redo-preview"
  & pdftoppm -f 1 -l 3 -r 90 -png "$root\review.pdf" "$root\review-preview"
  if($LASTEXITCODE -ne 0){throw 'PDF 栅格预览失败'}
} finally {Pop-Location}
