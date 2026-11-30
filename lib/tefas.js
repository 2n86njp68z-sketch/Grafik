// TEFAS: yatırım fonları (YAT) ve emeklilik (BES, EMK) fonlarının günlük fiyatları.
// tefas.gov.tr'nin kendi sayfasının kullandığı uç nokta; bir sorguda bir günün o türdeki bütün fonlarını verir.
// Fon fiyatı fonun getirisini (faiz, temettü) zaten içerir: grafik doğrudan toplam getiridir.
// TEFAS art arda çok istekte bir süre yanıt vermediği için istekler tek tek ve aralıklı yapılır.

const API = 'https://www.tefas.gov.tr/api/funds/fonGnlBlgSiraliGetir';
export const TEFAS_TYPES = ['YAT', 'EMK'];
/** Grafik'teki sembol: "AFT.TEFAS" (yatırım ve BES fonlarının kodları TEFAS'ta tektir). */
export const TEFAS_SUFFIX = '.TEFAS';
export const fundSymbol = (code) => `${code}${TEFAS_SUFFIX}`;
/** Doldurulan geçmiş: son 5 yıl. */
export const TEFAS_YEARS = 5;

const DAY = 86400000;
const toKey = (ms) => new Date(ms).toISOString().slice(0, 10);
const keyMs = (k) => Date.parse(`${k}T00:00:00Z`);
const isWeekday = (ms) => {
  const d = new Date(ms).getUTCDay();
  return d !== 0 && d !== 6;
};

/** TEFAS yanıtı → [{ code, name, date, price }]. */
export function parseTefasRows(json) {
  const list = json?.resultList;
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const r of list) {
    const price = Number(r?.fiyat);
    if (typeof r?.fonKodu !== 'string' || typeof r.tarih !== 'string' || !(price > 0)) continue;
    out.push({ code: r.fonKodu.trim(), name: typeof r.fonUnvan === 'string' ? r.fonUnvan.trim() : '', date: r.tarih.slice(0, 10), price });
  }
  return out;
}

/** Bir günde bir türdeki bütün fonların fiyatları. */
export async function fetchTefasDay(type, dateKey, { timeout = 45000, fetchFn = fetch } = {}) {
  const ymd = dateKey.replace(/-/g, '');
  const body = {
    fonTipi: type, fonKodu: null, aramaMetni: null, fonTurKod: null, fonGrubu: null, sfonTurKod: null,
    fonTurAciklama: null, kurucuKod: null, basTarih: ymd, bitTarih: ymd, basSira: 1, bitSira: 100000,
    dil: 'TR', sFonTurKod: '', fonKod: '', fonGrup: '', fonUnvanTip: '',
  };
  const res = await fetchFn(API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok) throw new Error(`TEFAS HTTP ${res.status}`);
  return parseTefasRows(await res.json());
}

/**
 * Bu turda sorulacak günler, öncelik sırasıyla:
 * 1. son 7 günün iş günleri (son 3'ü daha önce sorulmuş olsa da: fiyatlar gün içinde gelir),
 * 2. son 5 yılın her haftasından bir gün (çarşamba), yeniden eskiye: geçmiş önce kabaca dolsun,
 * 3. kalan iş günleri, yeniden eskiye.
 * done: daha önce sorulup kaydedilmiş günler. budget: en fazla istek.
 */
export function planTefasDays(done, todayKey, budget) {
  const today = keyMs(todayKey);
  const start = today - TEFAS_YEARS * 365.25 * DAY;
  const out = [];
  const seen = new Set();
  const add = (k) => {
    if (out.length < budget && !seen.has(k)) {
      seen.add(k);
      out.push(k);
    }
  };
  let recent = 0;
  for (let ms = today; ms > today - 7 * DAY; ms -= DAY) {
    if (!isWeekday(ms)) continue;
    const k = toKey(ms);
    if (recent++ < 3 || !done.has(k)) add(k);
  }
  for (let ms = today - 7 * DAY; ms >= start; ms -= DAY) {
    if (new Date(ms).getUTCDay() === 3 && !done.has(toKey(ms))) add(toKey(ms));
  }
  for (let ms = today - 7 * DAY; ms >= start; ms -= DAY) {
    if (isWeekday(ms) && !done.has(toKey(ms))) add(toKey(ms));
  }
  return out;
}

/** Fonun önceki serisine yeni günleri ekler: { k, c } (gün sırasıyla). */
export function mergeFundSeries(prev, rows) {
  const m = new Map();
  if (prev) prev.k.forEach((k, i) => m.set(k, prev.c[i]));
  for (const r of rows) m.set(r.date, r.price);
  const k = [...m.keys()].sort();
  return { k, c: k.map((x) => m.get(x)) };
}
