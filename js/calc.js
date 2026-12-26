// Saf hesaplama fonksiyonları — hem sunucu (Node) hem tarayıcı tarafından kullanılır.
// DOM'a veya ağa dokunmaz; bu yüzden test/calc.test.mjs ile birim testi yapılır.

// ---------------------------------------------------------------------------
// Tarih / saat dilimi yardımcıları
// ---------------------------------------------------------------------------

const fmtCache = new Map();

function partsFormatter(tz) {
  let f = fmtCache.get(tz);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat('en-US', {
        timeZone: tz, hourCycle: 'h23',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
      });
    } catch {
      f = partsFormatter('UTC');
    }
    fmtCache.set(tz, f);
  }
  return f;
}

/** Unix saniyesini verilen saat diliminde yerel takvim/saat parçalarına ayırır. */
export function localParts(ts, tz) {
  const p = {};
  for (const { type, value } of partsFormatter(tz || 'UTC').formatToParts(new Date(ts * 1000))) p[type] = value;
  return { y: +p.year, m: +p.month, d: +p.day, H: +p.hour % 24, M: +p.minute, S: +p.second };
}

const pad2 = (n) => (n < 10 ? '0' : '') + n;

/** Borsanın yerel takvimine göre 'YYYY-MM-DD' gün anahtarı. */
export function dateKey(ts, tz) {
  const p = localParts(ts, tz);
  return `${p.y}-${pad2(p.m)}-${pad2(p.d)}`;
}

/** Saat diliminin UTC'ye göre farkı (saniye, yaz saati dahil). */
export function tzOffsetSec(ts, tz) {
  const p = localParts(ts, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.H, p.M, p.S) / 1000 - Math.floor(ts);
}

/** 'YYYY-MM-DD' -> o günün UTC gece yarısı (saniye). */
export function keyToSec(k) {
  return Date.UTC(+k.slice(0, 4), +k.slice(5, 7) - 1, +k.slice(8, 10)) / 1000;
}

/** UTC saniye -> 'YYYY-MM-DD'. */
export function secToKey(s) {
  return new Date(s * 1000).toISOString().slice(0, 10);
}

/** Sıralı dizide değeri <= x olan son indeks; yoksa -1. */
export function lastIndexAtOrBefore(arr, x) {
  let lo = 0, hi = arr.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] <= x) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

/** Sıralı dizide değeri >= x olan ilk indeks; yoksa arr.length. */
export function firstIndexAtOrAfter(arr, x) {
  let lo = 0, hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] < x) lo = mid + 1; else hi = mid;
  }
  return lo;
}

const round7 = (v) => (v == null ? v : Number(v.toPrecision(7)));

// ---------------------------------------------------------------------------
// Yahoo verisini temizleme + temettü düzeltmesi (toplam getiri)
// ---------------------------------------------------------------------------

// Bir günde 20 kattan fazla değişim gerçek bir fiyat hareketi değil, veri hatasıdır
// (ör. 2005 YTL geçişinde 6 sıfır atılmasının bazı hisselerde düzeltilmemiş olması).
const GLITCH_RATIO = 20;
// Borsa İstanbul'da günlük fiyat sınırı 13 Mart 2020'den beri ±%10 (öncesinde ±%20). Sınırın
// izin vermediği tek günlük hareket gerçek bir işlem olamaz; Yahoo'nun fiyata yansıtmadığı bedelsiz /
// bedelli sermaye artırımı, bölünme, birleştirme ya da veri hatasıdır.
// ±%10 döneminde eşik iki günlük sınır kadar (Yahoo bazen bir günü atlıyor: 0,9² ≈ 0,81, 1,1² = 1,21);
// öncesinde ve uzun aralarda (tatil, deprem sonrası kapanış) daha geniş eşik.
const BIST_LIMIT10_FROM = '2020-03-16';
const BIST_TIGHT = [0.79, 1.23];
const BIST_WIDE = [0.6, 1.7];
// Her piyasada: %70+ sıçrayıp ertesi gün geri dönen tek günlük fiyat veri hatasıdır.
const SPIKE_UP = 1.7;
// Yahoo'nun bölünme kaydı fiyattaki sıçramayla eşleşirse (tarihi ±30 gün, oranı ±%40) kaydın tam
// oranı kullanılır; böylece o günün gerçek fiyat hareketi de korunur.
const SPLIT_MATCH_DAYS = 30;
const isBist = (symbol) => /\.IS$/i.test(symbol || '');
const outside = (r, up) => r > up || r < 1 / up;
const daysApart = (a, b) => Math.abs(keyToSec(a) - keyToSec(b)) / 86400;
// Kapanışın %50'sinden büyük tek seferlik temettü kaydı bozuk kabul edilir.
const MAX_DIV_YIELD = 0.5;
// Resmi olay (İş Yatırım) Yahoo'daki sıçramayla eşleşirken: olay tarihinden 15 işlem günü önce ile
// 5 gün sonrası arasında (Yahoo bazı bölünmeleri birkaç gün kaydırıyor), oran ±%25 toleransla.
const CA_BEFORE = 15;
const CA_AFTER = 5;
const CA_TOL = Math.log(1.25);
// Bu kadar küçük oranlı olaylar (ör. %10 bedelsiz) normal bir günden ayırt edilemez; doğrudan olay
// tarihinde uygulanır.
const CA_SMALL = Math.log(1.2);
// Yahoo bazı az işlem gören BIST hisselerinde fiyatı aylarca güncellemiyor (aynı kapanış tekrar
// ediyor). Bu kadar gün aynı kalan dönem, İş Yatırım ham fiyatı varsa onunla doldurulur.
const FROZEN_MIN = 10;

