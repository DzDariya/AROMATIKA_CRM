'use strict';

/**
 * Разовый скрипт: из public/img/logo-mark.png (круглая эмблема) делает три
 * оттенённые копии в палитре «живого логотипа» — тёплый бежевый, пудрово-розовый,
 * фисташковый. Мраморная текстура сохраняется: яркость исходного пикселя
 * переводится в светло-тёмный градиент цвета оттенка (форма не искажается).
 *
 * Результат: public/img/logo-mark-{beige,blush,sage}.png
 * Запуск: node scripts/tint-logo.js
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const SRC = path.join(__dirname, '..', 'public', 'img', 'logo-mark.png');
const DIR = path.join(__dirname, '..', 'public', 'img');

// Палитра из public/css/tokens.css (--aura-*).
const TINTS = [
  { name: 'beige', rgb: [191, 164, 126] },
  { name: 'blush', rgb: [204, 153, 162] },
  { name: 'sage', rgb: [152, 167, 111] },
];

const ps = `
Add-Type -AssemblyName System.Drawing
$src = New-Object System.Drawing.Bitmap('${SRC.replace(/\\/g, '\\\\')}')
$w = $src.Width; $h = $src.Height
$rect = New-Object System.Drawing.Rectangle(0, 0, $w, $h)

function Make-Tint([int[]]$rgb, [string]$outPath) {
  $dst = New-Object System.Drawing.Bitmap($w, $h)
  # Границы яркости исходной текстуры для нормализации.
  $lmin = 1.0; $lmax = 0.0
  $lums = New-Object 'double[]' ($w * $h)
  for ($y = 0; $y -lt $h; $y++) {
    for ($x = 0; $x -lt $w; $x++) {
      $p = $src.GetPixel($x, $y)
      $l = (0.299 * $p.R + 0.587 * $p.G + 0.114 * $p.B) / 255.0
      $lums[$y * $w + $x] = $l
      if ($p.A -gt 8) { if ($l -lt $lmin) { $lmin = $l }; if ($l -gt $lmax) { $lmax = $l } }
    }
  }
  $span = [Math]::Max(0.001, $lmax - $lmin)
  # Тёмный и светлый полюса оттенка.
  $dark = @([int]($rgb[0] * 0.42), [int]($rgb[1] * 0.42), [int]($rgb[2] * 0.42))
  $light = @([int]($rgb[0] + (255 - $rgb[0]) * 0.55), [int]($rgb[1] + (255 - $rgb[1]) * 0.55), [int]($rgb[2] + (255 - $rgb[2]) * 0.55))
  for ($y = 0; $y -lt $h; $y++) {
    for ($x = 0; $x -lt $w; $x++) {
      $p = $src.GetPixel($x, $y)
      $t = ($lums[$y * $w + $x] - $lmin) / $span
      if ($t -lt 0) { $t = 0 } elseif ($t -gt 1) { $t = 1 }
      $r = [int]($dark[0] + ($light[0] - $dark[0]) * $t)
      $g = [int]($dark[1] + ($light[1] - $dark[1]) * $t)
      $b = [int]($dark[2] + ($light[2] - $dark[2]) * $t)
      $dst.SetPixel($x, $y, [System.Drawing.Color]::FromArgb($p.A, $r, $g, $b))
    }
  }
  $dst.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)
  $dst.Dispose()
  Write-Output ("tint " + $outPath)
}
$TINT_CALLS
$src.Dispose()
`;

const calls = TINTS.map(
  (t) =>
    `Make-Tint @(${t.rgb.join(',')}) '${path.join(DIR, `logo-mark-${t.name}.png`).replace(/\\/g, '\\\\')}'`
).join('\n');

const out = execFileSync('powershell', ['-NoProfile', '-Command', ps.replace('$TINT_CALLS', calls)], {
  encoding: 'utf8',
});
console.log(out.trim());
for (const t of TINTS) {
  const f = path.join(DIR, `logo-mark-${t.name}.png`);
  console.log('OK: ' + f + ' [' + Math.round(fs.statSync(f).size / 1024) + ' КБ]');
}
