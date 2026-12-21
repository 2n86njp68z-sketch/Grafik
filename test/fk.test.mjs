import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bistTtm, bistPeriods, bistAvailKey, parseMaliTablo, pdSamples, parseKapIndex, parseNdxWikitext,
  secQuarters, secTtm, parseSecFacts, splitFactorAfter, fkFileBist, fkFileUs, indexPe, cleanShares, indexExplain,
} from '../lib/fk.js';
import { peAt, peStats, peComments } from '../public/js/fk.js';

test('BIST: birikimli çeyreklerden son 12 ay', () => {
  const cum = { '2023/12': 100, '2024/3': 30, '2024/6': 50, '2023/3': 20, '2023/6': 40, '2024/12': 120 };
  const t = bistTtm(cum);
  // 2024/3: 30 + 100 − 20 = 110; 2024/6: 50 + 100 − 40 = 110; yıllıklar kendisi
  assert.deepEqual(t.map((x) => [x[0], x[2]]), [
    ['2023-12-31', 100], ['2024-03-31', 110], ['2024-06-30', 110], ['2024-12-31', 120],
  ]);
  assert.equal(t[1][1], bistAvailKey(2024, 3));
  assert.equal(bistAvailKey(2023, 12), '2024-03-10');
});

test('BIST: açıklanmış dönemler', () => {
  const p = bistPeriods('2026-12-11', 2025);
  assert.deepEqual(p, ['2025/3', '2025/6', '2025/9', '2025/12', '2026/3', '2026/6', '2026/9']);
});

test('BIST: mali tablodan net kâr kalemi (sanayi, banka, sigorta)', () => {
  const ind = { value: [{ itemCode: '3Z', itemDescTr: 'Ana Ortaklık Payları', value1: '10', value2: null }] };
  assert.deepEqual(parseMaliTablo(ind, ['2024/3', '2024/6']), { '2024/3': 10 });
  const bank = { value: [
    { itemCode: '3Z', itemDescTr: 'XXIII. NET DÖNEM KARI', value1: '9', value2: '7' },
    { itemCode: '3ZA', itemDescTr: '23.1 Grubun Karı/Zararı', value1: '8', value2: '0' },
  ] };
  assert.deepEqual(parseMaliTablo(bank, ['a', 'b']), { a: 8, b: 7 }); // eski tabloda grup payı boş → 3Z
  const ins = { value: [
    { itemCode: '3Z', itemDescTr: 'N- Dönem Net Karı veya Zararı', value1: '5' },
    { itemCode: '3ZA', itemDescTr: '1- Dönem Karı Ve Zararı', value1: '6' },
  ] };
  assert.deepEqual(parseMaliTablo(ins, ['a']), { a: 5 });
});

test('BIST: piyasa değeri örnekleri çeyrek sonları ve pay sayısı değişimleri', () => {
  const rows = [];
  for (const [k, q] of [['2024-01-30', 100], ['2024-01-31', 100], ['2024-02-29', 100], ['2024-03-28', 100],
    ['2024-04-02', 100], ['2024-04-03', 150], ['2024-04-04', 150], ['2024-04-05', 99], ['2024-04-08', 150]]) {
    rows.push({ k, pd: q * 10, q });
  }
  const s = pdSamples(rows);
  // ilk gün, mart sonu, 3 Nisan (kalıcı değişim; 5 Nisan tek günlük sapma sayılmaz), son gün
  assert.deepEqual(s.map((x) => x[0]), ['2024-01-30', '2024-03-28', '2024-04-03', '2024-04-08']);
});

test('KAP ve Wikipedia bileşen listeleri', () => {
  const html = 'x{\\"code\\":\\"XU100\\",\\"content\\":[{\\"stockCode\\":\\"AKBNK\\",\\"title\\":\\"A\\"},{\\"stockCode\\":\\"THYAO\\"}]},{\\"code\\":\\"XU050\\",\\"content\\":[{\\"stockCode\\":\\"ZZZ\\"}]}';
  assert.deepEqual(parseKapIndex(html), ['AKBNK', 'THYAO']);
  const wiki = '{| class="wikitable sortable" id="constituents"\n! Company !! Ticker\n|-\n| [[Apple Inc.]] || AAPL\n|-\n| [[Alphabet Inc.|Alphabet]] (Class A) || GOOGL\n|-\n|[[Berkshire]]\n|BRK.B\n|}';
  assert.deepEqual(parseNdxWikitext(wiki), ['AAPL', 'GOOGL', 'BRK-B']);
});

