// Tarihsel F/K (fiyat / kazanç) için temel veriler.
//
// BIST hisseleri: İş Yatırım'ın şirket kartı sayfasının kullandığı uç noktalar (resmi bir API değildir).
//   - MaliTablo: çeyreklik mali tablolar (yıl başından birikimli). Net kâr: ana ortaklık payı.
//   - HisseTekil: günlük piyasa değeri (PD).
// ABD hisseleri: SEC EDGAR "companyfacts" (resmi, ücretsiz). SEC her istekte isteği yapanın adını ve
//   e-postasını istiyor; bu bilgi SEC_CONTACT ortam değişkeninden (GitHub Secret) gelir, kodda durmaz.
//
// F/K = piyasa değeri / son 12 ayın net kârı. İstemci bunu günlük kapanıştan hesaplar:
//   F/K(t) = c(t) · S(t) / kâr(t)
// c: sitenin bölünme/bedelsiz düzeltmeli kapanışı, S: o kapanışla çarpılınca piyasa değerini veren pay
// sayısı (aynı düzeltme tabanında), kâr: t gününe kadar açıklanmış son 12 aylık net kâr.

import { dateKey } from '../public/js/calc.js';

const ISY = 'https://www.isyatirim.com.tr/_layouts/15/IsYatirim.Website/Common/Data.aspx';
export const FK_FIRST_YEAR = 2009;

const DAY = 864e5;
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const keyMs = (k) => Date.parse(`${k}T00:00:00Z`);
export const daysBetweenKeys = (a, b) => Math.round((keyMs(b) - keyMs(a)) / DAY);
const dmy = (k) => k.split('-').reverse().join('-');

// --- BIST -------------------------------------------------------------------

// Mali tabloların kamuya açıklanma gecikmesi (çeyrek sonundan gün; SPK sürelerine yakın, yaklaşık)
const BIST_LAG = { 3: 45, 6: 60, 9: 45, 12: 70 };

/** Çeyrek sonu tarihi: (2024, 6) → '2024-06-30'. */
export function quarterEndKey(y, m) {
  return iso(Date.UTC(y, m, 0));
}

/** BIST'te o çeyreğin mali tablosunun açıklanmış sayıldığı gün (yaklaşık). */
export function bistAvailKey(y, m) {
  return iso(Date.UTC(y, m, 0) + BIST_LAG[m] * DAY);
}

/** FK_FIRST_YEAR'dan bugüne açıklanmış olması beklenen çeyrekler: ['2008/3', …]. */
export function bistPeriods(todayKey, from = FK_FIRST_YEAR) {
  const out = [];
  const y1 = +todayKey.slice(0, 4);
  for (let y = from; y <= y1; y++) {
    for (const m of [3, 6, 9, 12]) if (bistAvailKey(y, m) <= todayKey) out.push(`${y}/${m}`);
  }
  return out;
}

async function isyJson(url, timeout) {
  let err;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(timeout), headers: { Accept: 'application/json' } });
      if (r.ok) return await r.json();
      err = new Error(`İş Yatırım HTTP ${r.status}`);
      if (r.status < 500) break;
    } catch (e) { err = e; }
    await new Promise((res) => setTimeout(res, 3000));
  }
  throw err;
}

/**
 * Bir mali tablo isteği (en fazla 4 dönem). Dönen: { 'Y/M': net kâr } (değeri olmayan dönem yok).
 * Net kâr kalemi: sanayi (XI_29) 3Z "Ana Ortaklık Payları"; bankalar (UFRS_K/UFRS) 3ZA "Grubun Karı/Zararı"
 * (eski tablolarda boşsa 3Z); sigorta (UFRS) 3Z "Dönem Net Karı veya Zararı".
 */
export function parseMaliTablo(json, periods) {
  const items = json?.value || [];
  const byCode = new Map(items.map((x) => [x.itemCode, x]));
  const out = {};
  periods.forEach((p, i) => {
    const pick = (code) => {
      const it = byCode.get(code);
      const v = it?.[`value${i + 1}`];
      return v == null || v === '' ? null : Number(v);
    };
    let v = null;
    const g = byCode.get('3ZA');
    if (g && /grubun/i.test(g.itemDescTr || '')) { const x = pick('3ZA'); if (x) v = x; }
    if (v == null) v = pick('3Z');
    if (v != null && Number.isFinite(v)) out[p] = v;
  });
  return out;
}

