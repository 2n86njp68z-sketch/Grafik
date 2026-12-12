// Tarihsel F/K: istemci tarafı hesaplar (veri: data/fk/<sembol>.json, scripts/build-static.mjs üretir).
//
// Hisse dosyası: { s: [[k, S]], q: [[açıklanma günü, 12 aylık net kâr, çeyrek sonu]] }
//   F/K(t) = kapanış(t) · S(t) / kâr(t)   (S: kapanışla çarpılınca piyasa değerini veren pay sayısı)
// Endeks dosyası: { idx: true, k0, dk, pe, x } (bugünkü bileşenlerle hesaplanmış hazır günlük seri; x: son 1 yıl dökümü)
// Hisse dosyasında (SEC) o: [[açıklanma, 12 aylık faaliyet kârı, çeyrek sonu]] da olabilir.

import { keyToSec, secToKey } from './calc.js?v=4fce7102d4';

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

/**
 * Otomatik yorumlar: verinin kendisinden çıkan, kural tabanlı kısa açıklamalar (yapay zekâ / uydurma değil).
 * fk: F/K dosyası; keys/closes: günlük seri (yerel para, temettüsüz); f: biçimlendiriciler
 *   { num(v, d), money(v) (işaretsiz büyük tutar), name(sym), date(k) }.
 * Dönen: [{ kind: 'info' | 'warn', text }]
 */
