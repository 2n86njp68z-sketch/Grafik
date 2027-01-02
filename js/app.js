import {
  makeDailySeries, makeIntradaySeries, makeRateLookup, convertSeries, convertValue, conversionPlan,
  normalizeCurrency, RANGES, rangeStartKey, baseIndexForKey, endIndexForKey, sliceSeries,
  changeBetweenDates, changeBetweenIndices, daysBetween, annualized, lastIndexAtOrBefore, keyToSec,
  buildBasket, parseBasket, serializeBasket,
} from './calc.js?v=26827c2d62';
import * as F from './format.js?v=26827c2d62';
import { api } from './api.js?v=26827c2d62';
import { PriceChart } from './chart.js?v=26827c2d62';
import { peAt, peStats, earningsAt, peValuation, peComments, VALUATION_LABEL, TMS29_KEY } from './fk.js?v=26827c2d62';
import qrcode from '../vendor/qrcode.mjs?v=26827c2d62';

const $ = (id) => document.getElementById(id);

const store = {
  get(k, d) { try { const v = localStorage.getItem('grafik:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('grafik:' + k, JSON.stringify(v)); } catch { /* gizli mod vb. */ } },
};

const DEFAULT_SYMBOL = 'XU100.IS';
const TYPE_LABEL = { basket: 'Portföy', fund: 'Fon', stock: 'Hisse', index: 'Endeks', etf: 'ETF', commodity: 'Emtia', fx: 'Döviz', crypto: 'Kripto' };
const QT_TYPE = { EQUITY: 'stock', ETF: 'etf', INDEX: 'index', FUTURE: 'commodity', CURRENCY: 'fx', CRYPTOCURRENCY: 'crypto', MUTUALFUND: 'etf' };
const EXCHANGE_LABEL = { Istanbul: 'Borsa İstanbul', IST: 'Borsa İstanbul', CCY: 'Döviz', CCC: 'Kripto', TEFAS: 'TEFAS' };

const state = {
  catalog: { groups: [], items: [] },
  bySym: new Map(),
  item: null,
  range: '1Y',
  lastRange: '1Y',
  custom: null,
  mode: store.get('mode', 'price'),
  cur: store.get('cur', 'TRY'),
  tr: store.get('tr', true),
  log: store.get('log', false),
  measure: { kind: 'period' },
  picking: 0,
  pickX0: null,
  group: store.get('group', 'all'),
  favs: store.get('favs', []),
  query: '',
  yahooResults: [],
  view: null,
  compare: [],        // karşılaştırılan semboller (en fazla MAX_COMPARE)
  basket: null,       // linkten gelen portföy sepeti: { parts: [{ s, w }], name }
};

let D = null;          // seçili enstrümanın verisi
const CMP = new Map(); // karşılaştırılan enstrümanların verisi (sembol → veri | { error })
const MAX_COMPARE = 3;
// Portföy sepetinin sanal sembolü ve nakit parçası
const BASKET_SYM = 'PORTFOY';
const CASH_SYM = 'CASH';
// Karşılaştırma renkleri: ilki ana enstrüman (açık/koyu temada okunur)
// Gömülü mod (#…&embed=1): GENIUS uygulamasının içinde açılır; yan menü ve site düğmeleri gizlenir,
// renkler ve yazı tipi uygulamanınkiler olur.
const EMBED = /(?:^|[#&?])embed=1(?:&|$)/.test(location.hash + location.search);
// GENIUS teması (#…&skin=genius): yalnız renkler ve yazı tipi uygulamanınki olur; liste ve arama durur.
const SKIN = EMBED || /(?:^|[#&?])skin=genius(?:&|$)/.test(location.hash + location.search);
const CMP_COLORS = SKIN ? ['#C9553C', '#4F86C0', '#C99A3A', '#8FA35E'] : ['#2a78d6', '#e8730c', '#9b4dca', '#11a08c'];
let chart = null;
let loadToken = 0;
let renderToken = 0;

// ---------------------------------------------------------------------------
// Veri katmanı
// ---------------------------------------------------------------------------

async function loadSymbol(sym, given) {
  const token = ++loadToken;
  const item = state.bySym.get(sym) || given || { s: sym, n: sym, g: [] };
  state.item = item;
  state.measure = { kind: 'period' };
  state.picking = 0;
  state.pickX0 = null;
  if (state.range === 'CUSTOM') state.range = state.lastRange;
  if (sym !== BASKET_SYM) store.set('last', sym);
  writeHash();
  markActiveRow();
  renderHeaderPlaceholder(item);
  updatePickUI();
  setLoading(true);
  hideMsg();
  try {
    const d = await loadData(sym, item);
    if (token !== loadToken) return;
    D = d;
    // Ana enstrüman karşılaştırma listesindeyse oradan çıkar
    if (state.compare.includes(sym)) { state.compare = state.compare.filter((x) => x !== sym); writeHash(); }
    renderCompareBar();
    await render();
  } catch (e) {
    if (token !== loadToken) return;
    D = null;
    state.view = null;
    setLoading(false);
    showError(e, () => loadSymbol(sym, given));
  }
}

/** Bir enstrümanın günlük verisini ve kur çevirisi için gereken kurları yükler. */
async function loadData(sym, item) {
  if (sym === BASKET_SYM) return loadBasketData(state.basket);
  const baseSym = item.base || sym;
  const daily = await api.daily(baseSym);
  const norm = normalizeCurrency(daily.currency);
  const fxSyms = [...new Set([...conversionPlan(norm.cur, 'TRY'), ...conversionPlan(norm.cur, 'USD')].map((p) => p.fx))];
  const [fxRes, fk] = await Promise.all([
    Promise.allSettled(fxSyms.map((s) => api.daily(s))),
    item.fk ? api.fk(item.fk).catch(() => null) : null,
  ]);
  const fxDaily = {};
  fxSyms.forEach((s, i) => { if (fxRes[i].status === 'fulfilled') fxDaily[s] = makeDailySeries(fxRes[i].value, false); });
  return {
    sym,
    item: {
      ...item,
      n: item.n && item.n !== sym ? item.n : daily.name,
      t: item.t || QT_TYPE[daily.type] || 'stock',
    },
    daily,
    native: norm.cur,
    scale: norm.scale * (item.scale || 1),
    fxDaily,
    fxIntra: {},
    intra: {},
    memo: new Map(),
    loadedAt: Date.now(),
    fk, // tarihsel F/K verisi (yoksa null)
  };
}

/**
 * Portföy sepeti: her parçanın temettü dahil TL serisi, bugünkü ağırlıklarıyla her gün yeniden dengelenmiş tek
 * bir seri olur. Sonuç sıradan bir TL enstrümanı gibi davranır (dönemler, TL/USD, karşılaştırma).
 * Verisi alınamayan parçalar dışarıda kalır; ağırlıklar kalanlara oranla dağıtılır.
 */
async function loadBasketData(basket) {
  if (!basket) throw new Error('Portföy bilgisi yok.');
  const real = basket.parts.filter((p) => p.s !== CASH_SYM);
  const res = await Promise.allSettled(real.map((p) => loadData(p.s, state.bySym.get(p.s) || { s: p.s, n: p.s, g: [] })));
  const parts = [];
  const used = [];
  const missing = [];
  real.forEach((p, i) => {
    const r = res[i];
    const d = r.status === 'fulfilled' ? r.value : null;
    const series = d ? fullSeries('TRY', hasDivs(d), d) : null;
    if (!series || !series.v.length) { missing.push(p.s); return; }
    parts.push({ k: series.k, v: series.v, w: p.w });
    used.push({ s: p.s, w: p.w, n: d.item.n });
  });
  const cash = basket.parts.find((p) => p.s === CASH_SYM);
  if (cash) {
    parts.push({ w: cash.w });
    used.push({ s: CASH_SYM, w: cash.w, n: 'Nakit (TL)' });
  }
  if (!parts.some((p) => p.v)) throw new Error('Portföydeki varlıkların verisi alınamadı.');
  // Notta gösterilen ağırlıklar: verisi olanlar arasında yeniden ölçeklenmiş hali
  const usedTotal = used.reduce((t, u) => t + u.w, 0);
  for (const u of used) u.w /= usedTotal;
  const b = buildBasket(parts);
  let usd = null;
  try { usd = makeDailySeries(await api.daily('TRY=X'), false); } catch { /* yalnız TL */ }
  const daily = {
    name: basket.name, currency: 'TRY', type: 'BASKET', exchange: '', tz: 'Europe/Istanbul',
    k: b.k, t: [], c: b.v, a: b.v, divs: [], fe: [], splits: [], fixes: [], price: b.v[b.v.length - 1],
  };
  return {
    sym: BASKET_SYM,
    item: { s: BASKET_SYM, n: basket.name, t: 'basket', g: [] },
    daily, native: 'TRY', scale: 1, fxDaily: usd ? { 'TRY=X': usd } : {},
    fxIntra: {}, intra: {}, memo: new Map(), loadedAt: Date.now(),
    basket: { used: used.sort((a, z) => z.w - a.w), missing },
  };
}

function basketItem() {
  return { s: BASKET_SYM, n: state.basket?.name || 'Portföyüm', t: 'basket', g: [] };
}

function hasDivs(d = D) {
  return !!(d && d.daily.divs.length);
}

function useAdj(d = D) {
  return state.tr && hasDivs(d);
}

function effectiveCur() {
  if (!D) return state.cur;
  if (D.item.lockCur) return D.item.lockCur;
  if (!convAvailable(state.cur)) return D.native === 'TRY' || D.native === 'USD' ? D.native : state.cur;
  return state.cur;
}

function convAvailable(cur, d = D) {
  return conversionPlan(d.native, cur).every((p) => d.fxDaily[p.fx]);
}

function planSteps(cur, intraRange, d = D) {
  const steps = [];
  for (const p of conversionPlan(d.native, cur)) {
    const daily = d.fxDaily[p.fx];
    if (!daily) return null;
    const intra = intraRange ? d.fxIntra[`${p.fx}|${intraRange}`] : null;
    steps.push({ op: p.op, rate: intraRange ? makeRateLookup(intra, daily) : makeRateLookup(daily) });
  }
  return steps;
}

function memo(key, fn, d = D) {
  if (!d.memo.has(key)) d.memo.set(key, fn());
  return d.memo.get(key);
}

function fullSeries(cur, adj, d = D) {
  return memo(`d|${cur}|${adj}`, () => {
    const steps = planSteps(cur, null, d);
    if (!steps) return null;
    return convertSeries(makeDailySeries(d.daily, adj, d.scale), steps);
  }, d);
}

function intradaySeries(cur, adj, range, d = D) {
  return memo(`i|${range}|${cur}|${adj}`, () => {
    const intra = d.intra[range];
    const steps = planSteps(cur, range, d);
    if (!intra || !steps) return null;
    return convertSeries(makeIntradaySeries(intra, adj, d.scale), steps);
  }, d);
}

function intradayBase(cur, adj, range, d = D) {
  const b = d.intra[range]?.base;
  if (!b) return null;
  const raw = (adj ? b.a : b.c) * d.scale;
  if (!b.k) return { v: raw, k: null };
  const v = convertValue(raw, keyToSec(b.k), b.k, planSteps(cur, null, d) || []);
  return v == null ? null : { v, k: b.k };
}

async function ensureIntraday(range, d = D) {
  if (d.intra[range]) return;
  if (d.basket) throw new Error('Portföy için gün içi veri yok');
  const baseSym = d.item.base || d.sym;
  const fxSyms = Object.keys(d.fxDaily);
  const [main, ...fx] = await Promise.allSettled([
    api.intraday(baseSym, range), ...fxSyms.map((s) => api.intraday(s, range)),
  ]);
  if (main.status === 'rejected') throw main.reason;
  if (!main.value.t.length) throw new Error('Bu dönem için gün içi veri yok');
  d.intra[range] = main.value;
  fxSyms.forEach((s, i) => {
    if (fx[i].status === 'fulfilled' && fx[i].value.t.length) d.fxIntra[`${s}|${range}`] = makeIntradaySeries(fx[i].value, false);
  });
}

/** Seçili dönemin serisi + baz değeri. */
function buildView(cur, adj) {
  const intraRange = RANGES[state.range]?.intraday;
  if (intraRange) {
    const s = intradaySeries(cur, adj, intraRange);
    if (!s || !s.v.length) return null;
    const base = intradayBase(cur, adj, intraRange);
    return {
      s, intraday: true, base: base ? base.v : s.v[0], baseKey: base ? base.k : s.k[0],
      baseIsPrevClose: !!base, truncated: false,
    };
  }
  const full = fullSeries(cur, adj);
  if (!full || !full.v.length) return null;
  let i0 = 0;
  let i1 = full.v.length - 1;
  let wantFrom = D.daily.k[0];
  if (state.range === 'CUSTOM' && state.custom) {
    wantFrom = state.custom.from;
    i0 = baseIndexForKey(full.k, state.custom.from);
    i1 = endIndexForKey(full.k, state.custom.to);
    if (i1 < i0) i1 = i0;
  } else if (state.range !== 'MAX') {
    wantFrom = rangeStartKey(state.range, full.k[i1]);
    i0 = baseIndexForKey(full.k, wantFrom);
  }
  // Karşılaştırmada hepsi aynı günden başlasın: verisi en geç başlayan enstrümanın ilk günü
  let cmpFrom = null;
  for (const sym of state.compare) {
    const d = CMP.get(sym);
    if (!d || d.error || !d.daily) continue;
    const src = fullSeries(cur, useAdj(d), d);
    if (src && src.k.length && (!cmpFrom || src.k[0] > cmpFrom.key)) cmpFrom = { key: src.k[0], sym };
  }
  if (cmpFrom && cmpFrom.key > full.k[i0]) {
    const j = full.k.findIndex((k) => k >= cmpFrom.key);
    if (j > i0 && j < i1) i0 = j;
    else cmpFrom = null;
  } else cmpFrom = null;
  const s = sliceSeries(full, i0, i1);
  return {
    s, intraday: false, base: s.v[0], baseKey: s.k[0], baseIsPrevClose: false,
    truncated: !cmpFrom && isTruncated(full, wantFrom), cmpFrom,
  };
}

/** Aralık ölçümü (tarih kutusu). */
function computeMeasure(cur, adj) {
  const m = state.measure;
  if (m.kind === 'dates') {
    const full = fullSeries(cur, adj);
    if (!full) return null;
    const r = changeBetweenDates(full, m.from, m.to);
    if (!r) return null;
    return {
      ...r, label0: F.fmtDateKey(r.k0), label1: F.fmtDateKey(r.k1), days: daysBetween(r.k0, r.k1),
      closes: true, truncated: isTruncated(full, m.from),
    };
  }
  const view = buildView(cur, adj);
  if (!view || !view.s.v.length) return null;
  const s = view.s;
  if (m.kind === 'points') {
    let i0 = lastIndexAtOrBefore(s.x, m.x0);
    const i1 = lastIndexAtOrBefore(s.x, m.x1);
    if (i0 < 0) i0 = 0;
    if (i1 <= i0) return null;
    const r = changeBetweenIndices(s, i0, i1);
    return {
      ...r, label0: F.fmtChartTime(s.time[i0], view.intraday), label1: F.fmtChartTime(s.time[i1], view.intraday),
      days: daysBetween(r.k0, r.k1),
    };
  }
  // dönem: baz -> son
  const last = s.v.length - 1;
  const v0 = view.base;
  const v1 = s.v[last];
  const label0 = view.baseIsPrevClose ? `${F.fmtDateKey(view.baseKey)} kapanış` : F.fmtDateKey(view.baseKey);
  const label1 = view.intraday ? F.fmtChartTime(s.time[last], true) : F.fmtDateKey(s.k[last]);
  return {
    v0, v1, pct: v1 / v0 - 1, k0: view.baseKey || s.k[0], k1: s.k[last], x0: null, x1: s.x[last],
    label0, label1, days: view.baseKey ? daysBetween(view.baseKey, s.k[last]) : 0,
    closes: !view.intraday, truncated: view.truncated,
  };
}

/**
 * Karşılaştırılan enstrümanları ana grafiğin zaman eksenine hizalar. Hepsi aynı para biriminde
 * ve aynı başlangıç gününden itibaren yüzde değişim olarak çizilir. Daha geç başlayan bir
 * enstrüman kendi ilk gününden itibaren çizilir (not düşülür).
 */
function compareSeries(view, cur) {
  const out = [];
  const s = view.s;
  const intraRange = RANGES[state.range]?.intraday;
  state.compare.forEach((sym, ci) => {
    const d = CMP.get(sym);
    if (!d || d.error || !d.daily) return;
    const color = CMP_COLORS[ci + 1];
    const adj = useAdj(d);
    const vals = new Array(s.v.length).fill(null);
    let base = null, baseKey = null, late = false;
    if (view.intraday) {
      const src = intradaySeries(cur, adj, intraRange, d);
      if (!src || !src.v.length) return;
      for (let i = 0; i < s.x.length; i++) { const j = lastIndexAtOrBefore(src.x, s.x[i]); if (j >= 0) vals[i] = src.v[j]; }
      const b = intradayBase(cur, adj, intraRange, d);
      base = b ? b.v : null;
    } else {
      const src = fullSeries(cur, adj, d);
      if (!src || !src.v.length) return;
      for (let i = 0; i < s.k.length; i++) { const j = lastIndexAtOrBefore(src.k, s.k[i]); if (j >= 0) vals[i] = src.v[j]; }
      const bi = lastIndexAtOrBefore(src.k, view.baseKey || s.k[0]);
      if (bi >= 0) { base = src.v[bi]; baseKey = src.k[bi]; }
    }
    if (base == null) {
      const first = vals.findIndex((v) => v != null);
      if (first < 0) return;
      base = vals[first];
      baseKey = s.k[first];
      late = !view.intraday;
    }
    out.push({ sym, d, color, adj, base, baseKey, late, vals });
  });
  return out;
}

/** Karşılaştırılan enstrümanın ölçüm aralığındaki değişimi (ana ölçümle aynı günler). */
function compareMeasure(c, m, cur) {
  if (!m) return null;
  const s = state.view.s;
  if (state.measure.kind === 'dates') {
    const src = fullSeries(cur, c.adj, c.d);
    if (!src) return null;
    let i0 = lastIndexAtOrBefore(src.k, m.k0);
    const i1 = lastIndexAtOrBefore(src.k, m.k1);
    let late = false;
    if (i0 < 0) { i0 = 0; late = true; }
    if (i1 <= i0) return null;
    return { pct: src.v[i1] / src.v[i0] - 1, k0: src.k[i0], late };
  }
  if (state.measure.kind === 'points') {
    const i0 = Math.max(0, lastIndexAtOrBefore(s.x, m.x0));
    const i1 = lastIndexAtOrBefore(s.x, m.x1);
    const v0 = c.vals[i0], v1 = c.vals[i1];
    return v0 && v1 ? { pct: v1 / v0 - 1, k0: null, late: false } : null;
  }
  const v1 = c.vals[c.vals.length - 1];
  return v1 ? { pct: v1 / c.base - 1, k0: c.baseKey, late: c.late } : null;
}

/** Kur verisi eksikliği yüzünden istenen başlangıçtan daha geç mi başlıyor? */
function isTruncated(full, wantFrom) {
  return !!(full.dropped > 0 && full.k.length && wantFrom && wantFrom < full.k[0] && D.daily.k[0] < full.k[0]);
}

// ---------------------------------------------------------------------------
// Çizim
// ---------------------------------------------------------------------------

function minDec() {
  return D && (D.item.t === 'fx' || D.daily.currency === 'TRY' && D.item.s === 'TRY=X') ? 4 : 2;
}

async function render(keepRange = false) {
  if (!D) return;
  const token = ++renderToken;
  const d = D;
  const intraRange = RANGES[state.range]?.intraday;
  if (intraRange && !d.intra[intraRange]) {
    setLoading(true);
    try {
      await ensureIntraday(intraRange);
    } catch (e) {
      if (token !== renderToken || d !== D) return;
      setLoading(false);
      if (/gün içi veri yok/.test(e?.message || '')) {
        // Bazı enstrümanların Yahoo'da gün içi verisi hiç yok: hata değil, bilgi göster
        state.view = null;
        syncControls();
        renderHeader();
        chart.setView({ points: [], formatter: (v) => String(v), up: true });
        renderLegend(null);
        renderMeasure(null, effectiveCur(), useAdj());
        showMsg('Bu enstrüman için gün içi (1G / 1H) veri yok. Daha uzun bir dönem seçin.');
        return;
      }
      showError(e, () => render());
      return;
    }
  }
  if (token !== renderToken || d !== D) return;
  // Karşılaştırılanların gün içi verisi (yoksa o enstrüman bu dönemde gösterilmez)
  if (intraRange && state.compare.length) {
    await Promise.allSettled(state.compare.map((sym) => {
      const cd = CMP.get(sym);
      return cd && cd.daily ? ensureIntraday(intraRange, cd) : null;
    }));
    if (token !== renderToken || d !== D) return;
  }
  setLoading(false);
  hideMsg();

  const cur = effectiveCur();
  const adj = useAdj();
  const view = buildView(cur, adj);
  state.view = view;
  syncControls();
  renderHeader();
  if (!view) {
    showMsg('Bu dönem için veri yok.');
    chart.setView({ points: [], formatter: (v) => String(v), up: true });
    state.cmpView = [];
    renderMeasure(null, cur, adj);
    renderNotes(null, cur, false);
    return;
  }
  const cmp = compareSeries(view, cur);
  state.cmpView = cmp;
  const comparing = cmp.length > 0;
  state.peView = null;
  if (peActive()) { renderPe(keepRange); return; }
  const pct = state.mode === 'pct' || comparing; // karşılaştırmada her zaman yüzde
  const s = view.s;
  const points = s.time.map((t, i) => ({ time: t, value: pct ? s.v[i] / view.base : s.v[i] }));
  const up = s.v[s.v.length - 1] >= view.base;
  const formatter = pct ? (r) => F.fmtPctAxis(r - 1) : (v) => F.fmtPrice(v, cur, minDec());

  const m = computeMeasure(cur, adj);
  const { selection, markers } = measureOverlay(m, view, points);
  chart.setView({
    points, intraday: view.intraday, up, log: state.log, formatter,
    color: comparing ? CMP_COLORS[0] : null,
    title: comparing ? F.displaySymbol(D.item.s) : '',
    compare: cmp.map((c) => ({
      color: c.color, title: F.displaySymbol(c.sym),
      points: s.time.map((t, i) => (c.vals[i] == null ? { time: t } : { time: t, value: c.vals[i] / c.base })),
    })),
    baseValue: pct ? 1 : view.base,
    baseTitle: view.baseIsPrevClose ? 'Önceki kapanış' : '',
    selection, markers,
  }, keepRange);
  renderLegend(null);
  // Karşılaştırmada gösterge birkaç satır olabilir: çizgiler altında kalmasın diye üstte yer aç
  const chartH = $('chart').clientHeight || 1;
  chart.setTopMargin(comparing ? Math.min(0.42, ($('legend').offsetHeight + 18) / chartH) : 0.1);
  renderMeasure(m, cur, adj);
  const earliest = m?.k0 && m.k0 < s.k[0] ? m.k0 : s.k[0];
  renderNotes(view, cur, !!(view.truncated || m?.truncated), earliest);
}

// ---------------------------------------------------------------------------
// Tarihsel F/K görünümü
// ---------------------------------------------------------------------------

function peActive() {
  return state.mode === 'pe' && !!D?.fk && state.compare.length === 0;
}

const fmtPe = (v) => F.fmtNumber(v, v >= 100 ? 0 : 1);

/** Büyük tutarlar: 146,9 milyar ₺ */
function fmtBig(v, cur) {
  const a = Math.abs(v);
  const [d, u] = a >= 1e12 ? [1e12, 'trilyon'] : a >= 1e9 ? [1e9, 'milyar'] : a >= 1e6 ? [1e6, 'milyon'] : [1, ''];
  const sym = cur === 'TRY' ? '₺' : cur === 'USD' ? '$' : cur;
  return `${F.fmtNumber(v / d, Math.abs(v / d) >= 100 ? 0 : 1)}${u ? ' ' + u : ''} ${sym}`;
}
const periodLabel = (end) => `${end.slice(0, 4)}/${+end.slice(5, 7)}`;

function renderPe(keepRange) {
  // F/K yerel para biriminde, temettüsüz kapanıştan hesaplanır
  const pv = buildView(D.native, false);
  if (!pv) return;
  let vals = pv.s.k.map((k, i) => peAt(D.fk, k, pv.s.v[i]));
  // Grafik F/K'nın hesaplanabildiği ilk günden başlar (kâr verisi fiyat geçmişinden kısa)
  const first = vals.findIndex((v) => v != null);
  if (first > 0) {
    pv.s = sliceSeries(pv.s, first);
    vals = vals.slice(first);
  }
  state.view = pv;
  const s = pv.s;
  let lo = 0, hi = s.k.length - 1, m = null;
  if (state.measure.kind === 'dates' && !pv.intraday) {
    const a = s.k.findIndex((k) => k >= state.measure.from);
    const b = lastIndexAtOrBefore(s.k, state.measure.to);
    if (a >= 0 && b > a) { lo = a; hi = b; m = { k0: s.k[lo], k1: s.k[hi] }; }
  }
  const st = peStats(s.k.slice(lo, hi + 1), vals.slice(lo, hi + 1));
  state.peView = { s, vals, st, m };
  const points = s.time.map((t, i) => (vals[i] == null ? { time: t } : { time: t, value: vals[i] }));
  const { selection, markers } = measureOverlay(m, pv, points);
  const flags = [];
  if (D.fk.tms29 && !pv.intraday) {
    const i = s.k.findIndex((k) => k >= TMS29_KEY);
    if (i > 0) flags.push({ time: s.time[i], text: 'TMS 29' });
  }
  const guides = st ? [
    { value: st.med, title: 'Ortanca', strong: true },
    { value: st.min.v, title: '' },
    { value: st.max.v, title: '' },
  ] : [];
  chart.setView({
    points, intraday: pv.intraday, up: true, log: state.log, formatter: fmtPe,
    color: CMP_COLORS[0], title: '', compare: [], baseValue: null, selection, markers, flags, guides,
  }, keepRange);
  chart.setTopMargin(0.1);
  renderLegend(null);
  renderPeMeasure(st);
  renderPeNotes();
  if (!st) showMsg('Bu dönemde F/K hesaplanamıyor: şirket zarar etmiş ya da kâr verisi yok.');
}

function renderPeMeasure(st) {
  const hero = $('resPct');
  const detail = $('resDetail');
  const extra = $('resExtra');
  $('calcTitle').textContent = 'F/K özeti';
  detail.textContent = '';
  extra.textContent = '';
  $('resCmp').hidden = true;
  $('resetMeasure').hidden = state.measure.kind === 'period';
  const pv = state.peView;
  $('fromDate').value = pv?.m?.k0 || pv?.s.k[0] || '';
  $('toDate').value = pv?.m?.k1 || pv?.s.k[pv.s.k.length - 1] || '';
  hero.className = 'hero flat';
  if (!st) { hero.textContent = '—'; detail.textContent = 'Seçilen dönemde F/K yok.'; return; }
  hero.textContent = fmtPe(st.last.v);
  hero.append(span('mult', 'F/K'));
  detail.append(peVerdict(st, pv));
  const cm = peCommentsBox(pv);
  if (cm) detail.append(cm);
  detail.append(
    document.createTextNode(`Dönem ortancası ${fmtPe(st.med)} · ortalaması ${fmtPe(st.avg)}  `),
    span('muted', `${F.fmtDateKeyNumeric(pv.m ? pv.m.k0 : pv.s.k[0])} → ${F.fmtDateKeyNumeric(st.last.k)}`),
  );
  const items = [
    ['En düşük', `${fmtPe(st.min.v)} (${F.fmtDateKeyNumeric(st.min.k)})`],
    ['En yüksek', `${fmtPe(st.max.v)} (${F.fmtDateKeyNumeric(st.max.k)})`],
    ['Dönem içindeki yeri', `%${Math.round(st.rank * 100)} (0 = en düşük, 100 = en yüksek)`],
    ['Kâr getirisi (1 ÷ F/K)', `%${F.fmtNumber(100 / st.last.v, 1)}`],
  ];
  const e = earningsAt(D.fk, st.last.k);
  if (e) items.push(['Son 12 ay net kâr', `${fmtBig(e[1], D.native)} (${periodLabel(e[2])} bilançosu)`]);
  if (D.fk.idx) items.push(['Hesaba katılan şirket', `${D.fk.n} / ${D.fk.of}`]);
  for (const [k, v] of items) {
    const el = document.createElement('span');
    el.append(span('muted', k + ': '), Object.assign(document.createElement('b'), { textContent: v }));
    extra.append(el);
  }
}

/**
 * Şu anki F/K'yı hissenin kendi geçmişiyle karşılaştırır: dönemin ortancasına göre ucuz / ederinde / pahalı,
 * ve F/K ortancaya dönerse (kâr aynı kalırsa) fiyatın ne olacağı. Enflasyon muhasebesine geçişi kapsayan BIST
 * dönemlerinde yalnız geçiş sonrasına göre olanı da gösterilir.
 */
function peVerdict(st, pv) {
  const box = document.createElement('div');
  box.className = 'pe-verdict';
  const MIN_DAYS = 500; // ~2 yıllık işlem günü
  if (st.n < MIN_DAYS) {
    box.append(span('muted', 'Ucuz / pahalı karşılaştırması için en az 2 yıllık F/K gerekir; daha uzun bir dönem seçin (ör. 10Y).'));
    return box;
  }
  const line = (ref, label) => {
    const v = peValuation(st.last.v, ref);
    if (!v) return;
    const row = document.createElement('div');
    row.className = 'pe-row';
    const cls = v.level === 'fair' ? 'flat' : v.dev < 0 ? 'up' : 'down';
    const pct = `%${F.fmtNumber(Math.abs(v.dev) * 100, Math.abs(v.dev) < 0.1 ? 1 : 0)}`;
    row.append(span(`pe-badge ${cls}`, `${VALUATION_LABEL[v.level]}${v.level === 'fair' ? '' : ' ' + pct}`));
    const where = v.dev < 0 ? `${pct} altında` : v.dev > 0 ? `${pct} üstünde` : 'tam üstünde';
    const move = v.mult >= 1
      ? `fiyat ${F.fmtNumber(v.mult, 2)} kat olurdu (+%${F.fmtNumber((v.mult - 1) * 100, 0)})`
      : `fiyat %${F.fmtNumber((1 - v.mult) * 100, 0)} düşerdi (${F.fmtNumber(v.mult, 2)} kat)`;
    row.append(span('pe-text', `${label} (${fmtPe(ref)}) ${where}. F/K bu ortancaya dönerse, kâr aynı kalırsa ${move}.`));
    box.append(row);
  };
  line(st.med, 'F/K, dönemin ortancasının');
  // BIST: enflasyon muhasebesi öncesi ve sonrası birebir karşılaştırılamaz; yalnız sonrasına göre de göster
  if (D.fk.tms29 && pv.s.k[0] < TMS29_KEY) {
    const i0 = pv.s.k.findIndex((k) => k >= TMS29_KEY);
    const st2 = i0 > 0 ? peStats(pv.s.k.slice(i0), pv.vals.slice(i0)) : null;
    if (st2 && st2.n >= 250) line(st2.med, `Yalnız enflasyon muhasebesi sonrasına göre (${F.fmtDateKeyNumeric(TMS29_KEY)}'ten beri) ortancanın`);
  }
  box.append(span('pe-note muted', (D.fk?.idx ? 'Endeksin' : 'Hissenin') + ' kendi geçmişine göre basit bir karşılaştırmadır: büyüme, faiz ya da kâr beklentisi değiştiyse geçmişin ortancası bugün için "eder" olmayabilir. Yatırım tavsiyesi değildir.'));
  return box;
}

/** Verinin kendisinden çıkan otomatik yorumlar (kural tabanlı; bkz. peComments). */
function peCommentsBox(pv) {
  const shortName = (sym) => {
    const n = state.bySym.get(sym)?.n || sym.replace(/\.IS$/, '');
    return n.replace(/\s*\((Class|Seri|Series) [A-C]\)/gi, '').replace(/,?\s+(Inc\.?|Corp(oration|\.)?|Company|Co\.|Ltd\.?|plc|N\.V\.|Holdings?|Class [A-C]|A\.Ş\.?)(?=\s|$)/gi, '').trim() || sym;
  };
  const list = peComments(D.fk, pv.s.k, pv.s.v, {
    num: (v, d) => F.fmtNumber(v, d),
    money: (v) => fmtBig(v, D.native),
    name: shortName,
    period: periodLabel,
  });
  if (!list.length) return null;
  const box = document.createElement('div');
  box.className = 'pe-comments';
  box.append(span('pe-comments-title', 'Otomatik yorumlar'));
  for (const c of list) {
    const p = document.createElement('p');
    p.className = c.kind === 'warn' ? 'warn' : '';
    p.textContent = (c.kind === 'warn' ? '⚠️ ' : '• ') + c.text;
    box.append(p);
  }
  box.append(span('pe-note muted', 'Bu yorumlar bilanço verisinden kurallarla otomatik üretilir; şirket açıklamalarını ve haberleri bilmez.'));
  return box;
}

function renderPeNotes() {
  const el = $('notes');
  el.textContent = '';
  const add = (t) => { const p = document.createElement('p'); p.textContent = t; el.append(p); };
  const fk = D.fk;
  if (fk.idx) {
    add(`ℹ️ Endeks F/K'sı, endeksin bugünkü bileşenleriyle hesaplanır: toplam piyasa değeri ÷ toplam son 12 ay net kâr (zarar eden şirketler dahil). Geçmişte endekste olmayan şirketler de sayılır, endeksten çıkanlar sayılmaz. ${fk.n} / ${fk.of} şirketin verisi var${fk.note ? `; ${fk.note}` : ''}.`);
  } else {
    add('ℹ️ F/K = piyasa değeri ÷ son 12 ayın net kârı (ana ortaklık payı). Her bilanço, açıklandığı günden itibaren kullanılır.');
  }
  if (fk.src === 'isyatirim') {
    add('ℹ️ Bilançoların açıklandığı gün yaklaşıktır: çeyrek sonundan 45 gün (1. ve 3. çeyrek), 60 gün (6 ay) ve 70 gün (yıllık) sonra.');
    add('⚠️ 2023 yıl sonu bilançolarından itibaren şirketler enflasyon muhasebesi (TMS 29) uyguluyor; kâr o tarihten beri farklı yöntemle hesaplanıyor (grafikte "TMS 29" ile işaretli). Öncesi ve sonrası birebir karşılaştırılamaz; 2024\'ün ilk üç çeyreğindeki 12 aylık kâr iki yöntemi karıştırır.');
    add('ℹ️ Yüksek enflasyonda F/K olduğundan yüksek görünür: fiyat bugünün, kâr ise son 12 ayın lirasıyladır. Faiz yüksekken aynı F/K daha pahalıdır; "kâr getirisi" satırını faizle karşılaştırabilirsiniz.');
  } else {
    add('ℹ️ Bilançoların açıklandığı gün, SEC\'e bildirildiği gündür (10-Q / 10-K).');
  }
  add('ℹ️ Zarar edilen ya da F/K\'nın 200\'ü aştığı (kârın çok küçük olduğu) dönemler boş bırakılır.');
  add(`Kaynak: ${fk.src === 'isyatirim' ? 'İş Yatırım (mali tablolar ve piyasa değeri)' : 'SEC EDGAR (şirket bildirimleri)'}. Yatırım tavsiyesi değildir.`);
}

function measureOverlay(m, view, points) {
  const markers = [];
  let selection = null;
  const s = view.s;
  if (state.picking === 2 && state.pickX0 != null) {
    const i = lastIndexAtOrBefore(s.x, state.pickX0);
    if (i >= 0) markers.push({ time: points[i].time, text: 'Başlangıç' });
    return { selection, markers };
  }
  if (!m || state.measure.kind === 'period') return { selection, markers };
  const x0 = state.measure.kind === 'dates' ? keyToSec(m.k0) : m.x0;
  const x1 = state.measure.kind === 'dates' ? keyToSec(m.k1) : m.x1;
  if (view.intraday && state.measure.kind === 'dates') return { selection, markers };
  const i0 = lastIndexAtOrBefore(s.x, x0);
  const i1 = lastIndexAtOrBefore(s.x, x1);
  if (i0 < 0 || i1 <= i0 || s.x[i0] !== x0) return { selection, markers };
  const whole = i0 === 0 && i1 === s.x.length - 1;
  if (!whole) selection = points.slice(i0, i1 + 1);
  markers.push({ time: points[i0].time, text: 'Başlangıç' }, { time: points[i1].time, text: 'Bitiş' });
  return { selection, markers };
}

function renderLegend(hover) {
  const el = $('legend');
  el.textContent = '';
  const v = state.view;
  if (!v || !v.s.v.length) return;
  if (state.peView && peActive()) {
    const pv = state.peView;
    let i = pv.s.k.length - 1;
    if (hover) { i = chart.indexAtTime(hover.time); if (i < 0) i = 0; }
    el.classList.remove('multi');
    const val = pv.vals[i];
    const e = earningsAt(D.fk, pv.s.k[i]);
    el.append(
      span('lg-val', val == null ? 'F/K —' : `F/K ${fmtPe(val)}`),
      span('lg-pct flat', e ? `12 ay kâr ${fmtBig(e[1], D.native)}` : ''),
      span('lg-date', F.fmtChartTime(pv.s.time[i], v.intraday)),
    );
    return;
  }
  let i = v.s.v.length - 1;
  if (hover) {
    i = chart.indexAtTime(hover.time);
    if (i < 0) i = 0;
  }
  const cur = effectiveCur();
  const val = v.s.v[i];
  const p = val / v.base - 1;
  const dir = (x) => (x > 0 ? 'up' : x < 0 ? 'down' : 'flat');
  const mult = (x) => (F.fmtMult(x) ? `(${F.fmtMult(x)})` : '');
  const cmp = state.cmpView || [];
  el.classList.toggle('multi', cmp.length > 0);
  if (cmp.length) {
    // Karşılaştırma: her enstrümanın o güne kadarki değişimi, kendi renginde
    const item = (color, sym, x) => {
      const r = span('lg-item', '');
      const dot = span('lg-dot', '');
      dot.style.background = color;
      r.append(dot, span('lg-sym', F.displaySymbol(sym)), span('lg-pct ' + (x == null ? 'flat' : dir(x)), x == null ? '—' : F.fmtPct(x)), span('lg-mult', x == null ? '' : mult(x)));
      return r;
    };
    el.append(item(CMP_COLORS[0], D.item.s, p));
    for (const c of cmp) el.append(item(c.color, c.sym, c.vals[i] == null ? null : c.vals[i] / c.base - 1));
    el.append(span('lg-date', F.fmtChartTime(v.s.time[i], v.intraday)));
    return;
  }
  const pctMode = state.mode === 'pct';
  const a = span('lg-val', pctMode ? F.fmtPct(p) : F.fmtPrice(val, cur, minDec()));
  const b = span('lg-pct ' + (pctMode ? 'flat' : dir(p)), pctMode ? F.fmtPrice(val, cur, minDec()) : F.fmtPct(p));
  el.append(a, b, span('lg-mult', mult(p)), span('lg-date', F.fmtChartTime(v.s.time[i], v.intraday)));
}

function renderHeaderPlaceholder(item) {
  $('symName').textContent = item.n || item.s;
  $('symSub').textContent = F.displaySymbol(item.s);
  $('lastPrice').textContent = '';
  $('dayChange').textContent = '';
  document.title = `${F.displaySymbol(item.s)} — Grafik`;
  renderFav();
}

function renderHeader() {
  const it = D.item;
  $('symName').textContent = it.n;
  const ex = EXCHANGE_LABEL[D.daily.exchange] || D.daily.exchange || '';
  const curNote = D.native === 'TRY' ? 'TL' : D.native;
  $('symSub').textContent = D.basket
    ? `${D.basket.used.length} varlık · bugünkü ağırlıklarla · temettü dahil`
    : [F.displaySymbol(it.s), ex, TYPE_LABEL[it.t] || '', curNote].filter(Boolean).join(' · ');
  const cur = effectiveCur();
  const full = fullSeries(cur, false);
  if (full && full.v.length) {
    const n = full.v.length;
    const last = full.v[n - 1];
    $('lastPrice').textContent = F.fmtPrice(last, cur, minDec());
    const dc = $('dayChange');
    if (n > 1) {
      const p = last / full.v[n - 2] - 1;
      dc.textContent = `${p > 0 ? '▲' : p < 0 ? '▼' : ''} ${F.fmtPct(p)} · ${F.fmtDateKey(full.k[n - 1])}`;
      dc.className = 'delta ' + (p > 0 ? 'up' : p < 0 ? 'down' : 'flat');
    } else dc.textContent = '';
  }
  document.title = `${F.displaySymbol(it.s)} ${$('lastPrice').textContent} — Grafik`;
  renderFav();
}

function renderMeasure(m, cur, adj) {
  $('calcTitle').textContent = 'Tarih aralığı getirisi';
  const hero = $('resPct');
  const detail = $('resDetail');
  const extra = $('resExtra');
  detail.textContent = '';
  extra.textContent = '';
  $('resetMeasure').hidden = state.measure.kind === 'period';
  if (D) {
    $('fromDate').min = $('toDate').min = D.daily.k[0];
    $('fromDate').max = $('toDate').max = D.daily.k[D.daily.k.length - 1];
  }
  renderCompareResult(m, cur);
  if (!m) {
    hero.textContent = '—';
    hero.className = 'hero flat';
    detail.textContent = 'Seçilen aralıkta veri yok.';
    return;
  }
  const typed = state.measure.kind === 'dates';
  $('fromDate').value = (typed ? state.measure.from : m.k0) || '';
  $('toDate').value = (typed ? state.measure.to : m.k1) || '';
  hero.className = 'hero ' + (m.pct > 0 ? 'up' : m.pct < 0 ? 'down' : 'flat');
  hero.textContent = '';
  const arrow = document.createElement('span');
  arrow.className = 'arrow-icon';
  arrow.textContent = m.pct > 0 ? '▲' : m.pct < 0 ? '▼' : '';
  hero.append(arrow, document.createTextNode(F.fmtPct(m.pct)));
  if (F.fmtMult(m.pct)) hero.append(span('mult', `(${F.fmtMult(m.pct)})`));

  const md = minDec();
  detail.append(
    document.createTextNode(`${F.fmtPrice(m.v0, cur, md)} → ${F.fmtPrice(m.v1, cur, md)}  `),
    span('muted', `${m.label0} → ${m.label1}${m.closes ? ' (kapanış)' : ''}`),
  );

  const items = [];
  if (m.days >= 1) items.push(['Süre', F.fmtDuration(m.k0, m.k1, m.days)]);
  const ann = annualized(m.pct, m.days);
  if (ann != null) items.push(['Yıllık ortalama', F.fmtPct(ann)]);
  const other = cur === 'TRY' ? 'USD' : 'TRY';
  if (!D.item.lockCur && convAvailable(other)) {
    const mo = safe(() => computeMeasure(other, adj));
    if (mo) {
      // Kur verisi eksikliğinden farklı bir tarihten başlıyorsa belirt
      const note = mo.k0 && m.k0 && mo.k0 !== m.k0 && state.measure.kind !== 'points' ? ` (başlangıç ${F.fmtDateKeyNumeric(mo.k0)})` : '';
      items.push([`${F.CUR_LABEL[other]} bazında${note}`, `${F.fmtPct(mo.pct)} (${F.fmtMult(mo.pct)})`]);
    }
  }
  if (hasDivs()) {
    const ma = safe(() => computeMeasure(cur, !adj));
    if (ma && Math.abs(ma.pct - m.pct) > 5e-5) items.push([adj ? 'Temettüsüz (sadece fiyat)' : 'Temettü dahil', `${F.fmtPct(ma.pct)} (${F.fmtMult(ma.pct)})`]);
  }
  for (const [k, v] of items) {
    const el = document.createElement('span');
    el.append(span('muted', k + ': '), Object.assign(document.createElement('b'), { textContent: v }));
    extra.append(el);
  }
}

/** Karşılaştırma tablosu: aynı tarihlerde her enstrümanın getirisi, büyükten küçüğe. */
function renderCompareResult(m, cur) {
  const box = $('resCmp');
  box.textContent = '';
  const cmp = state.cmpView || [];
  box.hidden = !(m && cmp.length);
  if (box.hidden) return;
  const rows = [{ sym: D.item.s, name: D.item.n, color: CMP_COLORS[0], pct: m.pct }];
  for (const c of cmp) {
    const r = compareMeasure(c, m, cur);
    rows.push({ sym: c.sym, name: c.d.item.n, color: c.color, pct: r ? r.pct : null, late: r?.late ? r.k0 : null });
  }
  rows.sort((a, b) => (b.pct ?? -Infinity) - (a.pct ?? -Infinity));
  const head = document.createElement('div');
  head.className = 'cmp-head';
  head.textContent = `Karşılaştırma · aynı tarihler, ${F.CUR_LABEL[cur] || cur}${state.tr ? ', temettü dahil' : ''}`;
  box.append(head);
  rows.forEach((r, i) => {
    const row = document.createElement('div');
    row.className = 'cmp-row';
    const dot = span('lg-dot', '');
    dot.style.background = r.color;
    const name = span('cmp-name', '');
    name.append(span('cmp-sym', `${i + 1}. ${F.displaySymbol(r.sym)}`), span('muted', ` ${r.name || ''}`));
    if (r.late) name.append(span('muted', ` · ${F.fmtDateKeyNumeric(r.late)}'den itibaren`));
    const val = span('cmp-val ' + (r.pct == null ? 'flat' : r.pct > 0 ? 'up' : r.pct < 0 ? 'down' : 'flat'), r.pct == null ? '—' : F.fmtPct(r.pct));
    row.append(dot, name, val, span('cmp-mult', r.pct == null ? '' : F.fmtMult(r.pct)));
    if (i === 0 && rows.length > 1 && r.pct != null) row.classList.add('best');
    box.append(row);
  });
  const valid = rows.filter((r) => r.pct != null);
  if (valid.length >= 2) {
    const best = valid[0], worst = valid[valid.length - 1];
    const diff = (best.pct - worst.pct) * 100;
    const ratio = (1 + best.pct) / (1 + worst.pct);
    const sum = document.createElement('div');
    sum.className = 'cmp-sum';
    sum.append(
      document.createTextNode(`En çok artan `), Object.assign(document.createElement('b'), { textContent: F.displaySymbol(best.sym) }),
      document.createTextNode(` · en az artan ile farkı ${F.fmtNumber(diff, Math.abs(diff) >= 100 ? 0 : 1)} puan`),
      document.createTextNode(ratio > 0 && Number.isFinite(ratio) ? ` (paranız ${F.fmtNumber(ratio, ratio >= 10 ? 1 : 2)} kat fazla büyüdü)` : ''),
    );
    box.append(sum);
  }
}

function renderNotes(view, cur, truncated, earliest) {
  const el = $('notes');
  el.textContent = '';
  if (!D) return;
  const add = (...nodes) => { const p = document.createElement('p'); p.append(...nodes); el.append(p); };
  const it = D.item;
  if (D.basket) {
    const pct = (w) => `%${F.fmtNumber(w * 100, w * 100 < 10 ? 1 : 0)}`;
    add(`📊 ${D.basket.used.map((u) => `${u.s === CASH_SYM ? 'Nakit' : F.displaySymbol(u.s)} ${pct(u.w)}`).join(' · ')}`);
    add('ℹ️ Portföy bugünkü ağırlıklarıyla, geçmişte her gün bu oranlara göre yeniden dengelenmiş gibi hesaplanır; hisse ve ETF\'lerde temettüler dahil (toplam getiri). Nakit TL olarak sabit kalır.');
    if (D.basket.missing.length) {
      add(`⚠️ Verisi bulunamayanlar dışarıda bırakıldı, ağırlıkları diğerlerine dağıtıldı: ${D.basket.missing.map(F.displaySymbol).join(', ')}.`);
    }
  }
  if (it.note) add(`ℹ️ ${it.note}.`);
  if (D.daily.exchange === 'TEFAS') {
    add('ℹ️ Fon fiyatları TEFAS\'tan; fon getirisini (faiz, temettü) zaten içerir, grafik toplam getiridir.');
    add(`ℹ️ Fon geçmişi ${F.fmtDateKeyNumeric(D.daily.k[0])} tarihinden itibaren: TEFAS fon fiyatlarını yalnız son 5 yıl için yayınlıyor. Kaydedilen günler silinmez, geçmiş zamanla uzar.`);
  }
  if (it.tr) {
    const tr = state.bySym.get(it.tr);
    const btn = document.createElement('button');
    btn.className = 'linklike';
    btn.textContent = tr ? tr.n : it.tr;
    btn.onclick = () => selectSymbol(it.tr);
    add('ℹ️ Bu bir fiyat endeksidir, temettüleri içermez. Toplam getiri için: ', btn);
  } else if (it.t === 'index' && D.native === 'TRY') {
    add('ℹ️ BIST endeksleri fiyat endeksidir (temettüler hariç).');
  }
  if (it.lockCur) add('ℹ️ Bu enstrüman zaten bir kur olduğu için yalnızca TL cinsinden gösterilir.');
  if (view?.cmpFrom) {
    add(`ℹ️ Karşılaştırma, verisi en geç başlayan ${F.displaySymbol(view.cmpFrom.sym)}'in ilk günü olan ${F.fmtDateKeyNumeric(view.cmpFrom.key)} tarihinden başlıyor; hepsi bu günden itibaren aynı noktadan ölçülür.`);
  }
  {
    // Fiyat uzun süredir hiç değişmiyorsa (işlem durdurulmuş olabilir) uyar
    const c = D.daily.c;
    let i = c.length - 1;
    while (i > 0 && c[i - 1] === c[i]) i--;
    if (c.length - 1 - i >= 20) add(`⚠️ Fiyat ${F.fmtDateKeyNumeric(D.daily.k[i])} tarihinden beri hiç değişmiyor; bu enstrüman işleme kapalı olabilir.`);
  }
  if (state.tr && !hasDivs() && (it.t === 'stock' || it.t === 'etf')) add('ℹ️ Bu enstrüman için temettü kaydı bulunmuyor; grafik fiyat getirisini gösterir.');
  if (useAdj()) {
    const src = D.daily.src === 'isyatirim' ? ' (temettü ve sermaye artırımı kayıtları: İş Yatırım)' : '';
    add(`✓ Toplam getiri: ${D.daily.divs.length} temettü ödemesi, ödendiği gün yeniden yatırılmış kabul edildi${src}.`);
  }
  if (cur !== D.native && !it.lockCur) {
    const fxNames = conversionPlan(D.native, cur).map((p) => 'USD/' + p.fx.replace('=X', ''));
    const conv = `${F.CUR_LABEL[cur] || cur} karşılığı, her günün ${fxNames.join(' ve ')} kuru ile hesaplanır.`;
    add(`↔ ${conv}`);
    const full = fullSeries(cur, useAdj());
    if (truncated && full) {
      add(`⚠️ Kur verisi ${F.fmtDateKeyNumeric(full.k[0])} tarihinden itibaren mevcut; daha eski fiyatlar ${F.CUR_LABEL[cur] || cur} cinsinden gösterilemiyor.`);
    }
  }
  if (!convAvailable(state.cur) && !it.lockCur) add(`⚠️ Kur verisi alınamadığı için ${D.native} cinsinden gösteriliyor.`);
  // Düzeltme görüntülenen dönemi etkiliyorsa not düş; çoksa (eski BIST verisi) tek satırda özetle
  const fixes = (D.daily.fixes || []).filter((f) => earliest && (f.to || f.k) >= earliest); // dönem düzeltmesi görünen aralıkla kesişiyorsa
  if (fixes.length > 3) {
    const last = fixes[fixes.length - 1];
    add(`🔧 Bu dönemde Yahoo verisindeki ${fixes.length} hata düzeltildi (fiyata yansıtılmamış bedelsiz/bölünmeler, hatalı fiyatlar). En sonuncusu: ${F.fmtDateKeyNumeric(last.k)}.`);
  } else {
    for (const f of fixes) add(fixNote(f));
  }
}

// İş Yatırım olay türleri (SHT_KODU)
const CA_NAMES = {
  '01': 'Bedelli sermaye artırımı', '02': 'Bedelsiz sermaye artırımı', '03': 'Bedelli ve bedelsiz sermaye artırımı',
  '05': 'Bedelsiz sermaye artırımı ve temettü', '06': 'Bedelli sermaye artırımı ve temettü', '07': 'Sermaye artırımı (rüçhan hakkı kısıtlanarak)',
  '08': 'Bedelli, bedelsiz sermaye artırımı ve temettü', '09': 'Bedelsiz sermaye artırımı (temettüden)', '78': 'Sermaye azaltımı',
  '89': 'Bedelsiz pay ayrılması', '90': 'Birleşme', '98': 'İkincil halka arz',
};

function fixNote(f) {
  const day = F.fmtDateKeyNumeric(f.k);
  const shares = (r) => F.fmtNumber(r, Number.isInteger(r) ? 0 : 2);
  switch (f.type) {
    case 'ca':
      return `🔧 ${day}: ${CA_NAMES[f.t] || 'Sermaye değişikliği'}; önceki fiyatlar resmi ayar oranıyla (×${F.fmtNumber(f.factor, f.factor < 0.1 ? 4 : 3)}) düzeltildi (kaynak: İş Yatırım).`;
    case 'split':
      return `🔧 ${day}: Bölünme / bedelsiz (1 pay → ${shares(f.ratio)} pay) Yahoo verisinde fiyata yansıtılmamıştı; önceki fiyatlar buna göre düzeltildi.`;
    case 'corp':
      return f.factor < 1
        ? `🔧 ${day}: Fiyattaki ani ${F.fmtPct(f.factor - 1)} değişim bedelsiz / bölünme kaynaklı (Borsa İstanbul'da günlük sınır %10); önceki fiyatlar buna göre düzeltildi.`
        : `🔧 ${day}: Fiyattaki ani ${F.fmtPct(f.factor - 1)} değişim sermaye azaltımı / pay birleştirme ya da veri hatası (Borsa İstanbul'da günlük sınır %10); önceki fiyatlar buna göre düzeltildi.`;
    case 'spike':
      return `🔧 ${day}: Ertesi gün geri dönen hatalı fiyat düzeltildi.`;
    case 'phantom':
      return `🔧 ${day}: Yahoo'nun uyguladığı bölünme / bedelsiz (1 pay → ${shares(f.ratio)} pay) resmi kayıtlarda yok; geri alındı.`;
    case 'frozen':
      return `🔧 ${day} – ${F.fmtDateKeyNumeric(f.to)}: Yahoo bu dönemde fiyatı güncellememişti; gerçek işlem fiyatları İş Yatırım'dan alındı.`;
    case 'gap':
      return `🔧 ${day}: Yahoo bu günün kapanışını boş bırakmıştı; gerçek kapanış İş Yatırım'dan alındı.`;
    case 'missing':
      return `🔧 ${day}: Yahoo bu günü hiç vermemişti; gerçek kapanış İş Yatırım'dan alındı.`;
    case 'rescale':
      return `🔧 Veri düzeltmesi: ${day} tarihindeki hatalı fiyat sıçraması (×${F.fmtNumber(f.factor, f.factor >= 10 ? 0 : 2)}) düzeltildi.`;
    case 'div-skip':
      return `🔧 ${day} tarihli hatalı görünen temettü kaydı hesaba katılmadı.`;
    default:
      return `🔧 ${day}: Veri düzeltmesi yapıldı.`;
  }
}

const span = (cls, text) => Object.assign(document.createElement('span'), { className: cls, textContent: text });
const safe = (fn) => { try { return fn(); } catch { return null; } };

// ---------------------------------------------------------------------------
// Durum mesajları
// ---------------------------------------------------------------------------

function setLoading(on) {
  $('chartCard').classList.toggle('loading', on);
  if (on && !state.view) showMsg('Yükleniyor…');
}

function showMsg(text) {
  const el = $('chartMsg');
  el.textContent = text;
  el.hidden = false;
}

function hideMsg() {
  $('chartMsg').hidden = true;
}

function showError(e, retry) {
  const el = $('chartMsg');
  el.textContent = '';
  const box = document.createElement('div');
  box.className = 'err';
  const b = document.createElement('b');
  b.textContent = 'Veri alınamadı';
  const p = document.createElement('div');
  p.textContent = e?.message || String(e);
  box.append(b, p);
  if (retry) {
    const btn = document.createElement('button');
    btn.className = 'btn';
    btn.style.marginTop = '10px';
    btn.textContent = 'Tekrar dene';
    btn.onclick = retry;
    box.append(btn);
  }
  el.append(box);
  el.hidden = false;
}

// ---------------------------------------------------------------------------
// Kontroller
// ---------------------------------------------------------------------------

function buildRangeButtons() {
  const seg = $('rangeSeg');
  for (const [key, r] of Object.entries(RANGES)) {
    const b = document.createElement('button');
    b.dataset.v = key;
    b.textContent = r.label;
    seg.append(b);
  }
}

function syncControls() {
  for (const b of $('rangeSeg').children) b.setAttribute('aria-pressed', String(b.dataset.v === state.range));
  const comparing = state.compare.length > 0; // karşılaştırmada her zaman yüzde gösterilir
  const peOk = !!D?.fk;
  const shownMode = comparing ? 'pct' : state.mode === 'pe' && !peOk ? 'price' : state.mode;
  for (const b of $('modeSeg').children) {
    b.setAttribute('aria-pressed', String(b.dataset.v === shownMode));
    if (b.dataset.v === 'pe') {
      b.hidden = !peOk; // yalnız BIST / ABD hisseleri ve BIST 100, S&P 500, Nasdaq 100
      b.disabled = comparing;
      b.title = comparing ? 'Karşılaştırmada F/K gösterilmez' : 'Tarihsel F/K (fiyat / son 12 ay net kâr)';
      continue;
    }
    b.disabled = comparing && b.dataset.v === 'price';
    b.title = b.disabled ? 'Karşılaştırmada grafik yüzde değişim olarak gösterilir' : '';
  }
  const cur = effectiveCur();
  for (const b of $('curSeg').children) {
    b.setAttribute('aria-pressed', String(b.dataset.v === cur));
    b.disabled = !!(D && (D.item.lockCur || !convAvailable(b.dataset.v)));
  }
  const trOk = hasDivs();
  $('trChk').checked = state.tr;
  $('trChk').disabled = !trOk;
  $('trWrap').classList.toggle('disabled', !trOk);
  $('trWrap').title = trOk
    ? 'Temettüler ödendiği gün yeniden yatırılmış gibi hesaplanır (toplam getiri)'
    : 'Bu enstrümanda temettü yok (endeks, emtia, kur vb.)';
  $('logChk').checked = state.log;
  if (peActive()) {
    // F/K para biriminden ve temettüden bağımsız
    for (const b of $('curSeg').children) b.disabled = true;
    $('trChk').disabled = true;
    $('trWrap').classList.add('disabled');
  }
}

function setRange(r) {
  if (state.range !== 'CUSTOM') state.lastRange = state.range;
  state.range = r;
  if (r !== 'CUSTOM') { state.lastRange = r; store.set('range', r); }
  state.measure = { kind: 'period' };
  cancelPick(false);
  writeHash();
  render();
}

function setMeasureDates(from, to) {
  if (!from || !to || !D) return;
  if (from > to) [from, to] = [to, from];
  state.measure = { kind: 'dates', from, to };
  const v = state.view;
  const inWindow = v && !v.intraday && from >= v.s.k[0] && to <= v.s.k[v.s.k.length - 1];
  if (!inWindow) {
    if (state.range !== 'CUSTOM') state.lastRange = state.range;
    state.range = 'CUSTOM';
    state.custom = { from, to };
  }
  render(inWindow);
}

function resetMeasure() {
  state.measure = { kind: 'period' };
  if (state.range === 'CUSTOM') state.range = state.lastRange;
  render();
}

function updatePickUI() {
  const hint = $('pickHint');
  $('pickBtn').classList.toggle('active', state.picking > 0);
  $('chartCard').classList.toggle('picking', state.picking > 0);
  hint.hidden = !state.picking;
  hint.textContent = state.picking === 1 ? '1/2 · Başlangıç noktasına tıklayın' : '2/2 · Bitiş noktasına tıklayın';
}

function cancelPick(rerender = true) {
  if (!state.picking) return;
  state.picking = 0;
  state.pickX0 = null;
  updatePickUI();
  if (rerender) render(true);
}

function onChartClick(time) {
  if (!state.picking || !state.view) return;
  const s = state.view.s;
  const i = chart.indexAtTime(time);
  if (i < 0) return;
  if (state.picking === 1) {
    state.pickX0 = s.x[i];
    state.picking = 2;
    updatePickUI();
    render(true);
    return;
  }
  let i0 = lastIndexAtOrBefore(s.x, state.pickX0);
  let i1 = i;
  if (i1 < i0) [i0, i1] = [i1, i0];
  if (i0 === i1) return;
  state.picking = 0;
  state.pickX0 = null;
  updatePickUI();
  state.measure = state.view.intraday
    ? { kind: 'points', x0: s.x[i0], x1: s.x[i1] }
    : { kind: 'dates', from: s.k[i0], to: s.k[i1] };
  render(true);
}

function bindControls() {
  $('rangeSeg').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b) setRange(b.dataset.v);
  });
  $('modeSeg').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    state.mode = b.dataset.v;
    store.set('mode', state.mode);
    // F/K'da kısa dönem anlamsız: geçmişle karşılaştırma için en az 10 yıl göster
    if (state.mode === 'pe' && ['1D', '1W', '1M', '3M', '6M', '1Y', '3Y', '5Y'].includes(state.range)) {
      state.range = '10Y';
      state.lastRange = '10Y';
      store.set('range', state.range);
      state.measure = { kind: 'period' };
      writeHash();
      return render();
    }
    render(true);
  });
  $('curSeg').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || b.disabled) return;
    state.cur = b.dataset.v;
    store.set('cur', state.cur);
    render(true);
  });
  $('trChk').addEventListener('change', (e) => {
    state.tr = e.target.checked;
    store.set('tr', state.tr);
    render(true);
  });
  $('logChk').addEventListener('change', (e) => {
    state.log = e.target.checked;
    store.set('log', state.log);
    render(true);
  });
  const onDate = () => setMeasureDates($('fromDate').value, $('toDate').value);
  $('fromDate').addEventListener('change', onDate);
  $('toDate').addEventListener('change', onDate);
  $('pickBtn').addEventListener('click', () => {
    if (state.picking) return cancelPick();
    state.picking = 1;
    state.pickX0 = null;
    updatePickUI();
  });
  $('resetMeasure').addEventListener('click', resetMeasure);
  bindCompare();
  $('favBtn').addEventListener('click', toggleFav);
  $('themeBtn').addEventListener('click', toggleTheme);
  $('menuBtn').addEventListener('click', () => document.body.classList.add('drawer-open'));
  $('closeSide').addEventListener('click', closeDrawer);
  $('scrim').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { cancelPick(); closeDrawer(); }
    const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '');
    if (e.key === '/' && !typing) { e.preventDefault(); document.body.classList.add('drawer-open'); $('search').focus(); }
  });
  window.addEventListener('hashchange', () => {
    const h = readHash();
    if (h.r && h.r !== state.range && RANGES[h.r]) { state.range = h.r; state.measure = { kind: 'period' }; }
    if (h.c.join(',') !== state.compare.join(',')) { state.compare = h.c; renderCompareBar(); loadCompares(); }
    if (h.basket && serializeBasket(h.basket.parts) !== (state.basket ? serializeBasket(state.basket.parts) : '')) {
      state.basket = h.basket;
      loadSymbol(BASKET_SYM, basketItem());
    } else if (h.s && h.s !== D?.sym && h.s !== state.item?.s) loadSymbol(h.s);
    else render();
  });
}