export async function fetchMaliTablo(code, group, periods, { timeout = 90000 } = {}) {
  // Uç nokta her zaman dört dönem ister: eksikse sonuncuyu tekrarla
  const ask = periods.slice(0, 4);
  while (ask.length < 4) ask.push(ask[ask.length - 1]);
  const q = ask.map((p, i) => { const [y, m] = p.split('/'); return `&year${i + 1}=${y}&period${i + 1}=${m}`; }).join('');
  const json = await isyJson(`${ISY}/MaliTablo?companyCode=${code}&exchange=TRY&financialGroup=${group}${q}`, timeout);
  if (!json?.value?.length) return null; // bu tablo türü bu şirket için yok
  return parseMaliTablo(json, ask);
}

/** Şirketin tablo türünü bulur: sanayi (XI_29), banka konsolide (UFRS_K), banka solo / sigorta (UFRS). */
export async function detectGroup(code, periods, opts) {
  for (const g of ['XI_29', 'UFRS_K', 'UFRS']) {
    const r = await fetchMaliTablo(code, g, periods, opts);
    if (r) return { group: g, values: r };
  }
  return { group: null, values: {} };
}

/**
 * Birikimli çeyreklik net kârdan son 12 ay: [[çeyrek sonu, açıklanma günü, 12 aylık kâr], …].
 * 12. ay yıllık kârın kendisi; diğerlerinde bu yılın birikimlisi + geçen yılın yıllığı − geçen yılın aynı dönemi.
 */
export function bistTtm(cum) {
  const out = [];
  const keys = Object.keys(cum).sort((a, b) => {
    const [ya, ma] = a.split('/').map(Number), [yb, mb] = b.split('/').map(Number);
    return ya - yb || ma - mb;
  });
  for (const p of keys) {
    const [y, m] = p.split('/').map(Number);
    let ttm;
    if (m === 12) ttm = cum[p];
    else {
      const a = cum[`${y - 1}/12`], b = cum[`${y - 1}/${m}`];
      if (a == null || b == null) continue;
      ttm = cum[p] + a - b;
    }
    out.push([quarterEndKey(y, m), bistAvailKey(y, m), ttm]);
  }
  return out;
}

/** Günlük piyasa değerleri: [{ k, pd, q }] (q: PD / İş Yatırım düzeltilmiş kapanışı, pay sayısı göstergesi). */
export async function fetchPd(code, fromKey, toKey, { timeout = 120000 } = {}) {
  const json = await isyJson(`${ISY}/HisseTekil?hisse=${code}&startdate=${dmy(fromKey)}&enddate=${dmy(toKey)}`, timeout);
  const rows = [];
  for (const x of json?.value || []) {
    const k = String(x.HGDG_TARIH || '').split('-').reverse().join('-');
    const pd = Number(x.PD), adj = Number(x.HGDG_KAPANIS);
    if (/^\d{4}-\d{2}-\d{2}$/.test(k) && pd > 0 && adj > 0) rows.push({ k, pd, q: pd / adj });
  }
  return rows.sort((a, b) => a.k.localeCompare(b.k));
}

/**
 * Piyasa değeri örnekleri: her çeyrek sonu, pay sayısının değiştiği günler (q oranı %1,5'ten fazla
 * değişip ertesi gün de öyle kalınca) ve son gün. [[k, pd, q], …]. `prev`: önceki örnekler (devam).
 */
export function pdSamples(rows, prev = []) {
  const out = prev.slice();
  const lastQ = () => (out.length ? out[out.length - 1][2] : null);
  const r6 = (v) => Number(v.toPrecision(6));
  const push = (x) => {
    if (out.length && out[out.length - 1][0] >= x.k) {
      if (out[out.length - 1][0] === x.k) out[out.length - 1] = [x.k, r6(x.pd), r6(x.q)];
      return;
    }
    out.push([x.k, r6(x.pd), r6(x.q)]);
  };
  for (let i = 0; i < rows.length; i++) {
    const x = rows[i];
    const q0 = lastQ();
    const moved = (r) => q0 != null && Math.abs(r.q / q0 - 1) > 0.015;
    if (q0 == null) { push(x); continue; }
    if (moved(x) && (i + 1 >= rows.length || moved(rows[i + 1]))) { push(x); continue; }
    const monthEnd = i + 1 >= rows.length || rows[i + 1].k.slice(0, 7) !== x.k.slice(0, 7);
    if (monthEnd && (i + 1 >= rows.length || +x.k.slice(5, 7) % 3 === 0)) push(x);
  }
  return out;
}