// Yahoo'nun hiç vermediği BIST iş günleri bu kadar gün geriye kadar aranır
const MISSING_DAYS = 21;
const daysBetweenKeys = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);

/** a ile b arasındaki (ikisi de hariç) hafta içi günler. */
export function weekdaysBetween(a, b) {
  const out = [];
  for (let t = Date.parse(`${a}T00:00:00Z`) + 864e5, end = Date.parse(`${b}T00:00:00Z`); t < end; t += 864e5) {
    const wd = new Date(t).getUTCDay();
    if (wd !== 0 && wd !== 6) out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

/**
 * Yahoo /v8/finance/chart günlük yanıtını işler.
 * Dönen `c` bölünmelere göre düzeltilmiş kapanış, `a` ise temettüler yeniden
 * yatırılmış kabul edilerek geriye doğru düzeltilmiş kapanıştır (toplam getiri).
 *
 * `ca` (isteğe bağlı, BIST): İş Yatırım'dan resmi sermaye olayları ve nakit temettüler,
 * [{ k: 'YYYY-MM-DD', t: SHT_KODU ('04' = nakit temettü), f: resmi fiyat ayar oranı }].
 * Verilirse temettüler Yahoo yerine bundan alınır ve bedelsiz/bedelli/birleştirme
 * düzeltmeleri tahmin yerine resmi oranla yapılır.
 * `dayRet` (isteğe bağlı): { 'YYYY-MM-DD': o günün gerçek fiyat değişimi (oran) }. Tahminle
 * düzeltilen günlerde o günün değişimi 0 sayılmak yerine bununla korunur (İş Yatırım ham fiyatından).
 * `px` (isteğe bağlı): { 'YYYY-MM-DD': ham kapanış } — Yahoo'nun donuk fiyat dönemlerini doldurur.
 * `now` (isteğe bağlı): serinin sonundaki eksik günlerden yalnız bugünden öncekiler (kapanışı kesinleşmiş) doldurulur.
 */
export function processDaily(res, ca = null, dayRet = null, px = null, now = Date.now()) {
  const meta = res?.meta || {};
  const tz = meta.exchangeTimezoneName || 'UTC';
  const ts = res?.timestamp || [];
  const close = res?.indicators?.quote?.[0]?.close || [];

  const K = [], T = [], C = [];
  const fixes = [];
  const bistSym = isBist(meta.symbol);
  // Yahoo'nun boş bıraktığı BIST günleri (çubuk var, kapanış yok): İş Yatırım ham kapanışıyla doldurulur.
  // Ham fiyat, boşluğu çevreleyen gerçek günlerden birinde Yahoo'nun ölçeğine getirilir (donuk dönemlerle aynı).
  const needPx = [];
  let gap = [];
  // Yahoo bazen BIST hissesinin bir iş gününü hiç vermiyor (endekste var, hissede çubuk yok). Son günlerde
  // iki gerçek gün arasında kalan hafta içi günler de boşluk sayılır; tatilse İş Yatırım'da da yoktur, boş kalır.
  // Yalnız son haftalara bakılır: eski tatiller için her hissede İş Yatırım'a boşuna sorulmasın.
  const lastKey = ts.length ? dateKey(ts[ts.length - 1], tz) : '';
  const missingFrom = lastKey ? new Date(Date.parse(`${lastKey}T00:00:00Z`) - MISSING_DAYS * 864e5).toISOString().slice(0, 10) : '';
  for (let i = 0; i < ts.length; i++) {
    const c = close[i];
    const k = dateKey(ts[i], tz);
    if (c == null || !Number.isFinite(c) || c <= 0) {
      if (bistSym && (!K.length || k > K[K.length - 1]) && !gap.some((g) => g.k === k)) gap.push({ k, t: ts[i] });
      continue;
    }
    const n = K.length;
    if (n && K[n - 1] === k) { T[n - 1] = ts[i]; C[n - 1] = c; continue; } // aynı gün tekrar: sonuncusu güncel
    if (n && k < K[n - 1]) continue;
    gap = gap.filter((g) => g.k < k);
    if (bistSym && n && k > missingFrom) {
      for (const d of weekdaysBetween(K[n - 1], k)) {
        if (d > missingFrom && !gap.some((g) => g.k === d)) gap.push({ k: d, t: ts[i] - daysBetweenKeys(d, k) * 86400, missing: true });
      }
      gap.sort((a, b) => (a.k < b.k ? -1 : 1));
    }
    if (gap.length && n) {
      // Ölçek: boşluktan sonraki günden; o gün İş Yatırım'da yoksa (ör. bugün, kapanış henüz yok) önceki günden
      const scale = px && px[k] > 0 ? c / px[k] : px && px[K[n - 1]] > 0 ? C[n - 1] / px[K[n - 1]] : null;
      if (scale) {
        for (const g of gap) {
          if (!(px[g.k] > 0)) continue; // İş Yatırım'da da yoksa (tatil) boş kalır
          K.push(g.k); T.push(g.t); C.push(px[g.k] * scale);
          fixes.push({ type: g.missing ? 'missing' : 'gap', k: g.k });
        }
      } else if (!px || !(k in px)) {
        needPx.push([K[n - 1], k]); // önceki gerçek günden çapa gününe kadar istenir
      }
    }
    gap = [];
    K.push(k); T.push(ts[i]); C.push(c);
  }

  // Serinin sonunda Yahoo'nun hiç vermediği ya da boş bıraktığı iş günleri (ör. cuma eksikse hafta sonu boyunca):
  // anlık fiyatın günü (regularMarketTime) bunları kapsıyorsa önceki gerçek günün ölçeğiyle İş Yatırım'dan
  // doldurulur. Bugün (kapanış henüz kesin değil) beklenir; işlem görmeyen hissede anlık fiyat günü de eski kalır.
  if (bistSym && K.length && meta.regularMarketTime) {
    const marketDay = dateKey(meta.regularMarketTime, tz);
    const today = dateKey(Math.floor(now / 1000), tz);
    const lastReal = K[K.length - 1];
    const tail = [...weekdaysBetween(lastReal, marketDay), ...(marketDay > lastReal ? [marketDay] : [])]
      .filter((d) => d < today && d > missingFrom);
    if (tail.length) {
      const scale = px && px[lastReal] > 0 ? C[C.length - 1] / px[lastReal] : null;
      const lastT = T[T.length - 1];
      if (scale) {
        for (const d of tail) {
          if (!(px[d] > 0)) continue; // İş Yatırım'da da yoksa (tatil) boş kalır
          K.push(d); T.push(lastT + daysBetweenKeys(lastReal, d) * 86400); C.push(px[d] * scale);
          fixes.push({ type: 'missing', k: d });
        }
      } else if (!px || !(tail[tail.length - 1] in px)) {
        needPx.push([lastReal, tail[tail.length - 1]]);
      }
    }
  }
  const n = K.length;

  // --- Yahoo'nun donuk fiyat dönemleri (BIST): İş Yatırım ham kapanışlarıyla doldur ---
  // Dönemden sonraki ilk gerçek gün çapa: ham fiyat, Yahoo'nun o günkü ölçeğine getirilir.

  if (bistSym) {
    let s0 = 0;
    for (let i = 1; i < n; i++) {
      if (C[i] === C[i - 1]) continue;
      if (i - s0 >= FROZEN_MIN) {
        const a = i;
        if (px && px[K[a]] > 0) {
          const scale = C[a] / px[K[a]];
          let last = null, changed = false;
          for (let j = s0; j < a; j++) {
            if (px[K[j]] > 0) last = px[K[j]];
            if (last != null) { const v = last * scale; if (Math.abs(v / C[j] - 1) > 1e-6) changed = true; C[j] = v; }
          }
          if (changed) fixes.push({ type: 'frozen', k: K[s0], to: K[a - 1] });
        } else if (!px || !(K[a] in px)) {
          needPx.push([K[s0], K[a]]);
        }
      }
      s0 = i;
    }
  }

  // --- Fiyat düzeltmeleri: düzeltilmemiş bölünme/bedelsiz ve veri hataları ---
  // jumpAt: j → f; j'den önceki kapanışlar f ile çarpılır (j günündeki sıçrama giderilir).
  // divBasis: temettü verimini hesaplarken kullanılacak düzeltmeler. Yahoo bildiği bölünmelerde
  // temettü tutarlarını da bölünmeye göre düzeltiyor; diğer durumlarda tutarlar ham fiyatla uyumlu.
  const splitEvents = Object.values(res?.events?.splits || {})
    .filter((s) => s && s.numerator > 0 && s.denominator > 0)
    .map((s) => ({ k: dateKey(s.date, tz), R: s.numerator / s.denominator, used: false }));
  const bist = isBist(meta.symbol);
  const jumpAt = new Map();
  const divBasis = new Map();
  // j günündeki, o ana kadar atanmış düzeltmeler uygulandıktan sonra kalan hareket
  const residual = (j) => C[j] / C[j - 1] / (jumpAt.get(j) || 1);
  const addJump = (j, f) => jumpAt.set(j, (jumpAt.get(j) || 1) * f);
  // Borsa İstanbul günlük sınırının izin vermediği hareket mi? (BIST dışında her sıçrama sayılır)
  const impossible = (j, r) => {
    if (!bist) return true;
    const tight = K[j] >= BIST_LIMIT10_FROM && daysApart(K[j], K[j - 1]) <= 5;
    return tight ? r < 0.885 || r > 1.13 : r < 0.79 || r > 1.26;
  };
  // Gerçek günlük değişimi (İş Yatırım ham fiyatı) bilinmesi işe yarayacak günler (derleme bunları çeker)
  const need = new Set();
  const hint = (j) => { const m = dayRet?.[K[j]]; if (m > 0.7 && m < 1.4) return m; if (bist && !(K[j] in (dayRet || {}))) need.add(K[j]); return null; };

  // --- Resmi sermaye olayları (İş Yatırım): aynı güne düşenler birleştirilir ---
  const official = Array.isArray(ca) && ca.length
    ? ca.filter((e) => e && typeof e.k === 'string' && Number.isFinite(e.f) && e.f > 0)
    : null;
  if (official) {
    const byDay = new Map();
    for (const e of official) if (e.t !== '04') byDay.set(e.k, { k: e.k, t: e.t, f: (byDay.get(e.k)?.f || 1) * e.f });
    for (const e of [...byDay.values()].sort((a, b) => a.k.localeCompare(b.k))) {
      const lf = Math.log(e.f);
      if (Math.abs(lf) < 0.005) continue; // fiyatı etkilemeyen olay (ör. rüçhan hakkı kısıtlanarak)
      const iE = firstIndexAtOrAfter(K, e.k);
      if (iE <= 0 || iE >= n) continue; // veri başlamadan önce ya da henüz gerçekleşmemiş
      const ys = splitEvents.find((y) => !y.used && daysApart(y.k, e.k) <= SPLIT_MATCH_DAYS);
      // 1) Yahoo fiyatında bu olaydan kalan, sınırın izin vermediği bir sıçrama var mı? Yahoo olayı hiç
      // uygulamamış (beklenen f) ya da kendi kaydındaki yanlış oranla kısmen uygulamış (f·R) olabilir.
      const cands = [e.f];
      if (ys && Math.abs(Math.log(e.f * ys.R)) > 0.01) cands.push(e.f * ys.R);
      let best = null;
      for (const x of cands) {
        const lx = Math.log(x);
        const near = Math.abs(lx) < CA_SMALL; // küçük olay: yalnız olay günü ±1
        for (let j = Math.max(1, iE - (near ? 1 : CA_BEFORE)); j <= Math.min(n - 1, iE + (near ? 1 : CA_AFTER)); j++) {
          const r = residual(j);
          const err = Math.abs(Math.log(r) - lx);
          if (err < Math.min(CA_TOL, Math.abs(lx) / 2) && impossible(j, r) && (!best || err < best.err)) best = { j, x, err };
        }
      }
      if (best) {
        addJump(best.j, best.x);
        if (ys) ys.used = true;
        fixes.push({ type: 'ca', k: e.k, t: e.t, factor: round7(e.f) });
        continue;
      }
      // 2) Sıçrama yok ama Yahoo'nun kaydı var: Yahoo 1/R uyguladı; resmi oranla farkını düzelt
      if (ys) {
        ys.used = true;
        const corr = e.f * ys.R;
        const iy = firstIndexAtOrAfter(K, ys.k);
        if (Math.abs(Math.log(corr)) > 0.01 && iy > 0 && iy < n) {
          addJump(iy, corr);
          fixes.push({ type: 'ca', k: e.k, t: e.t, factor: round7(e.f) });
        }
        continue;
      }
      // 3) Ne sıçrama ne kayıt. Büyük olayda Yahoo fiyatı sessizce düzeltmiş demektir. Küçük/orta olayda
      // olay günü olağan bir günden ayırt edilemez: o günün gerçek değişimi (İş Yatırım ham fiyatı)
      // biliniyorsa Yahoo'nun o günkü hareketi düzeltilmemiş (f·m) mi düzeltilmiş (m) mi ona göre karar ver.
      if (Math.abs(lf) < Math.log(1.3)) {
        const m = dayRet?.[K[iE]];
        if (m > 0.7 && m < 1.4) {
          const r = residual(iE);
          if (Math.abs(Math.log(r / (e.f * m))) < Math.abs(Math.log(r / m))) {
            addJump(iE, e.f);
            fixes.push({ type: 'ca', k: e.k, t: e.t, factor: round7(e.f) });
          }
        } else if (!(K[iE] in (dayRet || {}))) need.add(K[iE]);
      }
    }
    // Resmi kayıtlarda karşılığı olmayan Yahoo bölünmesi (ör. HLGYO 2025-06-18: o gün yalnızca temettü
    // var, Yahoo ayrıca %4,35 bedelsiz uygulamış) gerçek değildir; Yahoo'nun uyguladığı oranı geri al.
    // Geri almak sınırın izin vermediği bir sıçrama yaratacaksa gerçek bir olaydır, dokunma.
    const capDays = [...byDay.values()].filter((e) => Math.abs(Math.log(e.f)) >= 0.005).map((e) => e.k);
    const covered = official.length ? official.reduce((m, e) => (e.k < m ? e.k : m), official[0].k) : null;
    for (const y of splitEvents) {
      if (y.used || !(y.R > 0) || Math.abs(Math.log(y.R)) < 0.005 || !covered || y.k < covered) continue;
      if (capDays.some((k) => daysApart(k, y.k) <= SPLIT_MATCH_DAYS)) continue;
      const iy = firstIndexAtOrAfter(K, y.k);
      if (iy <= 0 || iy >= n || impossible(iy, residual(iy) / y.R)) continue;
      y.used = true;
      addJump(iy, y.R);
      fixes.push({ type: 'phantom', k: y.k, ratio: round7(y.R) });
    }
  }

  for (let j = 1; j < n; j++) {
    const r = residual(j);
    if (r > GLITCH_RATIO || r < 1 / GLITCH_RATIO) {
      const lg = Math.log10(r);
      // 10'un kuvvetine yakınsa (birim/sıfır hatası) tam kuvveti kullan; değilse o günün gerçek
      // değişimi biliniyorsa onu koru
      const p10 = Math.abs(lg - Math.round(lg)) < 0.15;
      const m = p10 ? null : hint(j);
      const f = p10 ? Math.pow(10, Math.round(lg)) : m ? r / m : r;
      addJump(j, f);
      fixes.push({ type: 'rescale', k: K[j], factor: round7(f), ...(m ? { exact: true } : {}) });
      continue;
    }
    // Bölünme kaydıyla eşleştirme yalnızca büyük sıçramalarda (normal bir gün yanlışlıkla eşleşmesin)
    const ev = outside(r, 1.33) && splitEvents.find((e) => !e.used && daysApart(e.k, K[j]) <= SPLIT_MATCH_DAYS &&
      outside(e.R, 1.33) && r * e.R > 0.7 && r * e.R < 1.4);
    if (ev) {
      ev.used = true;
      addJump(j, 1 / ev.R);
      divBasis.set(j, 1 / ev.R);
      fixes.push({ type: 'split', k: K[j], ratio: round7(ev.R) });
      continue;
    }
    const [lo, hi] = K[j] >= BIST_LIMIT10_FROM && daysApart(K[j], K[j - 1]) <= 5 ? BIST_TIGHT : BIST_WIDE;
    if (bist && (r < lo || r > hi)) {
      const m = hint(j); // o günün gerçek değişimi biliniyorsa korunur
      addJump(j, m ? r / m : r);
      fixes.push({ type: 'corp', k: K[j], factor: round7(m ? r / m : r), ...(m ? { exact: true } : {}) });
      continue;
    }
    const r2 = j + 1 < n ? residual(j + 1) : 1;
    if (!jumpAt.has(j) && !jumpAt.has(j + 1) && outside(r, SPIKE_UP) && outside(r2, SPIKE_UP) && r * r2 > 0.9 && r * r2 < 1.1) {
      C[j] = Math.sqrt(C[j - 1] * C[j + 1]); // hatalı günü komşularının ortalamasıyla değiştir
      fixes.push({ type: 'spike', k: K[j] });
    }
  }
  const scaleBefore = (arr, map) => {
    let mult = 1;
    for (let j = n - 1; j >= 0; j--) {
      if (map.has(j + 1)) mult *= map.get(j + 1);
      if (mult !== 1) arr[j] *= mult;
    }
    return arr;
  };
  const Cdiv = scaleBefore(C.slice(), divBasis); // kopya: C aşağıda yerinde düzeltiliyor
  if (jumpAt.size) scaleBefore(C, jumpAt);

  // --- Temettü faktörleri (temettü tutarıyla aynı birimdeki kapanışlarla) ---
  const divs = [];
  const factorEvents = []; // [index, faktör] — index ve sonrası etkilenmez, öncesi çarpılır
  const officialDivs = official ? official.filter((e) => e.t === '04' && e.f < 1 && e.f > 1 - MAX_DIV_YIELD) : [];
  // Resmi temettüler (İş Yatırım ayar oranı, işlem gören fiyata göre hesaplanmış) Yahoo'nunkinin yerine
  for (const e of officialDivs) {
    const i = firstIndexAtOrAfter(K, e.k);
    if (i <= 0 || i >= n) continue;
    divs.push([K[i], e.d != null ? round7(e.d) : null]);
    factorEvents.push([i, e.f]);
  }
  factorEvents.sort((a, b) => a[0] - b[0]);
  const divsRaw = official ? [] : Object.values(res?.events?.dividends || {})
    .filter((d) => d && Number.isFinite(d.amount) && d.amount > 0)
    .sort((a, b) => a.date - b.date);
  for (const d of divsRaw) {
    const k = dateKey(d.date, tz);
    const i = firstIndexAtOrAfter(K, k);
    if (i <= 0 || i >= n) continue;
    const prev = Cdiv[i - 1];
    const r = d.amount / prev;
    if (!(r > 0 && r < MAX_DIV_YIELD)) {
      fixes.push({ type: 'div-skip', k, amount: d.amount });
      continue;
    }
    divs.push([K[i], round7(d.amount)]);
    factorEvents.push([i, 1 - r]);
  }
  const A = new Array(n);
  let cum = 1;
  for (let j = n - 1, e = factorEvents.length - 1; j >= 0; j--) {
    while (e >= 0 && factorEvents[e][0] > j) { cum *= factorEvents[e][1]; e--; }
    A[j] = C[j] * cum;
  }

  const splits = Object.values(res?.events?.splits || {})
    .sort((a, b) => a.date - b.date)
    .map((s) => [dateKey(s.date, tz), s.splitRatio || `${s.numerator}:${s.denominator}`]);

  return {
    symbol: meta.symbol,
    name: meta.longName || meta.shortName || meta.symbol,
    currency: meta.currency || 'USD',
    type: meta.instrumentType,
    exchange: meta.fullExchangeName || meta.exchangeName,
    tz,
    k: K,
    t: T,
    c: C.map(round7),
    a: A.map(round7),
    divs,
    fe: factorEvents.map(([i, f]) => [K[i], round7(f)]), // [ex-date, faktör]: o günden önceki kapanışlar f ile çarpılır
    splits,
    fixes,
    src: official ? 'isyatirim' : null, // temettü / sermaye olaylarının kaynağı
    need: [...need].sort(), // gerçek günlük değişimi bilinirse daha doğru düzeltilecek günler
    needPx: needPx.sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)), // İş Yatırım ham fiyatıyla doldurulacak donuk dönemler [başlangıç, çapa günü]
    price: meta.regularMarketPrice,
    priceTime: meta.regularMarketTime,
  };
}