function closeDrawer() {
  document.body.classList.remove('drawer-open');
}

// ---------------------------------------------------------------------------
// Tema
// ---------------------------------------------------------------------------

function applyStoredTheme() {
  if (SKIN) {
    // Uygulamanın gece/gündüz ayarını izler; GENIUS yazı tipleri
    document.documentElement.classList.add('genius');
    if (EMBED) document.documentElement.classList.add('embed');
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600&family=IBM+Plex+Serif:wght@500&display=swap';
    document.head.append(link);
    return;
  }
  const t = store.get('theme', null);
  if (t) document.documentElement.dataset.theme = t;
}

function currentThemeIsDark() {
  const t = document.documentElement.dataset.theme;
  if (t) return t === 'dark';
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function toggleTheme() {
  const next = currentThemeIsDark() ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  store.set('theme', next);
  chart.applyTheme();
}

// ---------------------------------------------------------------------------
// Liste, arama, favoriler
// ---------------------------------------------------------------------------

function indexCatalog() {
  state.bySym = new Map(state.catalog.items.map((it) => [it.s, it]));
  state.catalog.items.forEach((it, i) => {
    it._sym = F.normalizeText(F.displaySymbol(it.s));
    it._name = F.normalizeText(it.n);
    it._i = i; // katalog sırası (ETF'ler fon büyüklüğüne göre sıralı)
  });
}

function renderChips() {
  const el = $('groupChips');
  el.textContent = '';
  const chips = [{ id: 'all', short: 'Tümü' }, { id: 'fav', short: '★ Favoriler' }, ...state.catalog.groups];
  if (!chips.some((c) => c.id === state.group)) state.group = 'all';
  for (const g of chips) {
    const b = document.createElement('button');
    b.className = 'chip';
    b.setAttribute('role', 'tab');
    b.dataset.g = g.id;
    b.textContent = g.short;
    b.setAttribute('aria-selected', String(g.id === state.group));
    el.append(b);
  }
  el.onclick = (e) => {
    const b = e.target.closest('.chip');
    if (!b) return;
    state.group = b.dataset.g;
    store.set('group', state.group);
    for (const c of el.children) c.setAttribute('aria-selected', String(c === b));
    renderList();
    $('list').scrollTop = 0;
  };
}

function groupBadge(it) {
  if (it._yahoo) return it.ex || 'Yahoo';
  const g = it.g?.[0];
  return ({ cmd: 'Emtia', 'bist-idx': 'BIST', 'us-idx': 'ABD', fx: it.t === 'crypto' ? 'Kripto' : 'Döviz', bist: 'BIST', sp500: 'ABD', dow: 'ABD', 'us-pop': 'ABD', etf: 'ETF' })[g] || '';
}

function rowEl(it) {
  const b = document.createElement('button');
  b.className = 'row';
  b.setAttribute('role', 'option');
  b.dataset.s = it.s;
  if (it._yahoo) b.dataset.yahoo = '1';
  b.setAttribute('aria-selected', String(it.s === state.item?.s));
  b.append(span('r-sym', F.displaySymbol(it.s)), span('r-name', it.n), span('r-badge', groupBadge(it)));
  b.title = `${it.s} — ${it.n}`;
  return b;
}

function sectionEl(text) {
  return span('list-sec', text);
}

function favItems() {
  return state.favs.map((f) => state.bySym.get(f.s) || { ...f, g: [], _yahoo: true });
}

function searchCatalog(q) {
  const out = [];
  for (const it of state.catalog.items) {
    let sc = 0;
    if (it._sym === q) sc = 100;
    else if (it._name === q) sc = 90;
    else if (it._sym.startsWith(q)) sc = 80;
    else if ((' ' + it._name + ' ').includes(' ' + q + ' ')) sc = 65; // tam kelime ("gold" → Gold, Goldman değil)
    else if (it._name.startsWith(q)) sc = 60;
    else if (it._name.includes(' ' + q)) sc = 50;
    else if (it._sym.includes(q)) sc = 40;
    else if (it._name.includes(q)) sc = 30;
    if (sc) out.push([sc, it]);
  }
  // Eşit eşleşmede katalog sırası: önce emtia/endeks/hisseler, ETF'lerde büyük fon önce
  out.sort((a, b) => b[0] - a[0] || a[1]._i - b[1]._i);
  return out.slice(0, 120).map((x) => x[1]);
}

function renderList() {
  const el = $('list');
  el.textContent = '';
  const frag = document.createDocumentFragment();
  const q = F.normalizeText(state.query.trim());
  if (q) {
    const found = searchCatalog(q);
    if (found.length) frag.append(...found.map(rowEl));
    // Katalogda yeterince sonuç varsa Yahoo'nun bulanık eşleşmelerini gösterme
    const extra = found.length >= 5 ? [] : state.yahooResults.filter((r) => !state.bySym.has(r.s));
    if (extra.length) {
      frag.append(sectionEl('Yahoo Finance sonuçları'));
      frag.append(...extra.map((r) => rowEl({ ...r, _yahoo: true })));
    }
    if (!found.length && !extra.length) {
      const d = document.createElement('div');
      d.className = 'list-empty';
      d.textContent = api.isStatic
        ? `Sonuç yok. Web sürümünde yalnızca listedeki ${state.catalog.items.length.toLocaleString('tr-TR')} sembol var.`
        : state.query.trim().length >= 2 ? 'Aranıyor…' : 'Sonuç yok';
      frag.append(d);
    }
  } else if (state.group === 'fav') {
    const favs = favItems();
    if (favs.length) frag.append(...favs.map(rowEl));
    else {
      const d = document.createElement('div');
      d.className = 'list-empty';
      d.textContent = 'Henüz favori yok. Başlıktaki ☆ ile ekleyebilirsiniz.';
      frag.append(d);
    }
  } else if (state.group === 'all') {
    const seen = new Set();
    const favs = favItems();
    if (favs.length) {
      frag.append(sectionEl('★ Favoriler'));
      frag.append(...favs.map(rowEl));
    }
    for (const g of state.catalog.groups) {
      const items = state.catalog.items.filter((it) => it.g.includes(g.id) && !seen.has(it.s));
      if (!items.length) continue;
      items.forEach((it) => seen.add(it.s));
      frag.append(sectionEl(`${g.name} (${items.length})`));
      frag.append(...items.map(rowEl));
    }
  } else {
    const g = state.catalog.groups.find((x) => x.id === state.group);
    const items = state.catalog.items.filter((it) => it.g.includes(state.group));
    if (g) frag.append(sectionEl(`${g.name} (${items.length})`));
    frag.append(...items.map(rowEl));
  }
  el.append(frag);
}

function markActiveRow() {
  for (const r of $('list').querySelectorAll('.row')) r.setAttribute('aria-selected', String(r.dataset.s === state.item?.s));
}

let searchTimer = null;
let searchSeq = 0;
function onSearchInput() {
  state.query = $('search').value;
  state.yahooResults = [];
  renderList();
  clearTimeout(searchTimer);
  const q = state.query.trim();
  if (q.length < 2 || api.isStatic) return; // web sürümünde yalnızca hazır liste aranır
  const seq = ++searchSeq;
  searchTimer = setTimeout(async () => {
    try {
      const res = await api.search(q);
      if (seq !== searchSeq) return;
      state.yahooResults = res;
    } catch {
      if (seq !== searchSeq) return;
      state.yahooResults = [];
    }
    renderList();
  }, 350);
}

function selectSymbol(sym, given) {
  closeDrawer();
  if (D && D.sym === sym && state.item?.s === sym) return;
  loadSymbol(sym, given);
}

function bindList() {
  $('search').addEventListener('input', onSearchInput);
  $('search').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const first = $('list').querySelector('.row');
      if (first) first.click();
    }
  });
  $('list').addEventListener('click', (e) => {
    const r = e.target.closest('.row');
    if (!r) return;
    const s = r.dataset.s;
    let given;
    if (r.dataset.yahoo) {
      const y = state.yahooResults.find((x) => x.s === s) || state.favs.find((x) => x.s === s);
      if (y) given = { s, n: y.n, t: QT_TYPE[y.qt] || y.t, g: [] };
    }
    selectSymbol(s, given);
  });
}