// --- Endeks bileşenleri ------------------------------------------------------

/** KAP "Endeksler" sayfasından bir endeksin güncel payları (ör. XU100). */
export function parseKapIndex(html, code = 'XU100') {
  const s = String(html).replace(/\\"/g, '"');
  const i = s.indexOf(`"code":"${code}","content":[`);
  if (i < 0) return [];
  const end = s.indexOf(']', i + code.length + 20);
  const seg = s.slice(i, end);
  return [...new Set([...seg.matchAll(/"stockCode":"([A-Z0-9]+)"/g)].map((m) => m[1]))];
}

export async function fetchBist100() {
  const r = await fetch('https://www.kap.org.tr/tr/Endeksler', { signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`KAP HTTP ${r.status}`);
  return parseKapIndex(await r.text(), 'XU100');
}

/** Wikipedia "Nasdaq-100" maddesinin bileşen tablosundan semboller (id="constituents"). */
export function parseNdxWikitext(text) {
  const t = String(text || '');
  const i = t.search(/id="constituents"/);
  if (i < 0) return [];
  const end = t.indexOf('\n|}', i);
  const table = t.slice(i, end < 0 ? undefined : end);
  const out = [];
  for (const row of table.split(/\n\|-/).slice(1)) {
    const cells = row.split(/\n[|!]|\|\|/).map((c) => c.replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, '$1').replace(/\{\{[^}]*\|([^}|]*)\}\}/g, '$1').trim());
    const sym = cells.find((c) => /^[A-Z]{1,5}(\.[A-Z])?$/.test(c));
    if (sym) out.push(sym.replace('.', '-'));
  }
  return [...new Set(out)];
}

export async function fetchNdx() {
  // Bileşen tablosu "List of NASDAQ-100 companies" maddesinde (eskiden "Nasdaq-100" maddesindeydi)
  for (const page of ['List_of_NASDAQ-100_companies', 'Nasdaq-100']) {
    const r = await fetch(`https://en.wikipedia.org/w/api.php?action=parse&page=${page}&prop=wikitext&format=json&formatversion=2`, { signal: AbortSignal.timeout(60000) });
    if (!r.ok) throw new Error(`Wikipedia HTTP ${r.status}`);
    const list = parseNdxWikitext((await r.json())?.parse?.wikitext);
    if (list.length) return list;
  }
  return [];
}

// --- ABD (SEC) ------------------------------------------------------------------

const SEC_HEADERS = () => ({ 'User-Agent': process.env.SEC_CONTACT, Accept: 'application/json' });
export const secEnabled = () => /\S+@\S+\.\S+/.test(process.env.SEC_CONTACT || '');

