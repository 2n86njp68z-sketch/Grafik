// Statik site derlemesi için tarihsel F/K verisi: temel verileri önbellekle (data/fk.json) toplar,
// her hisse için data/fk/<sembol>.json ve endeksler için hazır F/K serisi yazar.
//
// İş Yatırım mali tablo uç noktası yavaş (istek başına ~10-15 sn) ve her istek yalnız 4 dönem verir;
// bu yüzden geçmiş birkaç turda, süre sınırı içinde dolar. Önce BIST 100 hisseleri, sonra diğerleri.
// Doldurulduktan sonra her hisse için günde bir kez son dönemler ve piyasa değeri yenilenir.

import {
  bistPeriods, bistAvailKey, quarterEndKey, detectGroup, fetchMaliTablo, fetchPd, pdSamples, fetchBist100, fetchNdx,
  secEnabled, fetchSecTickers, fetchCompanyFacts, parseSecFacts, fkFileBist, fkFileUs, indexPe, indexExplain, daysBetweenKeys,
} from './fk.js';

const REFRESH_MS = 20 * 3600 * 1000; // son dönemler / piyasa değeri / SEC: günde bir
const NONE_RECHECK_DAYS = 30; // tablosu bulunamayan şirket bu kadar gün sonra yeniden denenir
const IDX_REFRESH_MS = 24 * 3600 * 1000;
// Pay sınıfı oranı: SEC pay sayısı A sınıfı karşılığı, fiyat B sınıfı (1 A = 1500 B)
const CLASS_MULT = { 'BRK-B': 1500 };
// SEC ayrıştırıcısı değişince eski kayıtlar yeniden alınır (2: 12/16 haftalık çeyrekler, ör. Costco)
const SEC_PARSE_V = 2;

const todayKey = () => new Date().toISOString().slice(0, 10);
const stale = (at, ms = REFRESH_MS) => !(Date.now() - Date.parse(at || 0) < ms);

export function emptyFkCache() {
  return { v: 1, bist: {}, us: {}, idx: {} };
}

/**
 * Bir BIST hissesi için yapılacak sıradaki iş (yoksa null). Her çağrı tek bir istek yapar.
 */
function nextBistStep(code, rec, today) {
  if (rec.none && !stale(rec.none, NONE_RECHECK_DAYS * 864e5)) return null;
  const periods = bistPeriods(today);
  if (!rec.g) return { kind: 'detect', periods: periods.slice(-4) };
  if (!rec.pd) return { kind: 'pd-full' };
  // Eksik geçmiş dönemler (yeniden eskiye); verisi olmadığı öğrenilen dönemler ve hisse işlem görmeye
  // başlamadan bir yıldan uzun önceki dönemler (F/K'da kullanılmaz) atlanır
  const nq = new Set(rec.nq || []);
  const firstTrade = rec.pd[0]?.[0] || '2009-01-01';
  const missing = periods.filter((p) => {
    if (p in rec.q || nq.has(p)) return false;
    const [y, m] = p.split('/').map(Number);
    return daysBetweenKeys(quarterEndKey(y, m), firstTrade) < 400;
  }).reverse();
  // Yakın dönemler (henüz açıklanmamış olabilir) her gün yenileme adımında sorulur
  const old = missing.filter((p) => { const [y, m] = p.split('/').map(Number); return daysBetweenKeys(bistAvailKey(y, m), today) > 120; });
  if (old.length) return { kind: 'hist', periods: old.slice(0, 4) };
  if (stale(rec.qAt)) return { kind: 'recent', periods: periods.slice(-4) };
  if (stale(rec.pdAt)) return { kind: 'pd-inc' };
  return null;
}

async function doBistStep(code, rec, step, today) {
  if (step.kind === 'detect') {
    const { group, values } = await detectGroup(code, step.periods);
    if (!group) { rec.none = new Date().toISOString(); return; }
    rec.g = group;
    rec.q = { ...(rec.q || {}), ...values };
    rec.qAt = new Date().toISOString();
    delete rec.none;
  } else if (step.kind === 'hist' || step.kind === 'recent') {
    const got = (await fetchMaliTablo(code, rec.g, step.periods)) || {};
    Object.assign(rec.q, got);
    if (step.kind === 'hist') {
      // Değer dönmeyen eski dönemler (şirket henüz halka açık değildi vb.) bir daha sorulmaz
      const nq = new Set(rec.nq || []);
      for (const p of step.periods) if (!(p in got)) nq.add(p);
      rec.nq = [...nq].sort();
    } else rec.qAt = new Date().toISOString();
  } else if (step.kind === 'pd-full') {
    const rows = await fetchPd(code, '2009-01-01', today);
    rec.pd = pdSamples(rows);
    rec.pdAt = new Date().toISOString();
  } else if (step.kind === 'pd-inc') {
    const last = rec.pd.length ? rec.pd[rec.pd.length - 1][0] : '2009-01-01';
    const from = new Date(Date.parse(last) - 10 * 864e5).toISOString().slice(0, 10);
    const rows = await fetchPd(code, from, today);
    const keep = rec.pd.filter((x) => x[0] < from);
    // Kesilen kısmın son örneği yeni satırların karşılaştırma tabanı olur
    const prevTail = rec.pd.filter((x) => x[0] >= from);
    rec.pd = pdSamples(rows, keep.length ? keep : prevTail.slice(0, 1));
    rec.pdAt = new Date().toISOString();
  }
}

