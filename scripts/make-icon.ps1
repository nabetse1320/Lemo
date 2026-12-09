# Genera resources\icon.png (64x64) para la bandeja de Lemo: círculo verde lima con contorno,
# hoja verde oscuro arriba y dos ojos blancos con pupilas. Fondo transparente.

Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$outDir = Join-Path $root "resources"
$outFile = Join-Path $outDir "icon.png"
if (-not (Test-Path $outDir)) { New-Item -ItemType Directory -Path $outDir | Out-Null }

$size = 64
$bmp = New-Object System.Drawing.Bitmap $size, $size, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.Clear([System.Drawing.Color]::Transparent)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality

function Get-Color([string]$hex) {
  return [System.Drawing.ColorTranslator]::FromHtml($hex)
}

$lime = Get-Color "#9BD43A"
$limeDark = Get-Color "#6FA82A"
$leaf = Get-Color "#2E6B1F"
$white = [System.Drawing.Color]::White
$pupil = Get-Color "#1E1E1E"

# Leaf (arriba, detrás del cuerpo): elipse rotada.
$leafState = $g.Save()
$g.TranslateTransform(35.0, 9.0)
$g.RotateTransform(-35.0)
$leafBrush = New-Object System.Drawing.SolidBrush $leaf
$g.FillEllipse($leafBrush, -8.0, -4.5, 16.0, 9.0)
$leafPen = New-Object System.Drawing.Pen $leaf, 1.0
$g.DrawLine($leafPen, -6.0, 0.0, 5.0, 0.0)
$g.Restore($leafState)

# Cuerpo: círculo centrado con contorno.
$bodyRect = New-Object System.Drawing.RectangleF 6.0, 14.0, 52.0, 52.0
$bodyBrush = New-Object System.Drawing.SolidBrush $lime
$g.FillEllipse($bodyBrush, $bodyRect)
$outlinePen = New-Object System.Drawing.Pen $limeDark, 3.0
$g.DrawEllipse($outlinePen, 7.5, 15.5, 49.0, 49.0)

# Ojos blancos.
$eyeBrush = New-Object System.Drawing.SolidBrush $white
$g.FillEllipse($eyeBrush, 17.0, 27.0, 11.0, 13.0)
$g.FillEllipse($eyeBrush, 36.0, 27.0, 11.0, 13.0)

# Pupilas oscuras (ligeramente hacia la derecha/abajo).
$pupilBrush = New-Object System.Drawing.SolidBrush $pupil
$g.FillEllipse($pupilBrush, 21.0, 32.0, 5.5, 6.5)
$g.FillEllipse($pupilBrush, 40.0, 32.0, 5.5, 6.5)

$bmp.Save($outFile, [System.Drawing.Imaging.ImageFormat]::Png)

$leafBrush.Dispose(); $leafPen.Dispose(); $bodyBrush.Dispose(); $outlinePen.Dispose()
$eyeBrush.Dispose(); $pupilBrush.Dispose()
$g.Dispose()
$bmp.Dispose()

Write-Output "Icono generado: $outFile"
