# Grafik

ABD ve Borsa İstanbul hisseleri, endeksler, altın, gümüş ve diğer emtialar için
**toplam getiri (temettü düzeltmeli)** grafik uygulaması. Fiyatlar tek tıkla **TL ↔ USD**
çevrilir, iki tarih arasındaki getiri büyük ve net bir şekilde gösterilir.

## 👉 Hemen aç: **https://2n86njp68z-sketch.github.io/Grafik/**

Kurulum yok; telefondan da bilgisayardan da linke dokunup açın. Telefonda tarayıcı menüsünden
**“Ana Ekrana Ekle”** derseniz uygulama gibi simgesiyle açılır. Veriler hafta içi gün boyunca
saatte bir, hafta sonu günde bir otomatik güncellenir (sayfanın altında son güncelleme saati yazar).

![Ekran görüntüsü](docs/ekran.png)

## Neler var?

- **~7.000 hazır enstrüman** (fonlarla ~9.400), sol menüde gruplar halinde:
  - **BIST**: 596 hisse + BIST 100, BIST 30, BIST Banka, BIST Sınai endeksleri
    (diğer BIST endekslerinin geçmiş verisi Yahoo Finance'te bulunmuyor)
  - **ABD**: S&P 500'ün tamamı (503 hisse), Dow Jones 30, popüler diğer hisseler (ASML, TSM, Shopify…) ve
    **ABD'de işlem gören diğer hisselerin tamamı** (~5.300; NASDAQ Trader sembol dizini,
    `node scripts/add-us-stocks.mjs <GENIUS src/data/us.ts>` ile eklenir; ETF'ler gibi her turda sırayla güncellenir),
    21 endeks (S&P 500, Nasdaq, Dow, Russell, SOX, VIX; S&P 500 ve Russell 2000'in **toplam getiri** versiyonları)
  - **ETF**: **ABD'de işlem gören ETF'lerin tamamı** (~5.800) ve seçilen Avrupa ETF'leri (ör. SXR8). Önce fon büyüklüğüne (AUM)
    göre en büyük 1500'ü (`npm run catalog -- --etf` ile yenilenir, web sitesinde her saat güncellenir), sonra kalanlar
    alfabetik (NASDAQ Trader sembol dizini, `node scripts/add-us-etfs.mjs <GENIUS src/data/etf.ts>` ile eklenir; web
    sitesinde her turda sırayla bir bölümü güncellenir, her biri birkaç saatte bir tazelenir)
  - **Emtia**: Altın, **Gram Altın**, Gümüş, Gram Gümüş, Platin, Paladyum, Bakır, Petrol (WTI/Brent), Doğal Gaz
  - **Döviz & Kripto**: USD/TRY, EUR/TRY, GBP/TRY, EUR/USD, Dolar Endeksi, Bitcoin, Ethereum
  - **Tarihsel F/K** (web sürümü, "F/K" düğmesi): BIST hisseleri (İş Yatırım mali tabloları ve piyasa değeri),
    ABD hisseleri (SEC EDGAR; `SEC_CONTACT` secret'ı gerekir, biçim: `Ad e-posta`) ve BIST 100, S&P 500, Nasdaq 100
    (bugünkü bileşenlerle). F/K = piyasa değeri ÷ son 12 ay net kâr; ortanca / en düşük / en yüksek çizgileri ve
    enflasyon muhasebesine (TMS 29) geçiş işareti. Geçmiş, İş Yatırım yavaş olduğu için ilk günlerde turlar boyunca dolar.
    Kendi geçmişine göre ucuz / ederinde / pahalı rozeti ve verinin kendisinden kurallarla çıkan otomatik yorumlar
    (F/K değişiminin fiyattan mı kârdan mı geldiği, endekste kâr artışını sürükleyen şirketler, kârda sıçrama,
    ABD şirketlerinde net kâr / faaliyet kârı oranıyla faaliyet dışı kalemler).
    Kaynakları denemek için Actions'ta "F/K kaynak kontrolü" iş akışı.
  - **TEFAS ve BES fonları**: ~2.400 yatırım ve emeklilik fonu, fiyatları doğrudan TEFAS'tan (fon fiyatı getiriyi
    zaten içerir). Son 5 yılın geçmişi saatlik güncellemelerde birkaç turda tamamlanır (önce haftada bir gün, sonra her gün).
  - Bilgisayarda çalışan sürümde listede olmayan her şey arama kutusundan bulunur (Yahoo Finance'teki tüm semboller)
- **Karşılaştırma**: **＋ Karşılaştır** ile açık grafiğe 3 enstrümana kadar ekleyin (ör. THYAO + ASELS + VOO).
  Hepsi aynı başlangıç gününden, aynı para biriminde (TL/USD) ve temettü dahil yüzde değişim olarak
  aynı grafikte çizilir; tarih aralığı kutusunda getiriler büyükten küçüğe sıralanır. Karşılaştırma
  linke de yazılır, paylaşılabilir.
- **Portföy (sepet)**: linkle bir portföy verilirse (`#p=THYAO.IS:30,VOO:50,CASH:20&r=5Y`, ağırlıklar yüzde)
  tek bir **“Portföyüm”** çizgisi olarak çizilir: bugünkü ağırlıklar geçmişte her gün korunmuş (günlük yeniden
  dengelenmiş) gibi, hisse ve ETF'lerde temettüler dahil. `CASH` TL nakittir (getirisi 0). Sepet diğer
  enstrümanlarla **＋ Karşılaştır** ile karşılaştırılabilir (ör. `&c=^SP500TR,GRAMALTIN`); TL/USD ve tüm dönemler
  çalışır. Verisi bulunamayan sembol dışarıda kalır, ağırlığı diğerlerine dağıtılır. GENIUS portföy uygulaması
  "Portföyümü karşılaştır" ile bu linki açar.
- Her getiri **kat** olarak da yazılır: +%878 → (9,78 kat)
- **Dönemler**: 1G · 1H · 1A · 3A · 6A · 1Y · 3Y · 5Y · 10Y · Tümü
- **Fiyat** veya **yüzde %** gösterimi; uzun dönemler için **logaritmik** ölçek
- **TL / USD** dönüşümü: her gün, o günün USD/TRY kuruyla çevrilir
  (ör. bir BIST hissesinin dolar bazında gerçek getirisi)
- **Temettü dahil (toplam getiri)**: hisse ve ETF grafikleri varsayılan olarak temettüler
  yeniden yatırılmış gibi gösterilir; anahtarla sadece fiyata dönebilirsiniz
- **Tarih aralığı getirisi**: başlangıç ve bitiş tarihi girin (veya *Grafikten seç* ile
  grafikte iki noktaya tıklayın) — ne kadar artmış/düşmüş büyük yazıyla görünür.
  Yanında süre, yıllık ortalama getiri, diğer para birimindeki getiri ve temettüsüz getiri de yazar.
- **Telefondan aç**: bilgisayarda çalışırken QR kodu okutup aynı Wi-Fi'daki telefondan kullanın, ana ekrana ekleyin
- Favoriler (☆), açık/koyu tema, paylaşılabilir bağlantı (`#s=THYAO.IS&r=5Y`)

## Kendi bilgisayarında çalıştırmak (isteğe bağlı)

Web sürümü yeterliyse bu bölüm gerekmez. Bilgisayarda çalışan sürümün farkı: veriler anlık gelir ve
arama kutusu Yahoo Finance'teki her sembolü bulur.

Tek gereksinim **[Node.js](https://nodejs.org) 18 veya üstü** (LTS sürümünü kurmanız yeterli).
Başka hiçbir paket kurulmaz, internet bağlantısı veriyi çekmek için gereklidir.

1. Bu projeyi indirin: GitHub'da **Code → Download ZIP**, sonra zip'i bir klasöre açın.
2. Başlatın:
   - **Windows**: `baslat.bat` dosyasına çift tıklayın.
   - **macOS**: `baslat.command` dosyasına çift tıklayın (ilk seferde *sağ tık → Aç* gerekebilir).
   - **Terminal** (her sistem): klasörde `npm start` (ya da `node server.js --open`).
3. Tarayıcı kendiliğinden açılır: <http://localhost:3000>.
   Açık kalan siyah pencere uygulamanın kendisidir; kapatınca uygulama da kapanır.

### Telefondan kullanmak

1. Uygulamayı bilgisayarda yukarıdaki gibi başlatın.
2. Sağ üstteki **telefon simgesine** tıklayın, çıkan **QR kodu** telefonun kamerasıyla okutun.
3. İsterseniz telefonda tarayıcı menüsünden **“Ana Ekrana Ekle”** deyin; uygulama simgesiyle açılır.

Telefon ile bilgisayar **aynı Wi-Fi**'da olmalı ve bilgisayardaki uygulama penceresi açık kalmalı.
İlk açılışta Windows “erişime izin ver” diye sorarsa **İzin ver**'e basın (Mac'te “Gelen bağlantılara
izin ver” → İzin Ver). Telefon bağlanamıyorsa Windows'ta Wi-Fi ağının **Özel ağ** olarak ayarlı olduğundan
emin olun.

Telefon erişimini istemiyorsanız uygulamayı `node server.js --open` ile başlatın; o zaman yalnızca
bu bilgisayardan açılır. Port değiştirmek için `PORT=8080` ortam değişkeni kullanılabilir.

## Hesaplamalar nasıl yapılıyor?

**Toplam getiri (temettü düzeltmesi).** Her temettü için, temettünün hak kullanım (ex-date)
gününden önceki tüm kapanışlar `1 − temettü / önceki kapanış` ile çarpılır. Bu, temettünün
alındığı gün aynı hisseye yeniden yatırıldığı varsayımıyla elde edilen getiriye eşittir
(Yahoo'nun *Adj Close* değeriyle birebir aynı yöntem; birim testlerle doğrulanır).
Bölünmeler ve bedelsiz sermaye artırımları fiyatlara zaten yansıtılmıştır.

**BIST hisseleri: resmi temettü ve sermaye artırımı kayıtları (İş Yatırım).** Yahoo'nun BIST
temettü ve bedelsiz/bedelli kayıtları eksik ya da hatalı olabildiği için bu bilgiler İş Yatırım'ın
şirket kartındaki resmi kayıtlardan alınır. Her olayın resmi *fiyat ayar oranı* kullanılır:
nakit temettüde `1 − temettü / önceki kapanış`, bedelsizde `1 / (1 + oran)`, bedelli artırımda
teorik fiyata göre oran. Fiyatlar Yahoo'dan gelir; resmi olay Yahoo fiyatında düzeltilmemiş bir
sıçramaya denk geliyorsa (Yahoo bazı bölünmeleri birkaç gün kaydırıyor) o gün resmi oranla
düzeltilir, Yahoo zaten düzeltmişse dokunulmaz. Kayıtlar sitede her hisse için günde birkaç kez
yenilenir (`data/isy.json`); İş Yatırım'a erişilemezse aşağıdaki tahmin yöntemine geri dönülür.
Bu resmi bir API değildir; yalnızca kişisel kullanım içindir.
Ayrıca İş Yatırım'ın ham (işlem gören) fiyatıyla:
- Yahoo'nun az işlem gören bazı hisselerde aylarca güncellemediği (donuk) fiyat dönemleri doldurulur
  (ör. KSTUR 2018–2023);
- Resmi kayıtlarda karşılığı olmayan Yahoo bölünmeleri geri alınır;
- Yahoo'nun tutarsız düzelttiği günlerde o günün gerçek değişimi korunur.
Bu ham fiyatlar yavaş bir uç noktadan bir kez çekilip saklanır; site ilk günlerde bunları
birkaç turda tamamlar. Doğrulama: 24 BIST hissesinin 5 yıllık toplam getirisi, İş Yatırım'ın kendi
düzeltilmiş kapanışıyla 23'ünde birebir (en büyük fark 0,7 puan).

**TL ↔ USD.** Her günün fiyatı, aynı günün (yoksa önceki son günün) USD/TRY kapanış kuruyla
çevrilir. Gün içi grafiklerde gün içi kur kullanılır. USD/TRY verisi 3 Ocak 2005'ten başladığı için
daha eski fiyatlar çevrilmiş para biriminde gösterilemez (uygulama bunu not olarak belirtir).

**Tarih aralığı.** Başlangıç için o tarihteki ya da (tatil/hafta sonuysa) ondan önceki son
**kapanış**, bitiş için o tarihteki ya da önceki son kapanış alınır; kullanılan tarihler sonuçta yazar.
1G görünümünde baz, bir önceki günün kapanışıdır.

**Veri temizliği.** Yahoo verisindeki bilinen hatalar otomatik düzeltilir ve not olarak gösterilir
(resmi kaydı olmayan ya da resmi kayıtla açıklanamayan durumlar için):
- Bir günde 20 kattan fazla sıçrama (ör. bazı BIST hisselerinde 2005'teki 6 sıfır atılmasının
  düzeltilmemiş olması) önceki fiyatlar ölçeklenerek giderilir.
- Yahoo'nun fiyata yansıtmadığı bölünme / bedelsiz sermaye artırımları: Yahoo'da bölünme kaydı varsa
  (tarihi kaymış olsa bile) kaydın tam oranı kullanılır. Kayıt yoksa, Borsa İstanbul'un günlük fiyat
  sınırının izin vermediği hareket bedelsiz / bedelli / bölünme / birleştirme kabul edilir ve önceki
  fiyatlar o güne göre ölçeklenir. Sınır 13 Mart 2020'den beri %10:
  bu dönemde tek günde %21'den fazla düşüş ya da %23'ten fazla yükseliş (Yahoo'nun bir günü atlamasına
  karşı iki günlük sınır payıyla); öncesinde (%20 sınır) ve uzun aralarda %40 düşüş / %70 yükseliş.
- Herhangi bir piyasada ertesi gün geri dönen %70+ tek günlük sıçrama hatalı fiyat sayılır.
- Kapanış fiyatının yarısından büyük, bozuk görünen temettü kayıtları hesaba katılmaz.

### Bilinmesi gerekenler

- Fiyatlar **Yahoo Finance**'ten gelir; borsalarda ~15 dakikaya kadar gecikmeli olabilir. BIST
  hisselerinin temettü ve sermaye artırımı kayıtları **İş Yatırım**'dan alınır.
- **Endeksler fiyat endeksidir** (temettü içermez). S&P 500 ve Russell 2000 için listede ayrıca
  *Toplam Getiri (TR)* versiyonları vardır; uygulama bunlara bağlantı verir. Diğer endekslerin temettü dahil
  getirisi için ETF'lerine bakın (ör. Nasdaq 100 → QQQ, Dow → DIA): ETF grafikleri temettü dahildir.
- **Altın/gümüş** fiyatları COMEX vadeli kontratlarıdır (spot fiyata çok yakındır).
  **Gram altın** = ons fiyatı ÷ 31,1035.
- BIST'te **bedelli sermaye artırımları** Yahoo verisinde düzeltilmeyebilir; böyle bir günde
  grafikte gerçek olmayan bir düşüş görülebilir.
- Yatırım tavsiyesi değildir.

## Geliştirme

```bash
npm test          # birim testleri (hesaplamalar + sunucu)
npm run catalog   # sembol listesini Yahoo'ya karşı yeniden doğrulayıp public/data/catalog.json'u üretir
node scripts/build-static.mjs site   # web (GitHub Pages) sürümünü site/ klasörüne üretir
```

Yeni halka arzları eklemek için `scripts/build-catalog.mjs` içindeki listeye sembolü ekleyip
`npm run catalog` çalıştırın.

Web sürümü `.github/workflows/pages.yml` ile GitHub Actions'ta derlenip `gh-pages` branch'ine yazılır; GitHub Pages o branch'i yayınlar.
GitHub'ın zamanlayıcısı güvenilir çalışmadığından saatlik güncellemeyi `.github/workflows/dongu.yml` başlatır:
bir saat bekler, siteyi güncelletir ve kendini yeniden başlatır.

```
server.js                 Yerel web sunucusu (bağımlılıksız Node.js)
lib/yahoo.js              Yahoo Finance istemcisi + önbellek
lib/isyatirim.js          İş Yatırım: BIST resmi temettü / sermaye artırımı kayıtları
lib/tefas.js              TEFAS: yatırım ve BES fonlarının günlük fiyatları
public/index.html         Arayüz
public/style.css          Açık / koyu tema
public/js/app.js          Uygulama mantığı (liste, dönemler, ölçüm, notlar)
public/js/calc.js         Saf hesaplamalar: temettü düzeltmesi, veri temizliği, kur, aralık getirisi
public/js/chart.js        Grafik katmanı (TradingView Lightweight Charts v4)
public/js/format.js       Türkçe sayı/tarih biçimleri
public/data/catalog.json  Hazır sembol listesi
scripts/build-catalog.mjs Sembol listesini üretir
scripts/build-static.mjs  Web sürümünü (hazır veri dosyalarıyla) üretir
test/                     node:test birim testleri
```

Grafik kütüphanesi: [TradingView Lightweight Charts™](https://www.tradingview.com/lightweight-charts/)
(Apache 2.0) ve QR kod: [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) (MIT),
ikisi de `public/vendor/` içinde.