/**
 * Gün içi (1G / 1H) yanıtını işler. Toplam getiri için her barın gününe ait
 * günlük düzeltme oranı (a/c) kullanılır, böylece günlük grafikle tutarlı kalır.
 * `base` = gün içi verinin başladığı günden önceki son günlük kapanış.
 */
export function processIntraday(res, daily) {
  const meta = res?.meta || {};
  const tz = meta.exchangeTimezoneName || daily?.tz || 'UTC';
  const ts = res?.timestamp || [];
  const close = res?.indicators?.quote?.[0]?.close || [];
  const T = [], C = [], A = [];
  const dk = daily?.k || [];
  let lastKey = null, lastIdx = -1;
  for (let i = 0; i < ts.length; i++) {
    const c = close[i];
    if (c == null || !Number.isFinite(c) || c <= 0) continue;
    if (T.length && ts[i] <= T[T.length - 1]) continue;
    const k = dateKey(ts[i], tz);
    if (k !== lastKey) { lastKey = k; lastIdx = lastIndexAtOrBefore(dk, k); }
    const di = lastIdx >= 0 ? lastIdx : 0;
    const f = dk.length ? daily.a[di] / daily.c[di] : 1;
    T.push(ts[i]); C.push(round7(c)); A.push(round7(c * f));
  }
  let base = null;
  if (T.length && dk.length) {
    const firstKey = dateKey(T[0], tz);
    let bi = lastIndexAtOrBefore(dk, firstKey);
    if (bi >= 0 && dk[bi] === firstKey) bi--; // gün içi verinin ilk gününden ÖNCEKİ kapanış
    if (bi >= 0) base = { k: dk[bi], c: daily.c[bi], a: daily.a[bi] };
  }
  if (!base && meta.chartPreviousClose && T.length) {
    base = { k: null, c: meta.chartPreviousClose, a: meta.chartPreviousClose };
  }
  return { symbol: meta.symbol, tz, t: T, c: C, a: A, base };
}