function isFav(sym) {
  return state.favs.some((f) => f.s === sym);
}

function renderFav() {
  const b = $('favBtn');
  const on = !!state.item && isFav(state.item.s);
  b.hidden = state.item?.s === BASKET_SYM; // sanal portföy favorilere eklenmez
  b.textContent = on ? '★' : '☆';
  b.setAttribute('aria-pressed', String(on));
  b.setAttribute('aria-label', on ? 'Favorilerden çıkar' : 'Favorilere ekle');
}

function toggleFav() {
  const it = D?.item || state.item;
  if (!it) return;
  if (isFav(it.s)) state.favs = state.favs.filter((f) => f.s !== it.s);
  else state.favs = [...state.favs, { s: it.s, n: it.n, t: it.t }];
  store.set('favs', state.favs);
  renderFav();
  if (state.group === 'all' || state.group === 'fav') renderList();
}

// ---------------------------------------------------------------------------
// Karşılaştırma
// ---------------------------------------------------------------------------

async function ensureCompareData(sym, given) {
  const ex = CMP.get(sym);
  if (ex && (ex.daily || ex.loading)) return ex.loading;
  const item = state.bySym.get(sym) || given || ex?.item || { s: sym, n: sym, g: [] };
  const loading = loadData(sym, item)
    .then((d) => { CMP.set(sym, d); })
    .catch((error) => { CMP.set(sym, { error, item }); });
  CMP.set(sym, { loading, item });
  renderCompareBar();
  await loading;
  renderCompareBar();
}