/** Yahoo sembolü → CIK (10 haneli). */
export async function fetchSecTickers() {
  const r = await fetch('https://www.sec.gov/files/company_tickers.json', { headers: SEC_HEADERS(), signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`SEC HTTP ${r.status}`);
  const out = {};
  for (const x of Object.values(await r.json())) out[String(x.ticker).toUpperCase().replace('.', '-')] = String(x.cik_str).padStart(10, '0');
  return out;
}

export async function fetchCompanyFacts(cik) {
  const r = await fetch(`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`, { headers: SEC_HEADERS(), signal: AbortSignal.timeout(120000) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`SEC HTTP ${r.status}`);
  return r.json();
}

const FORM_OK = /^(10-Q|10-K|10-KT)(\/A)?$/;
const dur = (f) => daysBetweenKeys(f.start, f.end);

/** Bir kavramın süreli kayıtları: (başlangıç, bitiş) başına ilk açıklanan değer. */
function durationFacts(arr) {
  const m = new Map();
  for (const f of arr || []) {
    if (!f.start || !f.end || !FORM_OK.test(f.form || '') || !Number.isFinite(f.val)) continue;
    const key = `${f.start}_${f.end}`;
    const ex = m.get(key);
    if (!ex || f.filed < ex.filed) m.set(key, { start: f.start, end: f.end, val: f.val, filed: f.filed });
  }
  return [...m.values()];
}

// Çeyrek uzunluğu: takvim çeyreği (~91 gün) ya da 52/53 haftalık mali yıllarda 12, 13, 14 veya 16 hafta
// (ör. Costco, PepsiCo: 12+12+12+16 hafta; Kroger: 16+12+12+12 hafta)
const Q_MIN = 77;
const Q_MAX = 120;
const isQuarterLen = (d) => d >= Q_MIN && d <= Q_MAX;

/**
 * Çeyreklik net kârlar: doğrudan çeyrek kayıtları, yoksa aynı mali yıl başlangıçlı birikimli dönemlerin farkı
 * (6 ay − 1. çeyrek, 9 ay − 6 ay, yıl − 9 ay; hafta sayıları ne olursa olsun).
 * [{ start, end, val, filed }] (bitişe göre sıralı).
 */
export function secQuarters(facts) {
  const all = facts.slice().sort((a, b) => a.end.localeCompare(b.end));
  const qs = new Map();
  for (const f of all) {
    if (!isQuarterLen(dur(f))) continue;
    const ex = qs.get(f.end);
    if (!ex || Math.abs(dur(f) - 91) < Math.abs(dur(ex) - 91)) qs.set(f.end, f);
  }
  const near = (a, b, tol = 4) => Math.abs(daysBetweenKeys(a, b)) <= tol;
  const nextDay = (k) => iso(keyMs(k) + DAY);
  // Mali yıl başlangıcına göre grupla (birikimli dönemler: 1 çeyrek, 6 ay, 9 ay, yıl)
  const groups = [];
  for (const f of all) {
    const d = dur(f);
    if (d < Q_MIN || d > 380) continue;
    let g = groups.find((x) => near(x.start, f.start));
    if (!g) groups.push((g = { start: f.start, items: [] }));
    g.items.push(f);
  }
  for (const g of groups) {
    // Aynı bitişte birden çok kayıt varsa başlangıcı grubunkine en yakın olan
    const byEnd = new Map();
    for (const f of g.items) {
      const ex = byEnd.get(f.end);
      if (!ex || Math.abs(daysBetweenKeys(g.start, f.start)) < Math.abs(daysBetweenKeys(g.start, ex.start))) byEnd.set(f.end, f);
    }
    const seq = [...byEnd.values()].sort((a, b) => a.end.localeCompare(b.end));
    for (let i = 1; i < seq.length; i++) {
      const prev = seq[i - 1], cur = seq[i];
      if (qs.has(cur.end) || !isQuarterLen(daysBetweenKeys(prev.end, cur.end))) continue;
      qs.set(cur.end, { start: nextDay(prev.end), end: cur.end, val: cur.val - prev.val, filed: cur.filed > prev.filed ? cur.filed : prev.filed });
    }
  }
  return [...qs.values()].sort((a, b) => a.end.localeCompare(b.end));
}

/** Ardışık dört çeyrekten son 12 ay: [[çeyrek sonu, açıklanma günü, kâr], …]. */
export function secTtm(quarters) {
  const out = [];
  for (let i = 3; i < quarters.length; i++) {
    const w = quarters.slice(i - 3, i + 1);
    let ok = true;
    for (let j = 1; j < 4; j++) {
      const gap = daysBetweenKeys(w[j - 1].end, w[j].start);
      if (gap < -5 || gap > 12) { ok = false; break; }
    }
    const span = daysBetweenKeys(w[0].start, w[3].end);
    if (!ok || span < 350 || span > 380) continue;
    const filed = w.reduce((m, q) => (q.filed > m ? q.filed : m), '');
    out.push([w[3].end, filed, w.reduce((s, q) => s + q.val, 0)]);
  }
  return out;
}

/**
 * companyfacts → { q: [[çeyrek sonu, açıklanma, 12 aylık kâr]], sh: [[açıklanma, pay sayısı]] }.
 * Pay sayısı açıklandığı günün tabanındadır (sonraki bölünmeler derlemede uygulanır).
 */
export function parseSecFacts(json) {
  const g = json?.facts?.['us-gaap'] || {};
  // Net kâr: ana ortaklığa ait (NetIncomeLoss); yoksa sıradakiler (boş çeyrekleri doldurur)
  const byEnd = new Map();
  for (const c of ['NetIncomeLoss', 'NetIncomeLossAvailableToCommonStockholdersBasic', 'ProfitLoss']) {
    for (const f of durationFacts(g[c]?.units?.USD)) {
      const key = `${f.start}_${f.end}`;
      if (!byEnd.has(key)) byEnd.set(key, f);
    }
  }
  const q = secTtm(secQuarters([...byEnd.values()]));
  let sh = [];
  for (const c of ['WeightedAverageNumberOfDilutedSharesOutstanding', 'WeightedAverageNumberOfSharesOutstandingBasic', 'WeightedAverageNumberOfShareOutstandingBasicAndDiluted']) {
    const fs = durationFacts(g[c]?.units?.shares).filter((f) => isQuarterLen(dur(f)) || (dur(f) >= 350 && dur(f) <= 380));
    if (fs.length >= 4) { sh = fs.map((f) => [f.filed, f.val, f.end]); break; }
  }
  if (!sh.length) {
    for (const f of json?.facts?.dei?.EntityCommonStockSharesOutstanding?.units?.shares || []) {
      if (FORM_OK.test(f.form || '') && f.val > 0) sh.push([f.filed, f.val, f.end]);
    }
  }
  // Açıklanma gününe göre; aynı gün birden çok kayıtta en yeni dönem
  sh.sort((a, b) => a[0].localeCompare(b[0]) || a[2].localeCompare(b[2]));
  const shOut = [];
  for (const [filed, val] of sh) {
    if (shOut.length && shOut[shOut.length - 1][0] === filed) shOut[shOut.length - 1][1] = val;
    else shOut.push([filed, val]);
  }
  // Faaliyet kârı (12 ay): net kârla karşılaştırıp faaliyet dışı / tek seferlik kalemleri göstermek için (bankalarda yok)
  const qo = secTtm(secQuarters(durationFacts(g.OperatingIncomeLoss?.units?.USD)));
  return { q, sh: shOut, qo };
}

// --- Derleme yardımcıları ------------------------------------------------------

/** Yahoo bölünmeleri [['YYYY-MM-DD', '4:1'], …] → k gününden SONRAKİ bölünmelerin toplam oranı. */
export function splitFactorAfter(splits, k) {
  let f = 1;
  for (const [d, ratio] of splits || []) {
    if (d <= k) continue;
    const [a, b] = String(ratio).split(/[:/]/).map(Number);
    if (a > 0 && b > 0) f *= a / b;
  }
  return f;
}

/** Sıralı [[k, …]] dizisinde k gününe kadarki son kayıt (yoksa null). */
export function lastAtOrBefore(rows, k) {
  let lo = 0, hi = rows.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid][0] <= k) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans < 0 ? null : rows[ans];
}