// ---------------------------------------------------------------------------
// İstemci tarafı seri işlemleri
// Seri: { x:[], time:[], k:[], v:[] }
//   x    : hizalama anahtarı (günlük: gün başı UTC sn, gün içi: gerçek unix sn)
//   time : grafiğe verilecek zaman (borsa yerel saati UTC gibi gösterilsin diye kaydırılmış)
//   k    : borsa yerel gün anahtarı
// ---------------------------------------------------------------------------

export function makeDailySeries(daily, useAdj, scale = 1) {
  const src = useAdj ? daily.a : daily.c;
  const x = daily.k.map(keyToSec);
  return { x, time: x, k: daily.k.slice(), v: src.map((v) => v * scale), intraday: false };
}

export function makeIntradaySeries(intra, useAdj, scale = 1) {
  const src = useAdj ? intra.a : intra.c;
  const x = intra.t.slice();
  const time = [], k = [];
  let cachedOff = null, cachedHour = null;
  for (const t of x) {
    const hour = Math.floor(t / 3600);
    if (hour !== cachedHour) { cachedHour = hour; cachedOff = tzOffsetSec(t, intra.tz); }
    time.push(t + cachedOff);
    k.push(secToKey(t + cachedOff));
  }
  return { x, time, k, v: src.map((v) => v * scale), intraday: true };
}