function loadCompares() {
  if (!state.compare.length) return;
  Promise.all(state.compare.map((s) => ensureCompareData(s))).then(() => { if (D) render(true); });
}

async function addCompare(sym, given) {
  if (!sym || sym === D?.sym || state.compare.includes(sym) || state.compare.length >= MAX_COMPARE) return;
  state.compare.push(sym);
  writeHash();
  renderCompareBar();
  syncControls();
  await ensureCompareData(sym, given);
  if (state.compare.includes(sym)) render(true);
}

function removeCompare(sym) {
  state.compare = sym ? state.compare.filter((x) => x !== sym) : [];
  writeHash();
  renderCompareBar();
  render(true);
}

function renderCompareBar() {
  const bar = $('cmpBar');
  bar.textContent = '';
  bar.hidden = !state.compare.length;
  $('cmpBtn').disabled = state.compare.length >= MAX_COMPARE;
  $('cmpBtn').title = $('cmpBtn').disabled ? `En fazla ${MAX_COMPARE} enstrüman karşılaştırılabilir` : 'Başka bir hisse, endeks, ETF ya da emtia ile aynı grafikte karşılaştır';
  if (!state.compare.length) return;
  const chip = (sym, color, name, status, removable) => {
    const c = span('cmp-chip' + (removable ? '' : ' is-main'), '');
    const dot = span('lg-dot', '');
    dot.style.background = color;
    c.append(dot, Object.assign(document.createElement('b'), { textContent: F.displaySymbol(sym) }), span('muted', status || name || ''));
    if (removable) {
      const x = document.createElement('button');
      x.textContent = '✕';
      x.setAttribute('aria-label', `${F.displaySymbol(sym)} karşılaştırmadan çıkar`);
      x.onclick = () => removeCompare(sym);
      c.append(x);
    }
    return c;
  };
  if (state.item) {
    const name = state.item.s === BASKET_SYM ? 'bugünkü ağırlıklarla' : D?.item?.n || state.item.n;
    bar.append(chip(state.item.s, CMP_COLORS[0], name, '', false));
  }
  state.compare.forEach((sym, i) => {
    const d = CMP.get(sym);
    const status = !d || d.loading ? 'yükleniyor…' : d.error ? 'veri alınamadı' : '';
    bar.append(chip(sym, CMP_COLORS[i + 1], d?.item?.n || state.bySym.get(sym)?.n, status, true));
  });
  if (state.compare.length > 1) {
    const clr = Object.assign(document.createElement('button'), { className: 'btn ghost', textContent: 'Karşılaştırmayı kapat' });
    clr.onclick = () => removeCompare(null);
    bar.append(clr);
  }
}

