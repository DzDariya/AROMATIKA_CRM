'use strict';

/**
 * Одноразовый скрипт: скачивает фирменные шрифты (Cormorant Garamond, Manrope)
 * из Google Fonts в public/fonts и генерирует public/css/fonts.css
 * с локальными путями — CRM работает без доступа в интернет.
 *
 * Запуск: node scripts/fetch-fonts.js
 */

const fs = require('node:fs');
const path = require('node:path');

const OUT_DIR = path.join(__dirname, '..', 'public', 'fonts');
const CSS_OUT = path.join(__dirname, '..', 'public', 'css', 'fonts.css');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const API =
  'https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@300;400;500;600&family=Manrope:wght@300;400;500;600;700;800&display=swap';
// В CRM нужны кириллица (интерфейс) и латиница (логины, цифры).
const KEEP_SUBSETS = new Set(['cyrillic', 'cyrillic-ext', 'latin', 'latin-ext']);

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const css = await (await fetch(API, { headers: { 'User-Agent': UA } })).text();

  // Google группирует @font-face блоками с комментарием /* subset */.
  const blocks = css.split('/*').slice(1).map((b) => '/*' + b);
  const out = [];
  let count = 0;

  for (const block of blocks) {
    const subset = block.match(/^\/\*\s*([a-z-]+)\s*\*\//);
    if (!subset || !KEEP_SUBSETS.has(subset[1])) continue;

    const url = block.match(/url\((https:\/\/[^)]+\.woff2)\)/);
    const family = block.match(/font-family:\s*'([^']+)'/);
    const weight = block.match(/font-weight:\s*(\d+)/);
    const style = block.match(/font-style:\s*(\w+)/);
    const range = block.match(/unicode-range:\s*([^;]+);/);
    if (!url || !family || !weight) continue;

    const file = `${family[1].replace(/\s+/g, '-')}-${weight[1]}-${subset[1]}.woff2`;
    const dest = path.join(OUT_DIR, file);
    if (!fs.existsSync(dest)) {
      const data = Buffer.from(await (await fetch(url[1], { headers: { 'User-Agent': UA } })).arrayBuffer());
      fs.writeFileSync(dest, data);
    }
    count += 1;
    out.push(
      `@font-face {\n` +
        `  font-family: '${family[1]}';\n` +
        `  font-style: ${style ? style[1] : 'normal'};\n` +
        `  font-weight: ${weight[1]};\n` +
        `  font-display: swap;\n` +
        `  src: url('../fonts/${file}') format('woff2');\n` +
        (range ? `  unicode-range: ${range[1].trim()};\n` : '') +
        `}`
    );
  }

  const header =
    '/* Фирменные шрифты AROMATIKA (Cormorant Garamond, Manrope).\n' +
    '   Сгенерировано скриптом scripts/fetch-fonts.js — файлы лежат локально,\n' +
    '   внешние запросы не выполняются. */\n\n';
  fs.writeFileSync(CSS_OUT, header + out.join('\n\n') + '\n');
  console.log(`OK: ${count} @font-face записано в ${CSS_OUT}`);
}

main().catch((err) => {
  console.error('Ошибка:', err.message);
  process.exit(1);
});
