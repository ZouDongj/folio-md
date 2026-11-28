param(
  [string]$ExePath = (Join-Path (Split-Path -Parent $PSScriptRoot) "release\win-unpacked\Folio.exe"),
  [string]$DocIconPath = (Join-Path (Split-Path -Parent $PSScriptRoot) "build\md-file.ico"),
  [string]$TxtIconPath = (Join-Path (Split-Path -Parent $PSScriptRoot) "build\txt-file.ico")
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path -LiteralPath $ExePath)) {
  Write-Error "找不到 Folio.exe：$ExePath"
  exit 1
}

$mdProgId = "Folio.Markdown"
$txtProgId = "Folio.Text"
$openCmd = "`"$ExePath`" `"%1`""
$appIconRef = "`"$ExePath`",0"
$mdIconRef = if (Test-Path -LiteralPath $DocIconPath) { "`"$DocIconPath`",0" } else { $appIconRef }
$txtIconRef = if (Test-Path -LiteralPath $TxtIconPath) { "`"$TxtIconPath`",0" } else { $mdIconRef }

# 1a. Register Folio.Markdown ProgID (M icon)
New-Item -Path "HKCU:\Software\Classes\$mdProgId" -Force | Out-Null
Set-ItemProperty -Path "HKCU:\Software\Classes\$mdProgId" -Name "(Default)" -Value "Markdown 文档 (Folio)"

New-Item -Path "HKCU:\Software\Classes\$mdProgId\DefaultIcon" -Force | Out-Null
Set-ItemProperty -Path "HKCU:\Software\Classes\$mdProgId\DefaultIcon" -Name "(Default)" -Value $mdIconRef

New-Item -Path "HKCU:\Software\Classes\$mdProgId\shell\open" -Force | Out-Null
Set-ItemProperty -Path "HKCU:\Software\Classes\$mdProgId\shell\open" -Name "(Default)" -Value "使用 Folio 打开"
Set-ItemProperty -Path "HKCU:\Software\Classes\$mdProgId\shell\open" -Name "Icon" -Value $appIconRef

New-Item -Path "HKCU:\Software\Classes\$mdProgId\shell\open\command" -Force | Out-Null
Set-ItemProperty -Path "HKCU:\Software\Classes\$mdProgId\shell\open\command" -Name "(Default)" -Value $openCmd

# 1b. Register Folio.Text ProgID (T icon for .txt files)
New-Item -Path "HKCU:\Software\Classes\$txtProgId" -Force | Out-Null
Set-ItemProperty -Path "HKCU:\Software\Classes\$txtProgId" -Name "(Default)" -Value "文本文档 (Folio)"

New-Item -Path "HKCU:\Software\Classes\$txtProgId\DefaultIcon" -Force | Out-Null
Set-ItemProperty -Path "HKCU:\Software\Classes\$txtProgId\DefaultIcon" -Name "(Default)" -Value $txtIconRef

New-Item -Path "HKCU:\Software\Classes\$txtProgId\shell\open" -Force | Out-Null
Set-ItemProperty -Path "HKCU:\Software\Classes\$txtProgId\shell\open" -Name "(Default)" -Value "使用 Folio 打开"
Set-ItemProperty -Path "HKCU:\Software\Classes\$txtProgId\shell\open" -Name "Icon" -Value $appIconRef

New-Item -Path "HKCU:\Software\Classes\$txtProgId\shell\open\command" -Force | Out-Null
Set-ItemProperty -Path "HKCU:\Software\Classes\$txtProgId\shell\open\command" -Name "(Default)" -Value $openCmd

# 2. Register Application entry for Windows "Open With" & Default Apps
$appKey = "HKCU:\Software\Classes\Applications\Folio.exe"
New-Item -Path $appKey -Force | Out-Null
Set-ItemProperty -Path $appKey -Name "FriendlyAppName" -Value "Folio Markdown Studio"

New-Item -Path "$appKey\DefaultIcon" -Force | Out-Null
Set-ItemProperty -Path "$appKey\DefaultIcon" -Name "(Default)" -Value $appIconRef

New-Item -Path "$appKey\shell\open\command" -Force | Out-Null
Set-ItemProperty -Path "$appKey\shell\open\command" -Name "(Default)" -Value $openCmd

New-Item -Path "$appKey\SupportedTypes" -Force | Out-Null
foreach ($ext in @(".md", ".markdown", ".mdown", ".mkd", ".mdx", ".txt")) {
  Set-ItemProperty -Path "$appKey\SupportedTypes" -Name $ext -Value ""
}

# 3. Associate .md/.markdown (M icon) and register .txt OpenWith (T icon)
foreach ($ext in @(".md", ".markdown")) {
  $extKey = "HKCU:\Software\Classes\$ext"
  New-Item -Path $extKey -Force | Out-Null
  Set-ItemProperty -Path $extKey -Name "(Default)" -Value $mdProgId
  Set-ItemProperty -Path $extKey -Name "PerceivedType" -Value "text"
  Set-ItemProperty -Path $extKey -Name "Content Type" -Value "text/markdown"

  New-Item -Path "$extKey\OpenWithProgids" -Force | Out-Null
  Set-ItemProperty -Path "$extKey\OpenWithProgids" -Name $mdProgId -Value ""
}

New-Item -Path "HKCU:\Software\Classes\.txt\OpenWithProgids" -Force | Out-Null
Set-ItemProperty -Path "HKCU:\Software\Classes\.txt\OpenWithProgids" -Name $txtProgId -Value ""

# 4. Register Capabilities so Folio appears in Windows Settings -> Default Apps for .md/.markdown/.txt
$capKey = "HKCU:\Software\Folio\Capabilities"
New-Item -Path $capKey -Force | Out-Null
Set-ItemProperty -Path $capKey -Name "ApplicationName" -Value "Folio"
Set-ItemProperty -Path $capKey -Name "ApplicationDescription" -Value "Claude-inspired local Markdown and text reader"

New-Item -Path "$capKey\FileAssociations" -Force | Out-Null
Set-ItemProperty -Path "$capKey\FileAssociations" -Name ".md" -Value $mdProgId
Set-ItemProperty -Path "$capKey\FileAssociations" -Name ".markdown" -Value $mdProgId
Set-ItemProperty -Path "$capKey\FileAssociations" -Name ".txt" -Value $txtProgId

New-Item -Path "HKCU:\Software\RegisteredApplications" -Force | Out-Null
Set-ItemProperty -Path "HKCU:\Software\RegisteredApplications" -Name "Folio" -Value "Software\Folio\Capabilities"

# 5. Notify Windows Explorer immediately to refresh icons & file associations
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class ShellNotify {
  [DllImport("shell32.dll", CharSet = CharSet.Auto, SetLastError = true)]
  public static extern void SHChangeNotify(uint wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);
}
"@
[ShellNotify]::SHChangeNotify(0x08000000, 0x0000, [IntPtr]::Zero, [IntPtr]::Zero)

Write-Host "OK: 已将 .md / .markdown 关联到 $ExePath"
