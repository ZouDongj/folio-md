$ErrorActionPreference = "SilentlyContinue"

Remove-Item -Path "HKCU:\Software\Classes\Folio.Markdown" -Recurse -Force
Remove-Item -Path "HKCU:\Software\Classes\Folio.Text" -Recurse -Force
Remove-Item -Path "HKCU:\Software\Classes\Applications\Folio.exe" -Recurse -Force
Remove-Item -LiteralPath "HKCU:\Software\Folio\Capabilities" -Recurse -Force
Remove-ItemProperty -Path "HKCU:\Software\RegisteredApplications" -Name "Folio"

$savedDefaults = Get-Item -LiteralPath "HKCU:\Software\Folio\AssociationDefaults"
foreach ($ext in @(".md", ".markdown", ".mdown", ".mkd", ".mdx", ".txt")) {
  $progId = if ($ext -eq ".txt") { "Folio.Text" } else { "Folio.Markdown" }
  $extKey = "HKCU:\Software\Classes\$ext"
  Remove-ItemProperty -LiteralPath "$extKey\OpenWithProgids" -Name $progId
  $val = (Get-ItemProperty -LiteralPath $extKey -Name "(Default)" -ErrorAction SilentlyContinue)."(Default)"
  if ($val -eq $progId) {
    $previous = if ($savedDefaults) { $savedDefaults.GetValue($ext) }
    if ($previous) {
      Set-ItemProperty -LiteralPath $extKey -Name "(Default)" -Value $previous
    } else {
      Remove-ItemProperty -LiteralPath $extKey -Name "(Default)"
    }
  }
}
Remove-Item -LiteralPath "HKCU:\Software\Folio\AssociationDefaults" -Force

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