/** Günlük seriden (k, c dizileri) k gününe kadarki son kapanış. */
export function closeAt(keys, closes, k) {
  let lo = 0, hi = keys.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (keys[mid] <= k) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans < 0 ? null : closes[ans];
}

/**
 * Bir hissenin istemciye giden F/K dosyası: { s: [[k, S]], q: [[açıklanma, kâr, çeyrek sonu]] }.
 * BIST: S = PD / c (örnek günlerde). ABD: S = pay sayısı × sonraki bölünmeler (× sınıf oranı).
 */
export function fkFileBist(rec, keys, closes) {
  const s = [];
  for (const [k, pd] of rec.pd || []) {
    const c = closeAt(keys, closes, k);
    if (!(c > 0)) continue;
    const v = Number((pd / c).toPrecision(6));
    if (s.length && Math.abs(v / s[s.length - 1][1] - 1) < 0.002) continue; // değişmeyen örneği atla
    s.push([k, v]);
  }
  const q = bistTtm(rec.q || {}).map(([end, avail, ttm]) => [avail, ttm, end]);
  return { s, q };
}

/**
 * SEC kayıtlarında hisse adedi bazen yanlış ölçekle girilmiş olur (binlik / milyonluk birim, ör. 484 = 484 milyon).
 * Bölünmeye göre düzeltilmiş seride en yeni değerlerden geriye yürünür; bir öncekine göre ~1000'in katı kadar
 * sapan değer o ölçeğe geri çekilir, sıfır / eksi değerler atılır. Gerçek bölünmeler zaten düzeltilmiş olduğundan
 * ardışık iki kayıt arasında 1000 kat fark yalnız ölçek hatasıdır.
 */