/** FX serisinden x anında geçerli kur (x'ten önceki son değer). */
export function makeRateLookup(fxSeries, fallbackDaily) {
  return (x, k) => {
    if (fxSeries) {
      const i = lastIndexAtOrBefore(fxSeries.x, x);
      if (i >= 0) return fxSeries.v[i];
    }
    if (fallbackDaily && k) {
      const i = lastIndexAtOrBefore(fallbackDaily.x, keyToSec(k));
      if (i >= 0) return fallbackDaily.v[i];
      // gün içi seri günlük FX geçmişinden önce başlıyorsa ilk kuru kullan
      if (fxSeries && fallbackDaily.v.length) return fallbackDaily.v[0];
    }
    return null;
  };
}

/**
 * Para birimi dönüşümü. steps: [{ op: 'mul' | 'div', rate: (x, k) => number|null }]
 * Kuru bulunamayan noktalar atılır; `dropped` sayısı döner.
 */
export function convertSeries(s, steps) {
  if (!steps.length) return { ...s, dropped: 0 };
  const out = { x: [], time: [], k: [], v: [], intraday: s.intraday };
  let dropped = 0;
  for (let i = 0; i < s.x.length; i++) {
    let v = s.v[i];
    let ok = true;
    for (const st of steps) {
      const r = st.rate(s.x[i], s.k[i]);
      if (!r || !Number.isFinite(r)) { ok = false; break; }
      v = st.op === 'mul' ? v * r : v / r;
    }
    if (!ok) { dropped++; continue; }
    out.x.push(s.x[i]); out.time.push(s.time[i]); out.k.push(s.k[i]); out.v.push(v);
  }
  out.dropped = dropped;
  return out;
}