test('SEC: çeyrekler (yıllık − 9 ay) ve son 12 ay', () => {
  const f = (start, end, val, filed) => ({ start, end, val, filed });
  const facts = [
    f('2023-01-01', '2023-03-31', 10, '2023-05-01'),
    f('2023-04-01', '2023-06-30', 20, '2023-08-01'),
    f('2023-01-01', '2023-06-30', 30, '2023-08-01'),
    f('2023-07-01', '2023-09-30', 30, '2023-11-01'),
    f('2023-01-01', '2023-09-30', 60, '2023-11-01'),
    f('2023-01-01', '2023-12-31', 100, '2024-02-20'),
    f('2024-01-01', '2024-03-31', 15, '2024-05-01'),
  ];
  const q = secQuarters(facts);
  assert.deepEqual(q.map((x) => [x.end, x.val]), [
    ['2023-03-31', 10], ['2023-06-30', 20], ['2023-09-30', 30], ['2023-12-31', 40], ['2024-03-31', 15],
  ]);
  assert.deepEqual(secTtm(q), [['2023-12-31', '2024-02-20', 100], ['2024-03-31', '2024-05-01', 105]]);
});

test('SEC: 52/53 haftalık mali yıl (12+12+12+16 hafta, 16+12+12+12 hafta)', () => {
  const f = (start, end, val, filed) => ({ start, end, val, filed });
  // Costco tipi: çeyrekler 12 hafta, 4. çeyrek 16 hafta ve yalnız yıllık kayıttan çıkar
  const cost = [
    f('2023-09-04', '2023-11-26', 10, '2023-12-20'),
    f('2023-11-27', '2024-02-18', 11, '2024-03-10'), f('2023-09-04', '2024-02-18', 21, '2024-03-10'),
    f('2024-02-19', '2024-05-12', 12, '2024-06-01'), f('2023-09-04', '2024-05-12', 33, '2024-06-01'),
    f('2023-09-04', '2024-09-01', 50, '2024-10-09'),
  ];
  const q = secQuarters(cost);
  assert.deepEqual(q.map((x) => [x.end, x.val]), [['2023-11-26', 10], ['2024-02-18', 11], ['2024-05-12', 12], ['2024-09-01', 17]]);
  assert.deepEqual(secTtm(q), [['2024-09-01', '2024-10-09', 50]]);
  // Kroger tipi: 1. çeyrek 16 hafta; diğerleri yalnız birikimli (28 hafta, 40 hafta, yıl)
  const kr = [
    f('2023-01-29', '2023-05-20', 16, '2023-06-15'),
    f('2023-01-29', '2023-08-12', 28, '2023-09-10'),
    f('2023-01-29', '2023-11-04', 40, '2023-12-01'),
    f('2023-01-29', '2024-02-03', 52, '2024-04-01'),
  ];
  assert.deepEqual(secQuarters(kr).map((x) => [x.end, x.val]), [['2023-05-20', 16], ['2023-08-12', 12], ['2023-11-04', 12], ['2024-02-03', 12]]);
  assert.deepEqual(secTtm(secQuarters(kr)).map((x) => x[2]), [52]);
});

test('SEC: companyfacts ayrıştırma (ilk açıklanan değer, pay sayısı)', () => {
  const u = (start, end, val, filed, form = '10-Q') => ({ start, end, val, filed, form });
  const json = { facts: { 'us-gaap': {
    NetIncomeLoss: { units: { USD: [
      u('2023-01-01', '2023-03-31', 10, '2023-05-01'), u('2023-01-01', '2023-03-31', 11, '2024-05-01'), // sonradan düzeltme yok sayılır
      u('2023-04-01', '2023-06-30', 20, '2023-08-01'), u('2023-07-01', '2023-09-30', 30, '2023-11-01'),
      u('2023-01-01', '2023-09-30', 60, '2023-11-01'), u('2023-01-01', '2023-12-31', 100, '2024-02-20', '10-K'),
      u('2023-01-01', '2023-12-31', 999, '2024-03-01', '8-K'),
    ] } },
    WeightedAverageNumberOfDilutedSharesOutstanding: { units: { shares: [
      u('2023-01-01', '2023-03-31', 50, '2023-05-01'), u('2023-04-01', '2023-06-30', 50, '2023-08-01'),
      u('2023-07-01', '2023-09-30', 50, '2023-11-01'), u('2023-01-01', '2023-12-31', 52, '2024-02-20', '10-K'),
    ] } },
  } } };
  const p = parseSecFacts(json);
  assert.deepEqual(p.q, [['2023-12-31', '2024-02-20', 100]]);
  assert.deepEqual(p.sh, [['2023-05-01', 50], ['2023-08-01', 50], ['2023-11-01', 50], ['2024-02-20', 52]]);
});

