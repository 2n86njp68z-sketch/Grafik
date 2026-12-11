// Tarihsel F/K: istemci tarafı hesaplar (veri: data/fk/<sembol>.json, scripts/build-static.mjs üretir).
//
// Hisse dosyası: { s: [[k, S]], q: [[açıklanma günü, 12 aylık net kâr, çeyrek sonu]] }
//   F/K(t) = kapanış(t) · S(t) / kâr(t)   (S: kapanışla çarpılınca piyasa değerini veren pay sayısı)
// Endeks dosyası: { idx: true, k0, dk, pe } (bugünkü bileşenlerle hesaplanmış hazır günlük seri)

import { keyToSec, secToKey } from './calc.js';

export const PE_MAX = 200; // bunun üstü (çok küçük kâr) ve zarar dönemleri boş gösterilir
export const TMS29_KEY = '2024-03-10'; // 2023 yıl sonu (enflasyon muhasebeli) tabloların açıklandığı sayılan gün

function lastAt(rows, k) {
  let lo = 0, hi = rows.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid][0] <= k) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans < 0 ? null : rows[ans];
}

/** Endeks dosyasının günlerini açar (bir kez). */
export function expandIndex(fk) {
  if (fk._k) return fk;
  const k = new Array(fk.dk?.length || 0);
  let day = keyToSec(fk.k0) / 86400;
  for (let i = 0; i < k.length; i++) { day += fk.dk[i]; k[i] = secToKey(day * 86400); }
  fk._k = k;
  fk._rows = k.map((x, i) => [x, fk.pe[i]]);
  return fk;
}

/** k günündeki F/K (yoksa null). price: o günün (yerel para birimi, temettüsüz) kapanışı. */
export function peAt(fk, k, price) {
  if (!fk) return null;
  if (fk.idx) {
    const r = lastAt(expandIndex(fk)._rows, k);
    return r && r[1] != null ? r[1] : null;
  }
  const S = lastAt(fk.s, k) || fk.s[0];
  const e = lastAt(fk.q, k);
  if (!S || !e || !(e[1] > 0) || !(price > 0)) return null;
  const pe = (price * S[1]) / e[1];
  return pe > 0 && pe <= PE_MAX ? pe : null;
}

/** k gününde geçerli 12 aylık kâr kaydı: [açıklanma, kâr, çeyrek sonu] (endekste null). */
export function earningsAt(fk, k) {
  return fk && !fk.idx ? lastAt(fk.q, k) : null;
}

/** Değerlerden özet: son, ortalama, ortanca, en düşük/yüksek (günleriyle), şu anki değerin yüzdelik sırası. */
export function peStats(keys, vals) {
  const xs = [];
  let min = null, max = null, last = null;
  for (let i = 0; i < vals.length; i++) {
    const v = vals[i];
    if (v == null) continue;
    xs.push(v);
    if (!min || v < min.v) min = { v, k: keys[i] };
    if (!max || v > max.v) max = { v, k: keys[i] };
    last = { v, k: keys[i] };
  }
  if (!xs.length) return null;
  const sorted = xs.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const med = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const avg = xs.reduce((s, v) => s + v, 0) / xs.length;
  const below = sorted.filter((v) => v < last.v).length;
  return { n: xs.length, last, min, max, avg, med, rank: below / sorted.length };
}

/**
 * Şu anki F/K'nın bir referansa (dönemin ortancası) göre yeri.
 * dev: F/K referansın ne kadar üstünde (+) / altında (−); mult: F/K referansa dönerse (kâr aynı kalırsa)
 * fiyatın kaç katına çıkacağı; level: ±%5 içinde "ederinde", %15'e kadar "biraz", ötesi ucuz / pahalı.
 */
export function peValuation(cur, ref) {
  if (!(cur > 0) || !(ref > 0)) return null;
  const dev = cur / ref - 1;
  const a = Math.abs(dev);
  const level = a <= 0.05 ? 'fair' : dev < 0 ? (a <= 0.15 ? 'cheap1' : 'cheap2') : (a <= 0.15 ? 'rich1' : 'rich2');
  return { dev, mult: ref / cur, level };
}

export const VALUATION_LABEL = {
  fair: 'Ederinde', cheap1: 'Biraz ucuz', cheap2: 'Ucuz', rich1: 'Biraz pahalı', rich2: 'Pahalı',
};