/** Tek bir değeri (ör. önceki kapanış) aynı adımlarla dönüştürür. */
export function convertValue(v, x, k, steps) {
  for (const st of steps) {
    const r = st.rate(x, k);
    if (!r || !Number.isFinite(r)) return null;
    v = st.op === 'mul' ? v * r : v / r;
  }
  return v;
}

/** Hedef para birimine dönüşüm için hangi kur serilerinin gerektiğini söyler. */
export function conversionPlan(nativeCur, displayCur) {
  // Kur sembolleri Yahoo kuralı: "XXX=X" = 1 USD kaç XXX
  if (nativeCur === displayCur) return [];
  const steps = [];
  if (nativeCur !== 'USD') steps.push({ op: 'div', fx: `${nativeCur}=X` });
  if (displayCur !== 'USD') steps.push({ op: 'mul', fx: `${displayCur}=X` });
  return steps;
}

/** Yahoo alt birimlerini (GBp, ILA, ZAc) ana birime çevirir. */
export function normalizeCurrency(cur) {
  if (cur === 'GBp' || cur === 'GBX') return { cur: 'GBP', scale: 0.01 };
  if (cur === 'ILA') return { cur: 'ILS', scale: 0.01 };
  if (cur === 'ZAc') return { cur: 'ZAR', scale: 0.01 };
  return { cur: cur || 'USD', scale: 1 };
}