export function peComments(fk, keys, closes, f) {
  const out = [];
  if (!fk || !keys?.length) return out;
  const pct = (r) => `%${r >= 0 ? '+' : '−'}${f.num(Math.abs(r) * 100, Math.abs(r) < 0.1 ? 1 : 0)}`;
  const signed = (v) => `${v >= 0 ? '+' : '−'}${f.money(Math.abs(v))}`;
  const kat = (r) => f.num(r, 2);
  // F/K değişiminin kaynağı: fiyat (piyasa değeri) mı, kâr mı?
  const driver = (pe0, pe1, rPrice, rEarn, priceWord, earnWord) => {
    const up = pe1 > pe0;
    const lp = Math.log(rPrice), le = Math.log(rEarn);
    // F/K = fiyat / kâr: F/K'yı yükselten fiyat artışı ya da kâr düşüşü, düşüren tersi
    const byPrice = Math.abs(lp) >= Math.abs(le);
    const cause = byPrice ? `${priceWord} ${lp >= 0 ? 'artış' : 'düşüş'}` : `${earnWord} ${le >= 0 ? 'artış' : 'düşüş'}`;
    return `F/K'daki ${up ? 'yükselişin' : 'düşüşün'} asıl sebebi ${cause}.`;
  };
  const k1 = keys[keys.length - 1];
  const yearAgo = (() => { for (let i = keys.length - 1; i >= 0; i--) if ((keyToSec(k1) - keyToSec(keys[i])) / 86400 >= 365) return i; return -1; })();

  if (fk.idx) {
    const x = fk.x;
    if (!x) return out;
    if (x.k0 && x.pe0 > 0 && x.pe1 > 0 && x.mc0 > 0 && x.e0 > 0 && x.e1 > 0) {
      const rM = x.mc1 / x.mc0, rE = x.e1 / x.e0;
      out.push({ kind: 'info', text: `Son 1 yılda F/K ${f.num(x.pe0, 1)} → ${f.num(x.pe1, 1)}: şirketlerin toplam piyasa değeri ${pct(rM - 1)}, toplam 12 aylık kârı ${pct(rE - 1)} değişti. ${driver(x.pe0, x.pe1, rM, rE, 'fiyatlardaki', 'kârlardaki')}` });
      const dE = x.e1 - x.e0;
      if (x.top?.length && Math.abs(dE) > 0) {
        const sum = x.top.reduce((s, [, v]) => s + v, 0);
        const list = x.top.map(([s, v]) => `${f.name(s)} (${signed(v)})`).join(', ');
        const share = sum / dE;
        out.push({ kind: 'info', text: share > 0 && share <= 1
          ? `Kârdaki ${dE >= 0 ? 'artışın' : 'düşüşün'} %${f.num(share * 100, 0)} kadarı ${x.top.length} şirketten: ${list}.`
          : `Kârdaki ${dE >= 0 ? 'artışı' : 'düşüşü'} en çok sürükleyenler: ${list}.` });
      }
    }
    const o1 = x.op1, o0 = x.op0;
    if (o1 && o1.op > 0 && o1.n >= 5) {
      const r1 = o1.ne / o1.op;
      const r0 = o0 && o0.op > 0 ? o0.ne / o0.op : null;
      const was = r0 != null ? ` (1 yıl önce ${kat(r0)})` : '';
      if (r1 > 1 || (r0 != null && r1 - r0 > 0.08)) {
        const ex = (o1.ex || []).map(([s, v]) => `${f.name(s)} (${signed(v)})`).join(', ');
        out.push({ kind: 'warn', text: `Faaliyet kârı bildiren ${o1.n} şirkette toplam net kâr, faaliyet kârının ${kat(r1)} katı${was}; normalde vergi yüzünden 1'in altındadır (~0,8). Kârın bir kısmı faaliyet dışı kalemlerden geliyor (yatırım ya da değerleme kazancı, varlık satışı vb.)${ex ? `; net kârı faaliyet kârını en çok aşanlar: ${ex}` : ''}. Bunlar tekrarlamazsa endeks göründüğünden pahalı.` });
      } else {
        out.push({ kind: 'info', text: `Faaliyet kârı bildiren ${o1.n} şirkette net kâr, faaliyet kârının ${kat(r1)} katı${was}: kârda belirgin bir faaliyet dışı şişkinlik görünmüyor.` });
      }
    }
    return out;
  }

  // --- Hisse ---
  const c1 = closes[closes.length - 1];
  const e1 = lastAt(fk.q, k1), S1 = lastAt(fk.s, k1) || fk.s[0];
  const pe1 = peAt(fk, k1, c1);
  if (e1 && !(e1[1] > 0)) out.push({ kind: 'warn', text: 'Son 12 ayda net zarar var; F/K bugün hesaplanamıyor (grafikteki son değer, kârlı olunan son güne ait).' });
  else if (e1 && pe1 == null) out.push({ kind: 'warn', text: 'Kâr çok küçük kaldığı için F/K 200\'ü aşıyor; bugünkü değer gösterilmiyor.' });
  if (yearAgo >= 0 && e1 && S1) {
    const k0 = keys[yearAgo], c0 = closes[yearAgo];
    const e0 = lastAt(fk.q, k0), S0 = lastAt(fk.s, k0) || fk.s[0];
    const pe0 = peAt(fk, k0, c0);
    if (e0 && S0 && pe0 && pe1 && e0[1] > 0 && e1[1] > 0) {
      const rP = c1 / c0, rE = (e1[1] / S1[1]) / (e0[1] / S0[1]);
      out.push({ kind: 'info', text: `Son 1 yılda F/K ${f.num(pe0, 1)} → ${f.num(pe1, 1)}: fiyat ${pct(rP - 1)}, hisse başı 12 aylık kâr ${pct(rE - 1)} değişti. ${driver(pe0, pe1, rP, rE, 'fiyattaki', 'kârdaki')}` });
    }
  }
  // Son 1 yılın bilançolarında 12 aylık kârda sıçrama / çöküş (en yenisi)
  const qn = fk.q.length;
  for (let i = qn - 1; i >= Math.max(1, qn - 4); i--) {
    const a = fk.q[i - 1][1], b = fk.q[i][1];
    if (!(a > 0 && b > 0)) continue;
    const when = i === qn - 1 ? `Son bilançoda (${f.period(fk.q[i][2])})` : `Son 1 yıl içinde ${f.period(fk.q[i][2])} bilançosunda`;
    if (b / a >= 1.4) { out.push({ kind: 'warn', text: `${when} 12 aylık kâr bir çeyrekte ${pct(b / a - 1)} arttı. Bu sıçrama tek seferlik bir gelirden geliyorsa (varlık satışı, değerleme kazancı vb.) F/K olduğundan düşük görünüyor olabilir.` }); break; }
    if (b / a <= 0.6) { out.push({ kind: 'warn', text: `${when} 12 aylık kâr bir çeyrekte ${pct(b / a - 1)} azaldı. Düşüş tek seferlik bir giderden geliyorsa F/K olduğundan yüksek görünüyor olabilir.` }); break; }
  }
  // Net kâr ↔ faaliyet kârı (yalnız SEC verisinde)
  const o = fk.o ? lastAt(fk.o, k1) : null;
  if (o && e1 && o[2] === e1[2] && o[1] > 0) {
    const r = e1[1] / o[1];
    const opPe = c1 > 0 && S1 ? (c1 * S1[1]) / (o[1] * 0.79) : null; // %21 ABD kurumlar vergisi varsayımıyla
    const alt = opPe && opPe <= PE_MAX ? ` Kabaca, faaliyet kârı %21 vergiyle kâra çevrilirse F/K ≈ ${f.num(opPe, 1)}.` : '';
    if (e1[1] <= 0) out.push({ kind: 'warn', text: `Net zarar var ama faaliyet kârı pozitif (${f.money(o[1])}): zarar faaliyet dışı kalemlerden (değer düşüklüğü, faiz, tek seferlik giderler vb.).${alt}` });
    else if (r > 1.05) out.push({ kind: 'warn', text: `Son 12 ay net kâr, faaliyet kârının ${kat(r)} katı; normalde vergi yüzünden 1'in altındadır (~0,8). Kârın bir kısmı faaliyet dışı kalemlerden (yatırım ya da değerleme kazancı, varlık satışı, vergi indirimi vb.); bunlar tekrarlamazsa gerçek F/K daha yüksek.${alt}` });
    else if (r < 0.5) out.push({ kind: 'warn', text: `Son 12 ay net kâr, faaliyet kârının yalnız ${kat(r)} katı: faaliyet dışı giderler ya da tek seferlik kalemler kârı bastırıyor; bunlar tekrarlamazsa gerçek F/K daha düşük.${alt}` });
  }
  return out;
}