test('bölünme oranı ve F/K hesabı', () => {
  const splits = [['2020-08-31', '4:1'], ['2014-06-09', '7:1']];
  assert.equal(splitFactorAfter(splits, '2019-01-01'), 4);
  assert.equal(splitFactorAfter(splits, '2010-01-01'), 28);
  // ABD: 2019'da açıklanan 100 pay, 2020'deki 4'e 1 bölünmeyle bugünkü tabanda 400
  const fk = fkFileUs({ q: [['2019-12-31', '2020-02-01', 800]], sh: [['2020-02-01', 100]] }, splits);
  assert.deepEqual(fk.s, [['2020-02-01', 400]]);
  assert.equal(peAt(fk, '2021-01-04', 30), 15); // 30 × 400 / 800
  assert.equal(peAt(fk, '2019-06-01', 30), null); // henüz açıklanmış kâr yok
  // BIST: S = PD / kapanış
  const b = fkFileBist({ q: { '2024/12': 50 }, pd: [['2025-01-02', 1000, 1]] }, ['2025-01-02', '2025-06-02'], [10, 12]);
  assert.deepEqual(b.s, [['2025-01-02', 100]]);
  assert.equal(peAt(b, '2025-06-02', 12), 24); // 12 × 100 / 50
  // zarar ya da aşırı yüksek F/K boş
  assert.equal(peAt({ s: [['2020-01-01', 1]], q: [['2020-01-01', -5, '2019-12-31']] }, '2021-01-01', 10), null);
  assert.equal(peAt({ s: [['2020-01-01', 1000]], q: [['2020-01-01', 1, '2019-12-31']] }, '2021-01-01', 10), null);
});

test('endeks F/K: toplam piyasa değeri / toplam kâr', () => {
  const parts = [
    { keys: ['2025-01-02'], closes: [10], fk: { s: [['2024-01-01', 100]], q: [['2024-06-01', 100, '2024-03-31']] } },
    { keys: ['2025-01-02'], closes: [5], fk: { s: [['2024-01-01', 100]], q: [['2024-06-01', -20, '2024-03-31']] } },
  ];
  // (1000 + 500) / (100 − 20)
  assert.deepEqual(indexPe(parts, ['2025-01-02']), [Number((1500 / 80).toPrecision(5))]);
});

test('F/K özeti', () => {
  const st = peStats(['a', 'b', 'c', 'd'], [10, null, 4, 7]);
  assert.equal(st.med, 7);
  assert.equal(st.min.k, 'c');
  assert.equal(st.max.v, 10);
  assert.equal(st.last.v, 7);
  assert.equal(st.rank, 1 / 3);
});

test('F/K değerlemesi: ortancaya göre ucuz / ederinde / pahalı', async () => {
  const { peValuation } = await import('../public/js/fk.js');
  assert.equal(peValuation(10, 10.3).level, 'fair');
  assert.equal(peValuation(9, 10).level, 'cheap1');
  const c = peValuation(8, 10);
  assert.equal(c.level, 'cheap2');
  assert.equal(c.mult, 1.25); // ortancaya dönerse fiyat 1,25 kat
  assert.equal(peValuation(11, 10).level, 'rich1');
  assert.equal(peValuation(20, 10).level, 'rich2');
  assert.equal(peValuation(-1, 10), null);
});