// ---------------------------------------------------------------------------
// Portföy sepeti
// ---------------------------------------------------------------------------

/**
 * Sabit ağırlıklı, her gün yeniden dengelenen sepet (ör. "THYAO %30, VOO %50, nakit %20" ağırlıklarını
 * geçmiş her gün korumuş bir portföy). parts: [{ k: gün anahtarları, v: aynı para biriminde değerler, w: ağırlık }];
 * v verilmezse sabit değerli parça (nakit, getirisi 0).
 *
 * Takvim tüm parçaların günlerinin birleşimidir; bir parçanın o gün kaydı yoksa son değeri geçerlidir (o gün
 * getirisi 0). Henüz başlamamış parçanın ağırlığı o gün başlamış olanlara oranla dağıtılır. Sonuç 100'den başlar.
 * Her gün: seviye × Σ wᵢ·(bugünᵢ / dünᵢ) / Σ wᵢ.
 */
export function buildBasket(parts) {
  const ps = parts.filter((p) => p.w > 0 && (!p.v || (p.k && p.k.length)));
  const keySet = new Set();
  for (const p of ps) if (p.v) for (const k of p.k) keySet.add(k);
  const keys = [...keySet].sort();
  const out = { k: [], v: [] };
  if (!keys.length) return out;
  const idx = ps.map(() => -1);
  const prev = ps.map(() => null);
  let level = 100;
  for (const day of keys) {
    let num = 0;
    let wsum = 0;
    ps.forEach((p, i) => {
      if (!p.v) {
        num += p.w;
        wsum += p.w;
        return;
      }
      while (idx[i] + 1 < p.k.length && p.k[idx[i] + 1] <= day) idx[i]++;
      if (idx[i] < 0) return;
      const cur = p.v[idx[i]];
      if (prev[i] != null && prev[i] > 0) {
        num += (p.w * cur) / prev[i];
        wsum += p.w;
      }
      prev[i] = cur;
    });
    if (out.k.length && wsum > 0) level *= num / wsum;
    out.k.push(day);
    out.v.push(level);
  }
  return out;
}

/** Linkteki sepet: "THYAO.IS:30,VOO:50,CASH:20" → [{ s, w }] (ağırlıkların toplamı 1). Geçersizse null. */
export function parseBasket(str) {
  if (!str) return null;
  const parts = [];
  for (const raw of String(str).split(',')) {
    const i = raw.lastIndexOf(':');
    if (i <= 0) continue;
    const s = raw.slice(0, i).trim();
    const w = Number(raw.slice(i + 1));
    if (s && Number.isFinite(w) && w > 0 && !parts.some((p) => p.s === s)) parts.push({ s, w });
  }
  const total = parts.reduce((a, p) => a + p.w, 0);
  if (!parts.length || !(total > 0)) return null;
  return parts.map((p) => ({ s: p.s, w: p.w / total }));
}

/** Sepeti linke yazar (yüzde, en çok 2 ondalık). */
export function serializeBasket(parts) {
  return parts.map((p) => `${p.s}:${Math.round(p.w * 10000) / 100}`).join(',');
}

// ---------------------------------------------------------------------------
// Dönem / aralık hesapları
// ---------------------------------------------------------------------------

