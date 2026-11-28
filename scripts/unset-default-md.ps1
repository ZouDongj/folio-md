$ErrorActionPreference = "SilentlyContinue"

Remove-Item -Path "HKCU:\Software\Classes\Folio.Markdown" -Recurse -Force
Remove-Item -Path "HKCU:\Software\Classes\Folio.Text" -Recurse -Force
Remove-ItemProperty -Path "HKCU:\Software\Classes\.txt\OpenWithProgids" -Name "Folio.Text"
Remove-Item -Path "HKCU:\Software\Classes\Applications\Folio.exe" -Recurse -Force
Remove-Item -Path "HKCU:\Software\Folio" -Recurse -Force
Remove-ItemProperty -Path "HKCU:\Software\RegisteredApplications" -Name "Folio"

foreach ($ext in @(".md", ".markdown")) {
  $val = (Get-ItemProperty -Path "HKCU:\Software\Classes\$ext" -Name "(Default)" -ErrorAction SilentlyContinue)."(Default)"
  if ($val -eq "Folio.Markdown") {
    Remove-Item -Path "HKCU:\Software\Classes\$ext" -Recurse -Force
  }
}

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class ShellNotify {
  [DllImport("shell32.dll", CharSet = CharSet.Auto, SetLastError = true)]
  public static extern void SHChangeNotify(uint wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);
}
"@
[ShellNotify]::SHChangeNotify(0x08000000, 0x0000, [IntPtr]::Zero, [IntPtr]::Zero)

Write-Host "OK: 已移除 Folio 的 .md 文件关联"