/**
 * Temel verileri ağdan toplar (önbelleği yerinde günceller). Süre dolunca yarım kalan iş sonraki tura kalır.
 * bistCodes: ['THYAO', …] (öncelikliler önce), usSyms: ['AAPL', …].
 */
export async function fetchFundamentals(cache, { bistCodes, bistPriority = [], usSyms, deadline, workers = 4, log = console.log }) {
  const today = todayKey();
  const stats = { bistReq: 0, bistFail: 0, usReq: 0, usFail: 0 };

  // Endeks bileşenleri (günde bir; alınamazsa önceki liste kalır)
  for (const [id, fn] of [['XU100', fetchBist100], ['NDX', fetchNdx]]) {
    const ex = cache.idx[id];
    if (ex && !stale(ex.at, IDX_REFRESH_MS)) continue;
    try {
      const list = await fn();
      if (list.length >= 80) cache.idx[id] = { at: new Date().toISOString(), list };
      else log(`F/K: ${id} bileşen listesi beklenenden kısa (${list.length}), önceki liste kullanılıyor`);
    } catch (e) {
      log(`F/K: ${id} bileşenleri alınamadı (${e.message})`);
    }
  }

  const prio = new Set([...(cache.idx.XU100?.list || []), ...bistPriority]);
  const order = [...bistCodes].sort((a, b) => (prio.has(b) ? 1 : 0) - (prio.has(a) ? 1 : 0));

  // --- ABD (SEC): ayrı, hızlı; BIST ile aynı anda ---
  const usJob = (async () => {
    if (!secEnabled() || !usSyms.length) {
      if (!secEnabled()) log('F/K: SEC_CONTACT tanımlı değil, ABD hisseleri atlandı');
      return;
    }
    const need = usSyms.filter((s) => {
      const r = cache.us[s];
      if (!r) return true;
      if (!r.none && r.qo === undefined) return true; // faaliyet kârı eklenmeden önce alınmış kayıt
      if (r.cik && (r.pv || 1) < SEC_PARSE_V) return true; // eski ayrıştırıcıyla alınmış kayıt
      return r.none ? stale(r.at, NONE_RECHECK_DAYS * 864e5) : stale(r.at);
    }).sort((a, b) => {
      // Önce eski ayrıştırıcıda boş kalanlar (yeni sürümle F/K'sı çıkabilecekler), sonra en eski alınanlar
      const oldNone = (s) => (cache.us[s]?.none && cache.us[s]?.cik && (cache.us[s].pv || 1) < SEC_PARSE_V ? 0 : 1);
      return oldNone(a) - oldNone(b) || Date.parse(cache.us[a]?.at || 0) - Date.parse(cache.us[b]?.at || 0);
    });
    if (!need.length) return;
    let tickers;
    try { tickers = await fetchSecTickers(); } catch (e) { log(`F/K: SEC sembol listesi alınamadı (${e.message})`); return; }
    let i = 0;
    await Promise.all(Array.from({ length: 2 }, async () => {
      while (i < need.length && Date.now() < deadline) {
        const s = need[i++];
        const cik = tickers[s] || tickers[s.replace('-', '.')];
        const at = new Date().toISOString();
        if (!cik) { cache.us[s] = { none: true, at }; continue; }
        try {
          stats.usReq++;
          const facts = await fetchCompanyFacts(cik);
          const p = facts ? parseSecFacts(facts) : { q: [], sh: [] };
          cache.us[s] = p.q.length && p.sh.length ? { cik, ...p, at, pv: SEC_PARSE_V } : { cik, none: true, at, pv: SEC_PARSE_V };
        } catch (e) {
          stats.usFail++;
          if (stats.usFail <= 3) log(`F/K: SEC ${s} alınamadı (${e.message})`);
        }
        await new Promise((r) => setTimeout(r, 150)); // SEC: saniyede 10 isteğin altında
      }
    }));
  })();

  // --- BIST (İş Yatırım) ---
  let next = 0;
  const active = new Set();
  const pick = () => {
    // Sıradaki işi olan ilk hisse (aynı hisseye iki işçi aynı anda girmez)
    for (let j = next; j < order.length; j++) {
      const code = order[j];
      if (active.has(code)) continue;
      const rec = cache.bist[code] || (cache.bist[code] = { q: {} });
      const step = nextBistStep(code, rec, today);
      if (!step) { if (j === next) next++; continue; }
      return { code, rec, step };
    }
    return null;
  };
  let failsInRow = 0;
  await Promise.all(Array.from({ length: workers }, async () => {
    while (Date.now() < deadline && failsInRow < 12) {
      const job = pick();
      if (!job) break;
      active.add(job.code);
      try {
        stats.bistReq++;
        await doBistStep(job.code, job.rec, job.step, today);
        failsInRow = 0;
      } catch (e) {
        stats.bistFail++;
        failsInRow++;
        if (stats.bistFail <= 3) log(`F/K: İş Yatırım ${job.code} ${job.step.kind} alınamadı (${e.message})`);
        // Hatalı hisse bu turda bir daha denenmesin
        job.rec.errAt = new Date().toISOString();
        order.splice(order.indexOf(job.code), 1);
      } finally {
        active.delete(job.code);
      }
    }
  }));
  await usJob;

  const done = bistCodes.filter((c) => { const r = cache.bist[c]; return r?.g && r.pd && !nextBistStep(c, r, today)?.kind?.startsWith('hist'); }).length;
  const usDone = usSyms.filter((s) => cache.us[s]?.q?.length).length;
  log(`F/K: İş Yatırım ${stats.bistReq} istek (${stats.bistFail} hata), geçmişi tamam ${done}/${bistCodes.length}; ` +
    `SEC ${stats.usReq} istek (${stats.usFail} hata), verisi olan ${usDone}/${usSyms.length}`);
  return stats;
}

