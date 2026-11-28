$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$iconPath = Join-Path $root "build\icon.png"
$sidebarOut = Join-Path $root "build\installerSidebar.bmp"
$headerOut = Join-Path $root "build\installerHeader.bmp"
$sidebarPreview = Join-Path $root "build\installerSidebar.png"
$headerPreview = Join-Path $root "build\installerHeader.png"

if (-not (Test-Path -LiteralPath $iconPath)) {
  Write-Error "Missing build/icon.png"
  exit 1
}

function Save-Bmp24([System.Drawing.Bitmap]$src, [string]$outPath) {
  $bmp24 = New-Object System.Drawing.Bitmap($src.Width, $src.Height, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp24)
  $g.DrawImage($src, 0, 0, $src.Width, $src.Height)
  $g.Dispose()
  $bmp24.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Bmp)
  $bmp24.Dispose()
}

$iconImg = [System.Drawing.Image]::FromFile($iconPath)

try {
  # =====================================================================
  # 1. Installer Sidebar (164 x 314, rendered at 2x then high-quality downsampled)
  # =====================================================================
  $sw = 164; $sh = 314; $scale = 2
  $hiSide = New-Object System.Drawing.Bitmap(($sw * $scale), ($sh * $scale), [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($hiSide)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit

  # Warm archival paper vertical gradient (#FAF8F3 -> #EFECE2)
  $bgRect = New-Object System.Drawing.Rectangle(0, 0, ($sw * $scale), ($sh * $scale))
  $bgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    $bgRect,
    [System.Drawing.Color]::FromArgb(250, 248, 243),
    [System.Drawing.Color]::FromArgb(238, 234, 223),
    90.0
  )
  $g.FillRectangle($bgBrush, $bgRect)
  $bgBrush.Dispose()

  # Subtle top terracotta editorial rule
  $accentBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(201, 100, 66))
  $g.FillRectangle($accentBrush, 0, 0, ($sw * $scale), (4 * $scale))

  # Subtle editorial page frame inset lines for quiet archival texture
  $framePen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(22, 20, 20, 19), (1 * $scale))
  $g.DrawRectangle($framePen, (12 * $scale), (16 * $scale), (($sw - 24) * $scale), (($sh - 32) * $scale))
  $framePen.Dispose()

  # Right edge crisp 1px separator meeting the wizard pane
  $sepPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(218, 212, 198), (1 * $scale))
  $g.DrawLine($sepPen, (($sw * $scale) - 1), 0, (($sw * $scale) - 1), ($sh * $scale))
  $sepPen.Dispose()

  # Soft ambient glow behind Folio icon
  $glowBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(18, 201, 100, 66))
  $g.FillEllipse($glowBrush, (34 * $scale), (56 * $scale), (96 * $scale), (96 * $scale))
  $glowBrush.Dispose()

  # Draw Folio tactile icon centered
  $iconSize = 72 * $scale
  $iconX = (($sw * $scale) - $iconSize) / 2
  $iconY = 66 * $scale
  $g.DrawImage($iconImg, $iconX, $iconY, $iconSize, $iconSize)

  # Serif wordmark "Folio"
  $centerFmt = New-Object System.Drawing.StringFormat
  $centerFmt.Alignment = [System.Drawing.StringAlignment]::Center

  $titleFont = New-Object System.Drawing.Font("Georgia", (21 * $scale), [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
  $titleBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(20, 20, 19))
  $g.DrawString("Folio", $titleFont, $titleBrush, ($sw * $scale / 2.0), (150 * $scale), $centerFmt)
  $titleFont.Dispose()
  $titleBrush.Dispose()

  # Short centered terracotta rule
  $g.FillRectangle($accentBrush, (70 * $scale), (186 * $scale), (24 * $scale), (2 * $scale))
  $accentBrush.Dispose()

  # Chinese editorial tagline
  $subFont = New-Object System.Drawing.Font("Microsoft YaHei UI", (11.5 * $scale), [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
  $subBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(104, 101, 94))
  $g.DrawString("安静阅读 · 专注书写", $subFont, $subBrush, ($sw * $scale / 2.0), (199 * $scale), $centerFmt)
  $subFont.Dispose()
  $subBrush.Dispose()

  # Quiet bottom caption
  $metaFont = New-Object System.Drawing.Font("Segoe UI", (9.5 * $scale), [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
  $metaBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(148, 143, 134))
  $g.DrawString("Local Markdown Studio", $metaFont, $metaBrush, ($sw * $scale / 2.0), (264 * $scale), $centerFmt)
  $g.DrawString("v1.0.0", $metaFont, $metaBrush, ($sw * $scale / 2.0), (279 * $scale), $centerFmt)
  $metaFont.Dispose()
  $metaBrush.Dispose()
  $centerFmt.Dispose()
  $g.Dispose()

  # Downsample cleanly to exact 164 x 314
  $finalSide = New-Object System.Drawing.Bitmap($sw, $sh, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $gs = [System.Drawing.Graphics]::FromImage($finalSide)
  $gs.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $gs.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $gs.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $gs.DrawImage($hiSide, 0, 0, $sw, $sh)
  $gs.Dispose()
  $hiSide.Dispose()

  Save-Bmp24 $finalSide $sidebarOut
  $finalSide.Dispose()

  # =====================================================================
  # 2. Installer Header (150 x 57, rendered at 2x then high-quality downsampled)
  # =====================================================================
  $hw = 150; $hh = 57
  $hiHead = New-Object System.Drawing.Bitmap(($hw * $scale), ($hh * $scale), [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $gh = [System.Drawing.Graphics]::FromImage($hiHead)
  $gh.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $gh.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $gh.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $gh.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit

  # Pure white background seamlessly blending into MUI2 header strip (no partial top rule)
  $gh.Clear([System.Drawing.Color]::White)

  # Crisp Folio icon + serif wordmark right-aligned with breathing room
  $hIconSize = 32 * $scale
  $gh.DrawImage($iconImg, (44 * $scale), (12 * $scale), $hIconSize, $hIconSize)

  $hFont = New-Object System.Drawing.Font("Georgia", (18 * $scale), [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
  $hBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(20, 20, 19))
  $gh.DrawString("Folio", $hFont, $hBrush, (83 * $scale), (17 * $scale))
  $hFont.Dispose()
  $hBrush.Dispose()
  $gh.Dispose()

  $finalHead = New-Object System.Drawing.Bitmap($hw, $hh, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $gh2 = [System.Drawing.Graphics]::FromImage($finalHead)
  $gh2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $gh2.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $gh2.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $gh2.DrawImage($hiHead, 0, 0, $hw, $hh)
  $gh2.Dispose()
  $hiHead.Dispose()

  Save-Bmp24 $finalHead $headerOut
  $finalHead.Dispose()

  Write-Host "Generated installerSidebar.bmp (164x314) and installerHeader.bmp (150x57)"
} finally {
  $iconImg.Dispose()
}