export function cleanShares(rows) {
  const ok = rows.filter(([, n]) => n > 0);
  if (!ok.length) return ok;
  const tail = ok.slice(-5).map(([, n]) => n).sort((a, b) => a - b);
  let ref = tail[tail.length >> 1];
  const out = new Array(ok.length);
  for (let i = ok.length - 1; i >= 0; i--) {
    let n = ok[i][1];
    const l = Math.log10(n / ref);
    const k3 = Math.round(l / 3);
    if (k3 !== 0 && Math.abs(l - 3 * k3) < 0.5) n /= 10 ** (3 * k3);
    out[i] = [ok[i][0], n];
    ref = n;
  }
  // Tek başına sapan kayıt (iki komşusu birbirini tutarken ikisinden de 5 kattan çok farklı): atılır
  const r = (a, b) => Math.max(a / b, b / a);
  const kept = out.filter((x, i) => !(i > 0 && i < out.length - 1 && r(x[1], out[i - 1][1]) > 5 && r(x[1], out[i + 1][1]) > 5 && r(out[i - 1][1], out[i + 1][1]) < 2));
  // 20 kattan büyük açıklanamayan sıçramanın öncesi (birleşme öncesi kabuk şirket, iflasta silinen eski paylar,
  // Yahoo'da olmayan bölünme) güvenilmez: en yeni kesintisiz parça kullanılır
  let from = 0;
  for (let i = 1; i < kept.length; i++) if (r(kept[i][1], kept[i - 1][1]) > 20) from = i;
  return kept.slice(from);
}

export function fkFileUs(rec, splits, classMult = 1) {
  const adj = (rec.sh || []).map(([k, n]) => [k, n * splitFactorAfter(splits, k) * classMult]);
  const s = cleanShares(adj).map(([k, n]) => [k, Number(n.toPrecision(6))]);
  const q = (rec.q || []).map(([end, avail, ttm]) => [avail, ttm, end]);
  const o = (rec.qo || []).map(([end, avail, ttm]) => [avail, ttm, end]);
  return o.length ? { s, q, o } : { s, q };
}

/** F/K değeri (zarar ya da 200'ü aşan anlamsız değerlerde null). */
export function peAt(fk, k, c) {
  const S = lastAtOrBefore(fk.s, k) || fk.s[0];
  const e = lastAtOrBefore(fk.q, k);
  if (!S || !e || !(e[1] > 0) || !(c > 0)) return null;
  const pe = (c * S[1]) / e[1];
  return pe > 0 && pe <= 200 ? pe : null;
}

/**
 * Endeks F/K serisi: her gün bileşenlerin toplam piyasa değeri / toplam 12 aylık kârı (zarar edenler dahil).
 * parts: [{ keys, closes, fk }], dates: endeksin işlem günleri. O gün verisi olan bileşenler katılır;
 * bileşenlerin en az `minShare` kadarının verisi yoksa o gün boş kalır.
 */
