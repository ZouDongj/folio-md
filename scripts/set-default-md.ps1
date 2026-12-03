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

function Initialize-RegistryKey([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) {
    New-Item -Path $Path -Force | Out-Null
  }
}

$mdProgId = "Folio.Markdown"
$txtProgId = "Folio.Text"
$openCmd = "`"$ExePath`" `"%1`""
$appIconRef = "`"$ExePath`",0"
$mdIconRef = if (Test-Path -LiteralPath $DocIconPath) { "`"$DocIconPath`",0" } else { $appIconRef }
$txtIconRef = if (Test-Path -LiteralPath $TxtIconPath) { "`"$TxtIconPath`",0" } else { $mdIconRef }

# 1a. Register Folio.Markdown ProgID (M icon)
Initialize-RegistryKey "HKCU:\Software\Classes\$mdProgId"
Set-ItemProperty -Path "HKCU:\Software\Classes\$mdProgId" -Name "(Default)" -Value "Markdown 文档 (Folio)"

Initialize-RegistryKey "HKCU:\Software\Classes\$mdProgId\DefaultIcon"
Set-ItemProperty -Path "HKCU:\Software\Classes\$mdProgId\DefaultIcon" -Name "(Default)" -Value $mdIconRef

Initialize-RegistryKey "HKCU:\Software\Classes\$mdProgId\shell\open"
Set-ItemProperty -Path "HKCU:\Software\Classes\$mdProgId\shell\open" -Name "(Default)" -Value "使用 Folio 打开"
Set-ItemProperty -Path "HKCU:\Software\Classes\$mdProgId\shell\open" -Name "Icon" -Value $appIconRef

Initialize-RegistryKey "HKCU:\Software\Classes\$mdProgId\shell\open\command"
Set-ItemProperty -Path "HKCU:\Software\Classes\$mdProgId\shell\open\command" -Name "(Default)" -Value $openCmd

# 1b. Register Folio.Text ProgID (T icon for .txt files)
Initialize-RegistryKey "HKCU:\Software\Classes\$txtProgId"
Set-ItemProperty -Path "HKCU:\Software\Classes\$txtProgId" -Name "(Default)" -Value "文本文档 (Folio)"

Initialize-RegistryKey "HKCU:\Software\Classes\$txtProgId\DefaultIcon"
Set-ItemProperty -Path "HKCU:\Software\Classes\$txtProgId\DefaultIcon" -Name "(Default)" -Value $txtIconRef

Initialize-RegistryKey "HKCU:\Software\Classes\$txtProgId\shell\open"
Set-ItemProperty -Path "HKCU:\Software\Classes\$txtProgId\shell\open" -Name "(Default)" -Value "使用 Folio 打开"
Set-ItemProperty -Path "HKCU:\Software\Classes\$txtProgId\shell\open" -Name "Icon" -Value $appIconRef

Initialize-RegistryKey "HKCU:\Software\Classes\$txtProgId\shell\open\command"
Set-ItemProperty -Path "HKCU:\Software\Classes\$txtProgId\shell\open\command" -Name "(Default)" -Value $openCmd

# 2. Register Application entry for Windows "Open With" & Default Apps
$appKey = "HKCU:\Software\Classes\Applications\Folio.exe"
Initialize-RegistryKey $appKey
Set-ItemProperty -Path $appKey -Name "FriendlyAppName" -Value "Folio Markdown Studio"

Initialize-RegistryKey "$appKey\DefaultIcon"
Set-ItemProperty -Path "$appKey\DefaultIcon" -Name "(Default)" -Value $appIconRef

Initialize-RegistryKey "$appKey\shell\open\command"
Set-ItemProperty -Path "$appKey\shell\open\command" -Name "(Default)" -Value $openCmd

Initialize-RegistryKey "$appKey\SupportedTypes"
foreach ($ext in @(".md", ".markdown", ".mdown", ".mkd", ".mdx", ".txt")) {
  Set-ItemProperty -Path "$appKey\SupportedTypes" -Name $ext -Value ""
}

# 3. Associate .md/.markdown (M icon) and register .txt OpenWith (T icon)
foreach ($ext in @(".md", ".markdown")) {
  $extKey = "HKCU:\Software\Classes\$ext"
  Initialize-RegistryKey $extKey
  $currentDefault = (Get-Item -LiteralPath $extKey).GetValue("")
  $savedDefaults = "HKCU:\Software\Folio\AssociationDefaults"
  if ($currentDefault -and $currentDefault -ne $mdProgId) {
    Initialize-RegistryKey $savedDefaults
    Set-ItemProperty -LiteralPath $savedDefaults -Name $ext -Value $currentDefault
  } elseif (-not $currentDefault) {
    Remove-ItemProperty -LiteralPath $savedDefaults -Name $ext -ErrorAction SilentlyContinue
  }
  Set-ItemProperty -Path $extKey -Name "(Default)" -Value $mdProgId

  Initialize-RegistryKey "$extKey\OpenWithProgids"
  Set-ItemProperty -Path "$extKey\OpenWithProgids" -Name $mdProgId -Value ""
}

Initialize-RegistryKey "HKCU:\Software\Classes\.txt\OpenWithProgids"
Set-ItemProperty -Path "HKCU:\Software\Classes\.txt\OpenWithProgids" -Name $txtProgId -Value ""

# 4. Register Capabilities so Folio appears in Windows Settings -> Default Apps for .md/.markdown/.txt
$capKey = "HKCU:\Software\Folio\Capabilities"
Initialize-RegistryKey $capKey
Set-ItemProperty -Path $capKey -Name "ApplicationName" -Value "Folio"
Set-ItemProperty -Path $capKey -Name "ApplicationDescription" -Value "Claude-inspired local Markdown and text reader"

Initialize-RegistryKey "$capKey\FileAssociations"
Set-ItemProperty -Path "$capKey\FileAssociations" -Name ".md" -Value $mdProgId
Set-ItemProperty -Path "$capKey\FileAssociations" -Name ".markdown" -Value $mdProgId
Set-ItemProperty -Path "$capKey\FileAssociations" -Name ".txt" -Value $txtProgId

Initialize-RegistryKey "HKCU:\Software\RegisteredApplications"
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
