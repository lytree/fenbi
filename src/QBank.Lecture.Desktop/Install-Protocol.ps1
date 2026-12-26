# Explicit opt-in only. Run from a trusted build/install location.
[CmdletBinding(SupportsShouldProcess)]
param([Parameter(Mandatory)][string]$Executable)
$ErrorActionPreference='Stop'
$exe=(Resolve-Path -LiteralPath $Executable).ProviderPath
if([IO.Path]::GetFileName($exe) -ne 'QBank.Lecture.exe' -or !(Test-Path -LiteralPath $exe -PathType Leaf)){throw 'Select QBank.Lecture.exe from the intended installation.'}
$root='HKCU:\Software\Classes\qbank-lecture'
$cmd='"'+$exe+'" "%1"'
if(Test-Path -LiteralPath $root){
  $key=Get-Item -LiteralPath $root
  $marker=$key.GetValue('QBankLectureOwner','')
  $commandKey=Get-Item -LiteralPath (Join-Path $root 'shell\open\command') -ErrorAction SilentlyContinue
  if($marker -ne $exe -or $null -eq $commandKey -or $commandKey.GetValue('') -ne $cmd){throw 'Existing handler differs. Not overwriting another association.'}
  Write-Output 'Already registered for this executable.'
  return
}
if(Test-Path -LiteralPath 'HKLM:\Software\Classes\qbank-lecture'){throw 'Machine-level association exists. Not overriding it.'}
if($PSCmdlet.ShouldProcess($root,'Register current-user QBank Lecture URI handler')){
  New-Item -Path $root -Force|Out-Null
  Set-Item -LiteralPath $root -Value 'URL: Fenbi Lecture'
  New-ItemProperty -LiteralPath $root -Name 'URL Protocol' -Value '' -PropertyType String -Force|Out-Null
  New-ItemProperty -LiteralPath $root -Name 'QBankLectureOwner' -Value $exe -PropertyType String -Force|Out-Null
  New-Item -Path (Join-Path $root 'shell') -Force|Out-Null
  New-Item -Path (Join-Path $root 'shell\open') -Force|Out-Null
  $sub=New-Item -Path (Join-Path $root 'shell\open\command') -Force
  Set-Item -LiteralPath $sub.PSPath -Value $cmd
}
