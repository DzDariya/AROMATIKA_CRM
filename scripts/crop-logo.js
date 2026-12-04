'use strict';

/**
 * Разовый скрипт: вырезает круглую эмблему из фирменного логотипа
 * (assets/logo/logo_velvet.png из проекта сайта) — только чтение исходника.
 * Результат: public/img/logo-mark.png (квадрат с эмблемой, без словесного знака).
 *
 * Запуск: node scripts/crop-logo.js
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const SRC = 'F:\\OpenCode\\AROMATIKA\\assets\\logo\\logo_velvet.png';
const DST = path.join(__dirname, '..', 'public', 'img', 'logo-mark.png');

const ps = `
Add-Type -AssemblyName System.Drawing
$src = [System.Drawing.Image]::FromFile('${SRC}')
$bmp = New-Object System.Drawing.Bitmap($src)
$w = $bmp.Width; $h = $bmp.Height
# Строки, где непрозрачных пикселей больше половины ширины — это круг (словесный знак уже не такой).
$rows = @()
for ($y = 0; $y -lt $h; $y++) {
  $count = 0
  for ($x = 0; $x -lt $w; $x += 4) { if ($bmp.GetPixel($x, $y).A -gt 16) { $count++ } }
  if ($count -gt ($w / 8)) { $rows += $y }
}
$y0 = $rows[0]; $y1 = $rows[$rows.Count - 1]
# Горизонтальные границы круга внутри найденного диапазона.
$cols = @()
for ($x = 0; $x -lt $w; $x += 2) {
  for ($y = $y0; $y -le $y1; $y += 8) {
    if ($bmp.GetPixel($x, $y).A -gt 16) { $cols += $x; break }
  }
}
$x0 = $cols[0]; $x1 = $cols[$cols.Count - 1]
$cx = [int](($x0 + $x1) / 2); $cy = [int](($y0 + $y1) / 2)
$side = [Math]::Max($x1 - $x0, $y1 - $y0)
$side = [int]($side * 1.02)  # минимальный запас: словесный знак ниже не попадает
$sx = [Math]::Max(0, [Math]::Min($w - $side, $cx - [int]($side / 2)))
$sy = [Math]::Max(0, [Math]::Min($h - $side, $cy - [int]($side / 2)))
$rect = New-Object System.Drawing.Rectangle($sx, $sy, $side, $side)
$crop = $bmp.Clone($rect, $bmp.PixelFormat)
$out = New-Object System.Drawing.Bitmap(480, 480)
$g = [System.Drawing.Graphics]::FromImage($out)
$g.InterpolationMode = 'HighQualityBicubic'
$g.SmoothingMode = 'AntiAlias'
# Круглая маска: обрезаем всё, кроме эмблемы.
$path = New-Object System.Drawing.Drawing2D.GraphicsPath
$path.AddEllipse(0, 0, 479, 479)
$g.SetClip($path)
$g.DrawImage($crop, 0, 0, 480, 480)
$g.Dispose()
$out.Save('${DST}', [System.Drawing.Imaging.ImageFormat]::Png)
$out.Dispose(); $crop.Dispose(); $bmp.Dispose(); $src.Dispose()
Write-Output ("crop: x=" + $sx + " y=" + $sy + " side=" + $side)
`;

fs.mkdirSync(path.dirname(DST), { recursive: true });
const out = execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8' });
console.log(out.trim());
console.log('OK: ' + DST + ' [' + Math.round(fs.statSync(DST).size / 1024) + ' КБ]');
