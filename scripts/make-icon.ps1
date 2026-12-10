# Genera resources\icon.png (64x64) para la bandeja de Lemo: el robotito dentro de un monitor
# (carcasa gris clara, pantalla oscura con ojos y sonrisa azules, antena y pie). Fondo transparente.
# Las formas son simples y con contorno marcado para que se distinga a 16 px.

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

# Rectángulo redondeado como GraphicsPath.
function New-RoundRect([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = 2 * $r
  $p.AddArc($x, $y, $d, $d, 180, 90)
  $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $p.CloseFigure()
  return $p
}

$casing = Get-Color "#E9EEF4"
$outline = Get-Color "#7C889B"
$screenColor = Get-Color "#101A2E"
$blue = Get-Color "#46C2FF"
$blueLight = Get-Color "#9BE0FF"

$outlinePen = New-Object System.Drawing.Pen $outline, 2.5
$casingBrush = New-Object System.Drawing.SolidBrush $casing
$screenBrush = New-Object System.Drawing.SolidBrush $screenColor
$blueBrush = New-Object System.Drawing.SolidBrush $blue
$blueLightBrush = New-Object System.Drawing.SolidBrush $blueLight

# Antena: palito y bombilla azul.
$antennaPen = New-Object System.Drawing.Pen $outline, 3.0
$g.DrawLine($antennaPen, 32.0, 14.0, 32.0, 6.0)
$g.FillEllipse($blueBrush, 27.5, 1.5, 9.0, 9.0)
$g.FillEllipse($blueLightBrush, 29.5, 3.0, 3.5, 3.5)

# Pie: cuello y base.
$neck = New-RoundRect 27.0 49.0 10.0 8.0 1.5
$g.FillPath($casingBrush, $neck); $g.DrawPath($outlinePen, $neck)
$base = New-RoundRect 18.0 56.0 28.0 6.0 3.0
$g.FillPath($casingBrush, $base); $g.DrawPath($outlinePen, $base)

# Carcasa del monitor.
$body = New-RoundRect 4.0 13.0 56.0 38.0 9.0
$g.FillPath($casingBrush, $body); $g.DrawPath($outlinePen, $body)

# Pantalla oscura.
$screenPath = New-RoundRect 9.5 18.0 45.0 28.0 5.0
$g.FillPath($screenBrush, $screenPath)

# Ojos (rectángulos redondeados azules) y sonrisa.
$eyeL = New-RoundRect 18.0 23.5 7.0 10.0 3.5
$eyeR = New-RoundRect 39.0 23.5 7.0 10.0 3.5
$g.FillPath($blueBrush, $eyeL); $g.FillPath($blueBrush, $eyeR)
$smilePen = New-Object System.Drawing.Pen $blue, 2.6
$smilePen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
$smilePen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
$g.DrawArc($smilePen, 26.0, 32.0, 12.0, 7.0, 20, 140)

$bmp.Save($outFile, [System.Drawing.Imaging.ImageFormat]::Png)

foreach ($o in @($outlinePen, $casingBrush, $screenBrush, $blueBrush, $blueLightBrush, $antennaPen, $neck, $base, $body, $screenPath, $eyeL, $eyeR, $smilePen)) { $o.Dispose() }
$g.Dispose()
$bmp.Dispose()

Write-Output "Icono generado: $outFile"