// Önerilen karşılaştırmalar (katalogda olanlar)
const CMP_SUGGEST = ['XU100.IS', 'XU030.IS', '^GSPC', '^NDX', 'GRAMALTIN', 'TRY=X', 'BTC-USD', 'VOO', 'QQQ', 'GLD', 'TLT'];

function renderCompareList() {
  const el = $('cmpList');
  el.textContent = '';
  const q = F.normalizeText($('cmpSearch').value.trim());
  const skip = new Set([D?.sym, ...state.compare]);
  const frag = document.createDocumentFragment();
  if (q) {
    const found = searchCatalog(q).filter((it) => !skip.has(it.s)).slice(0, 60);
    if (found.length) frag.append(...found.map(rowEl));
    else frag.append(Object.assign(document.createElement('div'), { className: 'list-empty', textContent: 'Sonuç yok' }));
  } else {
    const favs = favItems().filter((it) => !skip.has(it.s));
    if (favs.length) { frag.append(sectionEl('★ Favoriler')); frag.append(...favs.map(rowEl)); }
    const sug = CMP_SUGGEST.map((s) => state.bySym.get(s)).filter((it) => it && !skip.has(it.s));
    if (sug.length) { frag.append(sectionEl('Öneriler')); frag.append(...sug.map(rowEl)); }
  }
  el.append(frag);
}

