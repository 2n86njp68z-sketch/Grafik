import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fundSymbol, mergeFundSeries, parseTefasRows, planTefasDays } from '../lib/tefas.js';

test('TEFAS yanıtı: kod, ad, gün, fiyat; bozuk satırlar atlanır', () => {
  const rows = parseTefasRows({
    resultList: [
      { fonKodu: 'AFT', fonUnvan: 'AK PORTFÖY YENİ TEKNOLOJİLER', tarih: '2026-11-27T00:00:00', fiyat: 1.234567 },
      { fonKodu: 'XXX', tarih: '2026-11-27', fiyat: 0 },
      { tarih: '2026-11-27', fiyat: 1 },
    ],
  });
  assert.deepEqual(rows, [{ code: 'AFT', name: 'AK PORTFÖY YENİ TEKNOLOJİLER', date: '2026-11-27', price: 1.234567 }]);
  assert.deepEqual(parseTefasRows(null), []);
  assert.equal(fundSymbol('AFT'), 'AFT.TEFAS');
});

test('sorulacak günler: önce son iş günleri, sonra haftada bir, sonra kalan günler; bütçe kadar', () => {
  // 2026-11-30 pazartesi
  const plan = planTefasDays(new Set(), '2026-11-30', 1000);
  assert.deepEqual(plan.slice(0, 5), ['2026-11-30', '2026-11-27', '2026-11-26', '2026-11-25', '2026-11-24']);
  // Ardından çarşambalar, yeniden eskiye
  assert.equal(plan[5], '2026-11-18');
  assert.equal(new Date(`${plan[6]}T00:00:00Z`).getUTCDay(), 3);
  // Hafta sonu yok, tekrar yok, 5 yıldan eski yok
  assert.ok(plan.every((k) => ![0, 6].includes(new Date(`${k}T00:00:00Z`).getUTCDay())));
  assert.equal(new Set(plan).size, plan.length);
  assert.ok(plan.every((k) => k >= '2021-11-29'));
  // Alınmış günler atlanır (son 3 iş günü yine sorulur); bütçe uygulanır
  const done = new Set(['2026-11-30', '2026-11-27', '2026-11-26', '2026-11-25', '2026-11-24', '2026-11-18']);
  const p2 = planTefasDays(done, '2026-11-30', 4);
  assert.deepEqual(p2, ['2026-11-30', '2026-11-27', '2026-11-26', '2026-11-11']);
});

test('fon serisi: yeni günler eklenir, aynı gün güncellenir, sıralı', () => {
  const m = mergeFundSeries({ k: ['2026-11-25', '2026-11-26'], c: [1, 2] }, [
    { date: '2026-11-27', price: 3 },
    { date: '2026-11-26', price: 2.5 },
    { date: '2026-11-18', price: 0.5 },
  ]);
  assert.deepEqual(m, { k: ['2026-11-18', '2026-11-25', '2026-11-26', '2026-11-27'], c: [0.5, 1, 2.5, 3] });
});
