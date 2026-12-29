param([Parameter(Mandatory)][string]$Actual,[Parameter(Mandatory)][string]$Reference,[Parameter(Mandatory)][string]$CatalogMarkdown,[Parameter(Mandatory)][string]$Output)
$ErrorActionPreference='Stop'
$actualRoot=(Resolve-Path -LiteralPath $Actual).Path
$referenceRoot=(Resolve-Path -LiteralPath $Reference).Path
$catalogRows=@(Get-Content -LiteralPath $CatalogMarkdown -Encoding UTF8 | Where-Object {$_ -match '^\|\s*((?:Web|Android)?-\d+-\d+)\s*\|'})
$known=@{};foreach($line in $catalogRows){$cols=$line.Split('|');$id=$cols[1].Trim();if($known.ContainsKey($id)){throw "duplicate $id"};$known[$id]=@{Platform=$cols[2].Trim();Title=$cols[3].Trim();Prior=$cols[6].Trim()}}
if($known.Count -ne 109){throw "expected 109 catalog IDs, got $($known.Count)"}
$files=@(Get-ChildItem -LiteralPath $actualRoot -File -Filter '*.png')
$android=Join-Path $actualRoot 'android';if(Test-Path -LiteralPath $android){$files+=@(Get-ChildItem -LiteralPath $android -File -Filter '*.png')}
$raw=@(Import-Csv -LiteralPath (Join-Path $actualRoot 'differences.csv'))
Add-Type -AssemblyName System.Drawing
function SizeOf([string]$path){$im=[Drawing.Image]::FromFile($path);try{"$($im.Width)x$($im.Height)"}finally{$im.Dispose()}}
$results=foreach($line in $catalogRows){$id=$line.Split('|')[1].Trim();$record=$known[$id];$escaped=[regex]::Escape($id);$matched=@($files|Where-Object {$_.BaseName -match ('^(wv-)?'+$escaped+'(?:(?:-dark|-light)?(?:-candidate)?)$')});$paired=@($raw|Where-Object {$_.id -eq $id -and $_.actual -eq $_.reference -and $_.MAE -ne ''});$refs=@();foreach($theme in @('dark','light')){$sub=if($theme -eq 'dark'){'design'}else{'design-light'};$path=Join-Path $referenceRoot "$sub/$id.png";if(Test-Path -LiteralPath $path){$refs+="$theme $(SizeOf $path)"}};$status=if($paired.Count){'raw-diff-unreviewed'}elseif(@($matched|Where-Object {$_.BaseName -notlike '*-candidate'}).Count){'actual-capture-unpaired'}elseif($matched.Count){'candidate-only'}elseif($record.Prior -ne '—' -and $record.Prior -ne '-'){ 'prior-partial-evidence' }else{'not-captured'};[pscustomobject]@{id=$id;platform=$record.Platform;view=$record.Title;strictStatus='not-accepted';evidenceStatus=$status;rawPairCount=$paired.Count;referenceSize=($refs -join ';');actualEvidence=(@($matched|ForEach-Object {$rel=$_.FullName.Substring($actualRoot.Length+1).Replace('\','/');"$rel ($(SizeOf $_.FullName))"})-join ';');priorEvidence=$record.Prior}}
$results|Export-Csv -LiteralPath $Output -NoTypeInformation -Encoding utf8
$results|Group-Object evidenceStatus|Select-Object Name,Count|Format-Table