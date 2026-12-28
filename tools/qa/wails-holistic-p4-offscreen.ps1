
param([int]$QaPid)
$ErrorActionPreference='Stop'
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class OffscreenQa {
 public delegate bool EnumProc(IntPtr h,IntPtr l);
 [StructLayout(LayoutKind.Sequential)]public struct RECT{public int Left,Top,Right,Bottom;}
 [DllImport("user32.dll")]public static extern bool EnumWindows(EnumProc p,IntPtr l);
 [DllImport("user32.dll")]public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
 [DllImport("user32.dll")]public static extern int GetWindowText(IntPtr h,StringBuilder b,int n);
 [DllImport("user32.dll")]public static extern bool GetWindowRect(IntPtr h,out RECT r);
 [DllImport("user32.dll")]public static extern bool SetWindowPos(IntPtr h,IntPtr h2,int x,int y,int cx,int cy,uint f);
 [DllImport("user32.dll")]public static extern bool ShowWindowAsync(IntPtr h,int cmd);
 [DllImport("user32.dll")]public static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")]public static extern IntPtr GetForegroundWindow();
 public static IntPtr Find(uint pid) {
  IntPtr result=IntPtr.Zero;
  EnumWindows((h,l)=>{uint p;GetWindowThreadProcessId(h,out p);if(p!=pid)return true;
   var b=new StringBuilder(512);GetWindowText(h,b,b.Capacity);if(b.ToString().Length==0)return true;
   RECT r;GetWindowRect(h,out r);if(r.Right-r.Left>=500&&r.Bottom-r.Top>=400){result=h;return false;}return true;},IntPtr.Zero);
  return result;
 }
}
"@
$h=[OffscreenQa]::Find([uint32]$QaPid)
if($h -eq [IntPtr]::Zero){throw "no QA native window"}
$fg=[OffscreenQa]::GetForegroundWindow()
# Only the QA process HWND; do not activate it, and verify it is outside the display.
$ok=[OffscreenQa]::SetWindowPos($h,[IntPtr]::Zero,-30000,-30000,1420,860,0x0014)
if(-not $ok){throw 'failed to move QA native window'}
$r=New-Object OffscreenQa+RECT
[void][OffscreenQa]::GetWindowRect($h,[ref]$r)
if($r.Right -ge -20000 -or $r.Bottom -ge -20000){throw 'QA window not safely offscreen'}
[void][OffscreenQa]::ShowWindowAsync($h,4)
Start-Sleep -Milliseconds 150
[void][OffscreenQa]::GetWindowRect($h,[ref]$r)
if($r.Right -ge -20000 -or $r.Bottom -ge -20000 -or [OffscreenQa]::GetForegroundWindow() -eq $h){[void][OffscreenQa]::ShowWindowAsync($h,0);throw 'QA window moved onscreen or focused; rehidden'}
[pscustomobject]@{qaWindow=$h.ToInt64();qaPid=$QaPid;left=$r.Left;top=$r.Top;right=$r.Right;bottom=$r.Bottom;visible=[OffscreenQa]::IsWindowVisible($h);foregroundUnchanged=([OffscreenQa]::GetForegroundWindow() -eq $fg)}|ConvertTo-Json -Compress