export function indexPe(parts, dates, minShare = 0.6) {
  const out = [];
  const idx = parts.map(() => ({ i: -1, s: -1, q: -1 }));
  for (const k of dates) {
    let mcap = 0, earn = 0, n = 0;
    parts.forEach((p, j) => {
      const st = idx[j];
      while (st.i + 1 < p.keys.length && p.keys[st.i + 1] <= k) st.i++;
      while (st.s + 1 < p.fk.s.length && p.fk.s[st.s + 1][0] <= k) st.s++;
      while (st.q + 1 < p.fk.q.length && p.fk.q[st.q + 1][0] <= k) st.q++;
      if (st.i < 0 || st.q < 0 || !p.fk.s.length) return;
      if (daysBetweenKeys(p.keys[st.i], k) > 10) return; // işlem görmüyor (kota dışı / askıda)
      const S = p.fk.s[Math.max(st.s, 0)][1];
      const e = p.fk.q[st.q][1];
      if (daysBetweenKeys(p.fk.q[st.q][2], k) > 550) return; // kâr verisi çok eski
      mcap += p.closes[st.i] * S;
      earn += e;
      n++;
    });
    out.push(n >= parts.length * minShare && earn > 0 ? Number((mcap / earn).toPrecision(5)) : null);
  }
  return out;
}

/**
 * Endeks F/K'sının son 1 yıldaki değişimini açıklayan döküm (otomatik yorumlar için):
 * piyasa değeri ve kârdaki değişim, kâr değişimini en çok sürükleyen şirketler, ve faaliyet kârı verisi olan
 * şirketlerde net kâr / faaliyet kârı oranı (1'in üstü: faaliyet dışı gelirler belirgin).
 * parts: [{ sym, keys, closes, fk }] (indexPe ile aynı), keys/pe: endeksin günleri ve F/K serisi.
 */
export function indexExplain(parts, keys, pe) {
  const at = (p, k) => {
    const i = closeIdx(p.keys, k);
    const S = lastAtOrBefore(p.fk.s, k) || p.fk.s[0];
    const e = lastAtOrBefore(p.fk.q, k);
    if (i < 0 || !S || !e || daysBetweenKeys(p.keys[i], k) > 10 || daysBetweenKeys(e[2], k) > 550) return null;
    const o = p.fk.o ? lastAtOrBefore(p.fk.o, k) : null;
    return { mc: p.closes[i] * S[1], e: e[1], o: o && o[2] === e[2] ? o[1] : null };
  };
  const r4 = (x) => (Number.isFinite(x) ? Number(x.toPrecision(4)) : null);
  const i1 = keys.length - 1;
  const k1 = keys[i1];
  let i0 = -1;
  for (let i = i1; i >= 0; i--) if (daysBetweenKeys(keys[i], k1) >= 365) { i0 = i; break; }
  const b1 = parts.map((p) => at(p, k1));
  const opOf = (b) => {
    let ne = 0, op = 0, n = 0;
    const ex = [];
    b.forEach((x, j) => {
      if (!x || x.o == null) return;
      ne += x.e; op += x.o; n++;
      if (x.e > x.o) ex.push([parts[j].sym, x.e - x.o]);
    });
    ex.sort((a, b2) => b2[1] - a[1]);
    return n ? { ne: r4(ne), op: r4(op), n, ex: ex.slice(0, 3).map(([s, v]) => [s, r4(v)]) } : null;
  };
  const out = { k1, pe1: pe[i1], op1: opOf(b1) };
  if (i0 >= 0) {
    const k0 = keys[i0];
    const b0 = parts.map((p) => at(p, k0));
    let MC0 = 0, MC1 = 0, E0 = 0, E1 = 0;
    const d = [];
    b1.forEach((x, j) => {
      const y = b0[j];
      if (!x || !y) return;
      MC0 += y.mc; MC1 += x.mc; E0 += y.e; E1 += x.e;
      d.push([parts[j].sym, x.e - y.e]);
    });
    const dE = E1 - E0;
    d.sort((a, b2) => (dE >= 0 ? b2[1] - a[1] : a[1] - b2[1]));
    const top = d.filter(([, v]) => Math.sign(v) === Math.sign(dE)).slice(0, 4);
    const op0 = opOf(b0);
    Object.assign(out, {
      k0, pe0: pe[i0], mc0: r4(MC0), mc1: r4(MC1), e0: r4(E0), e1: r4(E1),
      top: top.map(([s, v]) => [s, r4(v)]), op0: op0 ? { ne: op0.ne, op: op0.op, n: op0.n } : null,
    });
  }
  return out;
}

function closeIdx(keys, k) {
  let lo = 0, hi = keys.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (keys[mid] <= k) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

export { dateKey };
