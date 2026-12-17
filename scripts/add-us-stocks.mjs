#!/usr/bin/env node
// GENIUS uygulamasının ABD hisse listesindeki (NASDAQ Trader sembol dizini) katalogda olmayan hisseleri
// public/data/catalog.json'a "Diğer ABD Hisseleri" grubuna ekler:
//
//   node scripts/add-us-stocks.mjs ../appstore/src/data/us.ts
//
// Eklenenler "rot: 1" ile işaretlenir (add-us-etfs.mjs gibi): statik sitede her saat sırayla birer bölümü
// güncellenir. Tarihsel F/K kapsamına da girerler (SEC verisi olanlar).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'public', 'data', 'catalog.json');
const src = process.argv[2];
if (!src) {
  console.error('Kullanım: node scripts/add-us-stocks.mjs <GENIUS src/data/us.ts>');
  process.exit(1);
}

// RAW satırları: ['AA', 'Alcoa Corporation', 1, 'www.alcoa.com'],
const rows = [...fs.readFileSync(src, 'utf8').matchAll(/^\s*\['([^']+)',\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"),/gm)]
  .map((m) => ({ s: m[1].replace(/\./g, '-'), n: (m[2] ?? m[3]).replace(/\\(.)/g, '$1').replace(/\s+/g, ' ').trim() }));
if (rows.length < 3000) throw new Error(`Beklenenden az hisse okundu (${rows.length})`);

const catalog = JSON.parse(fs.readFileSync(OUT, 'utf8'));
const have = new Set(catalog.items.map((it) => it.s));
const added = rows.filter((r) => !have.has(r.s)).sort((a, b) => a.s.localeCompare(b.s));
for (const r of added) catalog.items.push({ s: r.s, n: r.n, t: 'stock', cur: 'USD', g: ['us-pop'], rot: 1 });
catalog.groups = catalog.groups.map((g) => (g.id === 'us-pop' ? { ...g, name: 'Diğer ABD Hisseleri' } : g));
catalog.source = catalog.source.replace(/; diğer ABD hisseleri:.*?(?=;|$)/, '') + '; diğer ABD hisseleri: NASDAQ Trader sembol dizini';
fs.writeFileSync(OUT, JSON.stringify(catalog));
console.log(`${rows.length} hisse okundu, ${added.length} yeni hisse eklendi; katalogda ${catalog.items.length} sembol`);