test('SEC hisse adedi: ölçek hatası, tek sapma ve kabuk şirket dönemi temizlenir', () => {
  // binlik birimle girilmiş kayıt (484 = 484 milyon) ve milyon kat fazla kayıt düzeltilir
  assert.deepEqual(cleanShares([['a', 484], ['b', 490e12], ['c', 495e6], ['d', 500e6]]).map((x) => Math.round(x[1] / 1e6)), [484, 490, 495, 500]);
  // iki komşusu tutarken tek başına sapan kayıt atılır
  assert.deepEqual(cleanShares([['a', 950e6], ['b', 40e6], ['c', 930e6], ['d', 920e6]]).map((x) => x[0]), ['a', 'c', 'd']);
  // 20 kattan büyük sıçramanın öncesi (birleşme öncesi kabuk şirket) atılır, sıfırlar da
  assert.deepEqual(cleanShares([['a', 4803], ['b', 0], ['c', 508e6], ['d', 526e6]]).map((x) => x[0]), ['c', 'd']);
  // gerçek pay artışı (sermaye artırımı) korunur
  assert.equal(cleanShares([['a', 136e6], ['b', 1.55e9], ['c', 1.6e9]]).length, 3);
});

test('endeks dökümü ve otomatik yorumlar', () => {
  const keys = ['2025-01-02', '2025-07-01', '2026-01-02'];
  const mk = (sym, c0, c1, e0, e1, o1) => ({
    sym, keys, closes: [c0, c0, c1],
    fk: { s: [['2024-01-01', 10]], q: [['2024-12-01', e0, '2024-09-30'], ['2025-12-01', e1, '2025-09-30']], ...(o1 ? { o: [['2025-12-01', o1, '2025-09-30']] } : {}) },
  });
  // A: kâr 10 → 30 (faaliyet kârı 20: net kâr faaliyet kârını aşıyor), B: kâr 10 → 10
  const parts = [mk('A', 10, 12, 10, 30, 20), mk('B', 10, 10, 10, 10, 12)];
  const x = indexExplain(parts, keys, [10, 10, 5.5]);
  assert.equal(x.k0, '2025-01-02');
  assert.equal(x.mc0, 200); assert.equal(x.mc1, 220);
  assert.equal(x.e0, 20); assert.equal(x.e1, 40);
  assert.deepEqual(x.top, [['A', 20]]);
  assert.deepEqual(x.op1, { ne: 40, op: 32, n: 2, ex: [['A', 10]] });
  const f = { num: (v, d) => v.toFixed(d), money: (v) => `${v} $`, name: (s) => s, period: (e) => e };
  // n >= 5 şartı: 2 şirketle faaliyet kârı yorumu çıkmaz; ayrıştırma ve sürükleyenler çıkar
  const t = peComments({ idx: true, x }, keys, [], f).map((c) => c.text);
  assert.equal(t.length, 2);
  assert.match(t[0], /piyasa değeri %\+10, toplam 12 aylık kârı %\+100/);
  assert.match(t[0], /düşüşün asıl sebebi kârlardaki artış/);
  assert.match(t[1], /%100 kadarı 1 şirketten: A \(\+20 \$\)/);
  const t2 = peComments({ idx: true, x: { ...x, op1: { ...x.op1, n: 5 } } }, keys, [], f);
  assert.equal(t2[2].kind, 'warn');
  assert.match(t2[2].text, /faaliyet kârının 1\.25 katı/);

  // Hisse: kâr bir çeyrekte %50 sıçradı, net kâr faaliyet kârını aşıyor
  const fk = { s: [['2024-01-01', 10]], q: [['2024-12-01', 10, '2024-09-30'], ['2025-09-01', 20, '2025-06-30'], ['2025-12-01', 30, '2025-09-30']], o: [['2025-12-01', 25, '2025-09-30']] };
  const h = peComments(fk, keys, [10, 10, 12], f);
  assert.match(h[0].text, /F\/K 10\.0 → 4\.0: fiyat %\+20, hisse başı 12 aylık kâr %\+200/);
  assert.match(h[0].text, /düşüşün asıl sebebi kârdaki artış/);
  assert.equal(h[1].kind, 'warn'); assert.match(h[1].text, /%\+50 arttı/);
  assert.match(h[2].text, /faaliyet kârının 1\.20 katı/);
  // zarar
  const z = peComments({ s: fk.s, q: [['2025-12-01', -5, '2025-09-30']] }, keys, [10, 10, 12], f);
  assert.match(z[0].text, /net zarar/);
});
