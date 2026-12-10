#!/usr/bin/env node
// GENIUS uygulamasının ABD ETF listesindeki (NASDAQ Trader sembol dizini, ETF işaretli kalemler)
// katalogda olmayan ETF'leri public/data/catalog.json'a ekler:
//
//   node scripts/add-us-etfs.mjs ../appstore/src/data/etf.ts
//
// Eklenenler "rot: 1" ile işaretlenir: statik sitede (build-static.mjs) her saat hepsi birden değil,
// sırayla birer bölümü güncellenir; böylece saatlik güncelleme süre sınırını aşmaz.
// Fon büyüklüğüne göre ilk 1500 ETF (build-catalog.mjs) her saat güncellenmeye devam eder.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'public', 'data', 'catalog.json');
const src = process.argv[2];
if (!src) {
  console.error('Kullanım: node scripts/add-us-etfs.mjs <GENIUS src/data/etf.ts>');
  process.exit(1);
}

// RAW satırları: ['SPY', 'State Street SPDR S&P 500 ETF Trust', 3, 'www.ssga.com'],
const rows = [...fs.readFileSync(src, 'utf8').matchAll(/^\s*\['([^']+)',\s*(?:'([^']*)'|"([^"]*)"),/gm)]
  .map((m) => ({ s: m[1].replace(/\./g, '-'), n: (m[2] ?? m[3]).replace(/\s+/g, ' ').trim() }));
if (rows.length < 1000) throw new Error(`Beklenenden az ETF okundu (${rows.length})`);

const catalog = JSON.parse(fs.readFileSync(OUT, 'utf8'));
const have = new Set(catalog.items.map((it) => it.s));
const added = rows.filter((r) => !have.has(r.s)).sort((a, b) => a.s.localeCompare(b.s));
for (const r of added) catalog.items.push({ s: r.s, n: r.n, t: 'etf', cur: 'USD', g: ['etf'], rot: 1 });
catalog.groups = catalog.groups.map((g) => (g.id === 'etf' ? { ...g, name: 'ABD ETF\'leri (büyükten küçüğe, sonra alfabetik)' } : g));
catalog.source = catalog.source.replace(/; diğer ABD ETF'leri:.*$/, '') + '; diğer ABD ETF\'leri: NASDAQ Trader sembol dizini';
fs.writeFileSync(OUT, JSON.stringify(catalog));
console.log(`${rows.length} ETF okundu, ${added.length} yeni ETF eklendi; katalogda ${catalog.items.length} sembol`);
