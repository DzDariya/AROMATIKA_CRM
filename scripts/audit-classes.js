'use strict';

/** Разовый аудит: какие классы используются в разметке/JS и есть ли для них стили. */

const fs = require('node:fs');
const path = require('node:path');

const set = new Set();

function walk(dir) {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) {
      walk(p);
    } else {
      const t = fs.readFileSync(p, 'utf8');
      for (const m of t.matchAll(/class:\s*'([^']+)'/g)) m[1].split(/\s+/).filter(Boolean).forEach((c) => set.add(c));
      for (const m of t.matchAll(/classList\.(?:add|remove|toggle)\('([^']+)'/g)) set.add(m[1]);
      for (const m of t.matchAll(/className\s*=\s*'([^']+)'/g)) m[1].split(/\s+/).filter(Boolean).forEach((c) => set.add(c));
      for (const m of t.matchAll(/class="([^"]+)"/g)) m[1].split(/\s+/).filter(Boolean).forEach((c) => set.add(c));
    }
  }
}

walk(path.join(__dirname, '..', 'public', 'js'));
const idx = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
for (const m of idx.matchAll(/class="([^"]+)"/g)) m[1].split(/\s+/).filter(Boolean).forEach((c) => set.add(c));

const cssDir = path.join(__dirname, '..', 'public', 'css');
const defined = new Set();
for (const f of fs.readdirSync(cssDir)) {
  const css = fs.readFileSync(path.join(cssDir, f), 'utf8');
  for (const m of css.matchAll(/\.([a-zA-Z][\w-]*)/g)) defined.add(m[1]);
}

const missing = [...set].filter((c) => !defined.has(c)).sort();
console.log('классов в разметке/JS: ' + set.size);
console.log('без стилей (' + missing.length + '): ' + missing.join(' '));
