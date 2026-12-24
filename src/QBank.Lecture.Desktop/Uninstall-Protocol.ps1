# Removes only the exact handler installed for the specified application path.
[CmdletBinding(SupportsShouldProcess)]
param([Parameter(Mandatory)][string]$Executable)
$ErrorActionPreference='Stop'
$exe=[IO.Path]::GetFullPath($Executable)
if([IO.Path]::GetFileName($exe) -ne 'QBank.Lecture.exe'){throw 'Specify the registered QBank.Lecture.exe path.'}
$root='HKCU:\Software\Classes\qbank-lecture'
if(!(Test-Path -LiteralPath $root)){Write-Output 'No association registered.';return}
$key=Get-Item -LiteralPath $root
$marker=$key.GetValue('QBankLectureOwner','')
$commandKey=Get-Item -LiteralPath (Join-Path $root 'shell\open\command') -ErrorAction SilentlyContinue
$expected='"'+$exe+'" "%1"'
if($marker -ne $exe -or $null -eq $commandKey -or $commandKey.GetValue('') -ne $expected){throw 'Association does not belong to this executable. Not removing it.'}
if($PSCmdlet.ShouldProcess($root,'Remove exact current-user QBank Lecture URI handler')){Remove-Item -LiteralPath $root -Recurse}