function bindCompare() {
  const dlg = $('cmpDlg');
  $('cmpBtn').addEventListener('click', () => {
    if (state.compare.length >= MAX_COMPARE) return;
    $('cmpSearch').value = '';
    renderCompareList();
    dlg.showModal();
    // Telefonda klavye ekranı kaplamasın diye yalnızca masaüstünde odaklan
    if (window.matchMedia('(min-width: 901px)').matches) $('cmpSearch').focus();
  });
  $('cmpSearch').addEventListener('input', renderCompareList);
  $('cmpSearch').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { const first = $('cmpList').querySelector('.row'); if (first) first.click(); }
  });
  $('cmpList').addEventListener('click', (e) => {
    const r = e.target.closest('.row');
    if (!r) return;
    dlg.close();
    addCompare(r.dataset.s);
  });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
}

// ---------------------------------------------------------------------------
// URL (#s=THYAO.IS&r=1Y)
// ---------------------------------------------------------------------------

function readHash() {
  const p = new URLSearchParams(location.hash.replace(/^#/, ''));
  const c = (p.get('c') || '').split(',').filter(Boolean).slice(0, MAX_COMPARE);
  const parts = parseBasket(p.get('p'));
  const basket = parts ? { parts, name: (p.get('pn') || 'Portföyüm').slice(0, 40) } : null;
  return { s: p.get('s'), r: p.get('r'), c, basket };
}

function writeHash() {
  const sym = state.item?.s;
  if (!sym) return;
  const p = new URLSearchParams();
  if (sym === BASKET_SYM && state.basket) {
    p.set('p', serializeBasket(state.basket.parts));
    if (state.basket.name !== 'Portföyüm') p.set('pn', state.basket.name);
  } else p.set('s', sym);
  if (state.range !== 'CUSTOM') p.set('r', state.range);
  if (state.compare.length) p.set('c', state.compare.join(','));
  if (EMBED) p.set('embed', '1');
  else if (SKIN) p.set('skin', 'genius');
  const h = '#' + p.toString();
  if (location.hash !== h) history.replaceState(null, '', h);
}

// ---------------------------------------------------------------------------
// Otomatik yenileme (sayfa açıkken)
// ---------------------------------------------------------------------------

async function refresh() {
  if (!D || document.hidden || state.picking) return;
  const d = D;
  const intraRange = RANGES[state.range]?.intraday;
  try {
    if (!d.basket && Date.now() - d.loadedAt > 5 * 60e3) {
      const daily = await api.daily(d.item.base || d.sym);
      if (d !== D) return;
      d.daily = daily;
      d.loadedAt = Date.now();
      d.memo.clear();
    }
    if (intraRange) {
      d.intra = {};
      d.fxIntra = {};
      for (const k of [...d.memo.keys()]) if (k.startsWith('i|')) d.memo.delete(k);
      await ensureIntraday(intraRange);
      if (d !== D) return;
    }
    // Karşılaştırılanlar da (gün içi verileri render sırasında yeniden çekilir)
    for (const sym of state.compare) {
      const cd = CMP.get(sym);
      if (!cd?.daily) continue;
      if (Date.now() - cd.loadedAt > 5 * 60e3) {
        try { cd.daily = await api.daily(cd.item.base || cd.sym); cd.loadedAt = Date.now(); cd.memo.clear(); } catch { /* sonraki tur */ }
      }
      if (intraRange) {
        cd.intra = {};
        cd.fxIntra = {};
        for (const k of [...cd.memo.keys()]) if (k.startsWith('i|')) cd.memo.delete(k);
      }
    }
    if (d !== D) return;
    render(true);
  } catch { /* sessizce bir sonraki turu bekle */ }
}

// ---------------------------------------------------------------------------
// Telefondan aç (QR kod)
// ---------------------------------------------------------------------------

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function qrSvg(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const quiet = 4;
  const size = n + quiet * 2;
  let d = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + quiet} ${r + quiet}h1v1h-1z`;
  }
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Telefonda açmak için QR kod');
  const bg = document.createElementNS(NS, 'rect');
  bg.setAttribute('width', size);
  bg.setAttribute('height', size);
  bg.setAttribute('fill', '#ffffff');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', d);
  path.setAttribute('fill', '#000000');
  svg.append(bg, path);
  return svg;
}

async function openPhoneDialog() {
  const dlg = $('phoneDlg');
  const box = $('qrBox');
  const urlEl = $('phoneUrl');
  box.textContent = '';
  urlEl.textContent = 'Adres alınıyor…';
  if (!dlg.open) dlg.showModal();
  let info = { lan: false, urls: [] };
  try { info = await api.info(); } catch { /* sunucuya ulaşılamadı */ }
  const ok = !!(info.lan && info.urls.length);
  $('phoneSteps').hidden = !ok;
  $('phoneNote').hidden = !ok;
  $('phoneOff').hidden = ok || info.lan;
  if (!ok) {
    urlEl.textContent = info.lan ? 'Bilgisayarın ağ adresi bulunamadı. Wi-Fi\'a bağlı mı?' : '';
    return;
  }
  const clean = (u) => u.replace(/\/$/, '');
  box.append(qrSvg(info.urls[0] + location.hash));
  urlEl.textContent = clean(info.urls[0]);
  if (info.urls.length > 1) {
    const sm = document.createElement('small');
    sm.textContent = 'Olmazsa: ' + info.urls.slice(1).map(clean).join('  ·  ');
    urlEl.append(sm);
  }
}

function bindPhone() {
  // Telefondan ya da web (GitHub Pages) sürümünden açılmışsa gösterme
  if (api.isStatic || !LOCAL_HOSTS.has(location.hostname)) return;
  $('phoneBtn').hidden = false;
  $('phoneBtn').addEventListener('click', openPhoneDialog);
  $('phoneDlg').addEventListener('click', (e) => { if (e.target === $('phoneDlg')) $('phoneDlg').close(); });
}

// ---------------------------------------------------------------------------

async function init() {
  applyStoredTheme();
  buildRangeButtons();
  bindControls();
  bindList();
  bindPhone();
  chart = new PriceChart($('chart'), { onClick: onChartClick, onCrosshair: renderLegend });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => chart.applyTheme());
  try {
    state.catalog = await api.catalog();
  } catch (e) {
    console.warn('Katalog yüklenemedi', e);
  }
  if (api.isStatic && api.builtAt) {
    const t = new Date(api.builtAt);
    const pad = (n) => String(n).padStart(2, '0');
    $('dataAge').textContent = ` · Son güncelleme: ${t.getDate()} ${F.MONTHS[t.getMonth()]} ${pad(t.getHours())}:${pad(t.getMinutes())}`;
  }
  indexCatalog();
  renderChips();
  renderList();
  const h = readHash();
  const r = h.r && RANGES[h.r] ? h.r : store.get('range', '1Y');
  state.range = RANGES[r] ? r : '1Y';
  state.lastRange = state.range;
  state.compare = h.c;
  syncControls();
  if (h.basket) {
    state.basket = h.basket;
    loadSymbol(BASKET_SYM, basketItem());
  } else loadSymbol(h.s || store.get('last', DEFAULT_SYMBOL));
  loadCompares();
  setInterval(refresh, 60e3);
}

init();

// Hata ayıklama / testler için
window.grafik = { state, get chart() { return chart; }, get data() { return D; } };