export const RANGES = {
  '1D': { label: '1G', intraday: '1d' },
  '1W': { label: '1H', intraday: '5d' },
  '1M': { label: '1A', months: 1 },
  '3M': { label: '3A', months: 3 },
  '6M': { label: '6A', months: 6 },
  '1Y': { label: '1Y', months: 12 },
  '3Y': { label: '3Y', months: 36 },
  '5Y': { label: '5Y', months: 60 },
  '10Y': { label: '10Y', months: 120 },
  MAX: { label: 'Tümü' },
};

/** Son günden geriye `months` ay giden başlangıç gün anahtarı. */
export function rangeStartKey(range, lastKey) {
  const r = RANGES[range];
  if (!r || !r.months) return null;
  const d = new Date(keyToSec(lastKey) * 1000);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - r.months);
  const dim = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, dim));
  return d.toISOString().slice(0, 10);
}

/**
 * Başlangıç tarihi için baz bar: o tarihteki veya ondan önceki son kapanış.
 * Tarih verinin başlangıcından önceyse ilk bar.
 */
export function baseIndexForKey(keys, startKey) {
  if (!keys.length) return -1;
  const i = lastIndexAtOrBefore(keys, startKey);
  return i >= 0 ? i : 0;
}

/** Bitiş tarihi için: o tarihteki veya önceki son kapanış (yoksa -1). */
export function endIndexForKey(keys, endKey) {
  return lastIndexAtOrBefore(keys, endKey);
}

/** Bir serinin [i0, i1] dilimi. */
export function sliceSeries(s, i0, i1 = s.x.length - 1) {
  return {
    x: s.x.slice(i0, i1 + 1), time: s.time.slice(i0, i1 + 1), k: s.k.slice(i0, i1 + 1),
    v: s.v.slice(i0, i1 + 1), intraday: s.intraday,
  };
}

/** İki tarih arasındaki değişim. Tarihler 'YYYY-MM-DD'. */
export function changeBetweenDates(s, fromKey, toKey) {
  const i0 = baseIndexForKey(s.k, fromKey);
  const i1 = endIndexForKey(s.k, toKey);
  if (i0 < 0 || i1 < 0 || i1 <= i0) return null;
  return changeBetweenIndices(s, i0, i1);
}

export function changeBetweenIndices(s, i0, i1) {
  const v0 = s.v[i0], v1 = s.v[i1];
  return { i0, i1, k0: s.k[i0], k1: s.k[i1], x0: s.x[i0], x1: s.x[i1], v0, v1, pct: v1 / v0 - 1 };
}

/** İki gün anahtarı arasındaki gün sayısı. */
export function daysBetween(k0, k1) {
  return Math.round((keyToSec(k1) - keyToSec(k0)) / 86400);
}

/** Yıllıklandırılmış getiri (1 yıldan kısa dönemler için null). */
export function annualized(pct, days) {
  if (!(days >= 365) || !(pct > -1)) return null;
  return Math.pow(1 + pct, 365.25 / days) - 1;
}

// ---------------------------------------------------------------------------
// Statik site (GitHub Pages) veri dosyaları — scripts/build-static.mjs ile eşleşir
// ---------------------------------------------------------------------------

/** Sembol -> güvenli dosya adı ("^GSPC" -> "_5eGSPC", "GC=F" -> "GC_3dF"). */
export function staticFileName(sym) {
  return String(sym).replace(/[^A-Za-z0-9.-]/g, (c) => '_' + c.charCodeAt(0).toString(16));
}

function expandKeys(p) {
  const k = new Array(p?.dk?.length || 0);
  if (!k.length) return k;
  let day = keyToSec(p.k0) / 86400;
  for (let i = 0; i < k.length; i++) {
    day += p.dk[i];
    k[i] = secToKey(day * 86400);
  }
  return k;
}

/** Kapanışlara temettü faktörlerini uygular (processDaily ile aynı sonuç). */
export function applyFactors(k, c, fe = []) {
  const a = new Array(c.length);
  let cum = 1;
  for (let j = c.length - 1, e = fe.length - 1; j >= 0; j--) {
    while (e >= 0 && fe[e][0] > k[j]) { cum *= fe[e][1]; e--; }
    a[j] = c[j] * cum;
  }
  return a;
}

/**
 * Statik sitenin günlük verisi iki dosyadır: uzun geçmiş (ayda bir değişir) ve son günler
 * + bilgiler (her güncellemede değişir). İkisini birleştirip sunucunun döndürdüğü biçime çevirir.
 */
export function unpackDaily(hist, rec) {
  const hk = expandKeys(hist);
  const rk = expandKeys(rec);
  let n = hk.length;
  if (rk.length) while (n > 0 && hk[n - 1] >= rk[0]) n--;
  const k = hk.slice(0, n).concat(rk);
  const c = (hist?.c || []).slice(0, n).concat(rec.c || []);
  const { dk, k0, c: _c, fe, cut, v, ...meta } = rec;
  return { ...meta, k, c, a: applyFactors(k, c, fe), t: [] };
}

export function unpackIntraday(p) {
  return p ? { ...p, a: p.a || p.c.slice() } : p;
}