/** Günlük anahtarları sıkıştırır (build-static ile aynı biçim). */
function packKeys(keys) {
  const dk = [];
  let prev = null;
  for (const k of keys) {
    const s = Date.parse(`${k}T00:00:00Z`) / 864e5;
    dk.push(prev == null ? 0 : s - prev);
    prev = s;
  }
  return { k0: keys[0] || null, dk };
}

/**
 * F/K dosyalarını yazar ve kataloğa eklenecek işaretleri döndürür: Map(sembol → dosya sembolü).
 * daily: Map(sembol → { k, c, splits }), write(rel, obj).
 * indexes: [{ sym, aliases, parts: [sembol], name }] (parts: bileşenlerin site sembolleri).
 */
export function writeFkFiles(cache, daily, write, { bistSyms, usSyms, indexes }) {
  const files = new Map();
  const fkBySym = new Map();
  const isyName = (sym) => sym.replace(/\.IS$/, '');
  for (const sym of bistSyms) {
    const rec = cache.bist[isyName(sym)];
    const d = daily.get(sym);
    if (!rec?.g || !rec.pd?.length || !d) continue;
    const fk = fkFileBist(rec, d.k, d.c);
    if (!fk.s.length || !fk.q.length) continue;
    fkBySym.set(sym, fk);
    write(`fk/${fileName(sym)}.json`, { v: 1, src: 'isyatirim', tms29: true, ...fk });
    files.set(sym, sym);
  }
  for (const sym of usSyms) {
    const rec = cache.us[sym];
    const d = daily.get(sym);
    if (!rec?.q?.length || !rec.sh?.length || !d) continue;
    const fk = fkFileUs(rec, d.splits, CLASS_MULT[sym] || 1);
    if (!fk.s.length || !fk.q.length) continue;
    fkBySym.set(sym, { ...fk, cik: rec.cik });
    write(`fk/${fileName(sym)}.json`, { v: 1, src: 'sec', ...fk });
    files.set(sym, sym);
  }
  const idxInfo = [];
  for (const ix of indexes) {
    const d = daily.get(ix.sym);
    if (!d) continue;
    // Aynı şirketin birden çok sınıfı (GOOGL/GOOG) bir kez sayılır
    const seenCik = new Set();
    const parts = [];
    for (const s of ix.parts) {
      const fk = fkBySym.get(s);
      const pd = daily.get(s);
      if (!fk || !pd) continue;
      if (fk.cik) { if (seenCik.has(fk.cik)) continue; seenCik.add(fk.cik); }
      parts.push({ sym: s, keys: pd.k, closes: pd.c, fk });
    }
    if (parts.length < ix.parts.length * 0.5) { idxInfo.push(`${ix.sym} ${parts.length}/${ix.parts.length} (yetersiz)`); continue; }
    const v = indexPe(parts, d.k, 0.5);
    let i0 = v.findIndex((x) => x != null);
    if (i0 < 0) continue;
    const keys = d.k.slice(i0);
    write(`fk/${fileName(ix.sym)}.json`, {
      v: 1, idx: true, src: ix.src, tms29: !!ix.tms29, n: parts.length, of: ix.parts.length, note: ix.note || null,
      ...packKeys(keys), pe: v.slice(i0), x: indexExplain(parts, keys, v.slice(i0)),
    });
    files.set(ix.sym, ix.sym);
    for (const a of ix.aliases || []) files.set(a, ix.sym);
    idxInfo.push(`${ix.sym} ${parts.length}/${ix.parts.length}`);
  }
  return { files, idxInfo };
}

// staticFileName ile aynı (döngüsel içe aktarmayı önlemek için burada)
function fileName(sym) {
  return String(sym).replace(/[^A-Za-z0-9.-]/g, (c) => '_' + c.charCodeAt(0).toString(16));
}
