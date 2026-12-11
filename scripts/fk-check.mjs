#!/usr/bin/env node
// Tarihsel F/K kaynaklarını elle denemek için (GitHub Actions'ta "F/K kaynak kontrolü" iş akışı çalıştırır):
//   SEC_CONTACT="Ad e-posta" node scripts/fk-check.mjs AAPL MSFT BRK-B
// Nasdaq 100 ve BIST 100 bileşen listelerini ve verilen ABD hisselerinin SEC'ten okunan son 12 ay kârını,
// pay sayısını ve bugünkü F/K'sını yazar.
import { fetchNdx, fetchBist100, secEnabled, fetchSecTickers, fetchCompanyFacts, parseSecFacts, fkFileUs } from '../lib/fk.js';
import { getDailyRaw } from '../lib/yahoo.js';
import { processDaily } from '../public/js/calc.js';
import { peAt } from '../public/js/fk.js';

const syms = process.argv.slice(2).length ? process.argv.slice(2) : ['AAPL', 'MSFT', 'NVDA', 'GOOGL', 'BRK-B', 'JPM', 'KO'];
const fmt = (v) => (v == null ? '-' : Math.abs(v) >= 1e9 ? `${(v / 1e9).toFixed(2)} mlr` : String(v));

if (process.env.NDX_DEBUG) {
  const r = await fetch('https://en.wikipedia.org/w/api.php?action=parse&page=List_of_NASDAQ-100_companies&prop=wikitext&format=json&formatversion=2');
  const t = (await r.json())?.parse?.wikitext || '';
  for (const m of t.matchAll(/\{\|[^\n]*/g)) console.log('TABLO', m.index, m[0]);
  const i = t.search(/Ticker/i);
  console.log('---\n' + t.slice(Math.max(0, i - 600), i + 900) + '\n---');
}
try { const l = await fetchNdx(); console.log(`Nasdaq 100: ${l.length} şirket: ${l.slice(0, 12).join(' ')} …`); } catch (e) { console.log(`Nasdaq 100 alınamadı: ${e.message}`); }
try { const l = await fetchBist100(); console.log(`BIST 100: ${l.length} şirket: ${l.slice(0, 12).join(' ')} …`); } catch (e) { console.log(`BIST 100 alınamadı: ${e.message}`); }

if (!secEnabled()) {
  console.log('SEC_CONTACT tanımlı değil (biçim: "Ad e-posta"); ABD denemesi atlandı.');
  process.exit(0);
}
const tickers = await fetchSecTickers();
console.log(`SEC sembol listesi: ${Object.keys(tickers).length}`);
for (const s of syms) {
  try {
    const cik = tickers[s];
    const p = parseSecFacts(await fetchCompanyFacts(cik));
    const daily = processDaily(await getDailyRaw(s));
    const fk = fkFileUs(p, daily.splits, s === 'BRK-B' ? 1500 : 1);
    const n = daily.k.length - 1;
    const pes = ['2012-12-31', '2016-12-30', '2020-12-31', '2022-12-30', daily.k[n]].map((k) => {
      const i = daily.k.findLastIndex((x) => x <= k);
      const v = i >= 0 ? peAt(fk, daily.k[i], daily.c[i]) : null;
      return `${k}:${v == null ? '-' : v.toFixed(1)}`;
    });
    console.log(`${s} (CIK ${cik}): ${p.q.length} çeyrek (ilk ${p.q[0]?.[0]}), pay kaydı ${p.sh.length}; ` +
      `son 12 ay kâr ${fmt(p.q.at(-1)?.[2])} (${p.q.at(-1)?.[0]}, açıklanma ${p.q.at(-1)?.[1]}); pay ${fmt(fk.s.at(-1)?.[1])}; F/K ${pes.join(' ')}`);
  } catch (e) {
    console.log(`${s}: HATA ${e.message}`);
  }
  await new Promise((r) => setTimeout(r, 200));
}
