# PDF Araçları: Kurulum Rehberi

Bu rehberi bir kez uygulaman yeterli. Yaklaşık 20-30 dakika sürer ve **hiçbir ücret ödemezsin**.

## Ne kuruyoruz?

| Parça | Nerede çalışır | Ücret | Uyur mu? |
|---|---|---|---|
| **Uygulama** (sitenin kendisi) | Render statik site | Ücretsiz | Hayır, her zaman anında açılır |
| **Dönüştürme sunucusu** | Render ücretsiz web servisi | Ücretsiz | 15 dk kullanılmazsa uyur, biri uygulamayı açınca **kendiliğinden uyanır** (~1 dk) |
| **Geri bildirim mesajları** | Neon veritabanı | Ücretsiz | 5 dk kullanılmazsa uyur, istek gelince yarım saniyede uyanır; mesajlar kaybolmaz |

Senin bilgisayarının açık olması gerekmez. Her şey internette çalışır.

Uygulama açılır açılmaz sunucuyu uyandırmaya başlar. Sağ üstte **"Sunucu uyanıyor (~1 dk)"** yazar, hazır olunca **"Sunucu hazır"** olur. Birleştirme ve Resim → PDF araçları telefonun kendisinde çalıştığı için hiç beklemez.

## Klasördekiler

```
pdf-araclari/
├── render.yaml      ← Render'a "neyi nasıl kuracağını" söyleyen dosya
├── site/            ← Uygulama (telefona kurulan kısım)
│   ├── config.js    ← Sunucu adresi burada
│   └── yonetim.html ← Geri bildirimleri okuduğun sayfa (sadece senin şifrenle açılır)
└── sunucu/          ← Dönüştürme sunucusu (LibreOffice + Ghostscript)
```

---

## 1. Adım: Dosyaları GitHub'a yükle

1. https://github.com adresinden ücretsiz hesap aç (varsa giriş yap).
2. Sağ üstteki **+** → **New repository**.
   - Repository name: `pdf-araclari`
   - **Public** seç (aşağıdaki "Lisans notu"na bak)
   - **Create repository**
3. Açılan sayfada **"uploading an existing file"** bağlantısına tıkla.
4. Bilgisayarındaki `pdf-araclari` klasörünü aç. **İçindeki her şeyi** (`render.yaml`, `site` ve `sunucu` klasörleri, bu dosya) seçip sayfaya sürükle.
   - Klasör sürükleme Chrome ve Edge'de çalışır.
   - `render.yaml` en üst seviyede durmalı; `pdf-araclari` klasörünün kendisini değil, içindekileri sürükle.
5. Aşağıdaki **Commit changes** düğmesine bas.

## 2. Adım: Geri bildirim kutusu için Neon veritabanı aç

> Bu adımı atlarsan dönüştürme araçları yine çalışır, ama sitedeki **💬 Geri Bildirim** balonundan gönderilen mesajlar "kutu henüz kurulmamış" hatası verir.

Geri bildirim mesajlarının kalıcı olarak saklanacağı yer burası. (Render'ın ücretsiz sunucusu uyurken diskini sildiği için mesajları orada tutamayız.)

1. https://neon.com → **Sign up** (GitHub veya Google ile giriş en kolayı). Kredi kartı istemez.
2. Yeni proje oluştururken:
   - Project name: `pdf-araclari`
   - Region: **AWS Europe (Frankfurt)** (Türkiye'ye en yakını)
   - **Create project**
3. Açılan sayfada **Connect** düğmesine bas. `postgresql://...` ile başlayan uzun bir adres gösterir (**Connection string**).
   - **Show password** / göz simgesine basıp şifrenin göründüğünden emin ol.
   - Adresin tamamını kopyala ve bir yere not et. Bir sonraki adımda lazım olacak.
4. Tablo oluşturmana gerek yok; sunucu ilk mesaj geldiğinde kendisi oluşturur.

> Bu adres veritabanının anahtarıdır. Kimseyle paylaşma, GitHub'a yazma; sadece Render'a gireceksin.

## 3. Adım: Render'da kur

1. https://render.com → **Get Started** → **GitHub ile giriş yap** (en kolayı).
2. Render GitHub'a erişim isterse `pdf-araclari` deposuna izin ver.
3. Üstteki **New +** → **Blueprint**.
4. `pdf-araclari` deposunu seç → **Connect**.
5. Render `render.yaml` dosyasını okuyup iki servis gösterir: `pdf-sunucu` ve `pdf-araclari`.
6. İki değer sorar:
   - **ACCESS_CODE:** Sınıfa vereceğin bir kod, örneğin `hemsire2026`. Linki bulan yabancıların sunucunu kullanmasını engeller. İstemiyorsan boş bırakabilirsin.
   - **DATABASE_URL:** 2. adımda Neon'dan kopyaladığın `postgresql://...` adresinin tamamı.

   Kullanıcı girişi (sol alttaki 🔒) için bir şey girmen gerekmez: kullanıcı adı `pjs` ve senin belirlediğin şifre sunucuya zaten tanımlı. Şifrenin kendisi kodda yazmaz, sadece geri çözülemeyen bir özeti durur.
7. **Apply** (veya **Deploy Blueprint**) düğmesine bas.
8. Bekle. Sunucunun ilk kurulumu **5-15 dakika** sürer (LibreOffice büyük bir program). Site ise 1 dakikada hazır olur.

> Render kayıt sırasında kredi kartı isterse: ücretsiz planda kart çekim yapılmaz. Yine de kart vermek istemiyorsan bana yaz, alternatif kurarız.

## 4. Adım: Sunucu adresini kontrol et

1. Render panelinde **pdf-sunucu** servisine tıkla. Üstte adresi yazar, örneğin `https://pdf-sunucu.onrender.com`.
2. Bu adresin sonuna `/saglik` ekleyip tarayıcıda aç: `https://pdf-sunucu.onrender.com/saglik`
   - `{"ok":true,...}` görürsen sunucu çalışıyor.
3. **Adres tam olarak `https://pdf-sunucu.onrender.com` ise bu adımda başka bir şey yapma.**
   Farklıysa (örneğin `https://pdf-sunucu-ab12.onrender.com`):
   - GitHub'da deponu aç → `site` → `config.js` → sağ üstte kalem (✏️) simgesi
   - `API_URL` satırındaki adresi kendi adresinle değiştir (sonunda `/` olmadan)
   - **Commit changes**. Render siteyi 1 dakika içinde kendiliğinden günceller.

## 5. Adım: Uygulamayı aç ve paylaş

1. Render panelinde **pdf-araclari** servisine tıkla. Adresi şuna benzer: `https://pdf-araclari.onrender.com`
2. Bu adresi aç, bir Word dosyasını PDF'e çevirerek dene.
3. Linki ve erişim kodunu sınıf grubuna at. Örnek mesaj:

> 📄 Word/PowerPoint → PDF, PDF sıkıştırma ve birleştirme için uygulamamız:
> https://pdf-araclari.onrender.com
> Erişim kodu: hemsire2026
> Telefona uygulama olarak eklemek için aşağıdaki adımlara bakın 👇

## Geri bildirimleri okuma

Sitenin adresinin sonuna `/yonetim.html` ekle, örneğin:
`https://pdf-araclari.onrender.com/yonetim.html`

- Ya da sitenin sol altındaki **🔒** balonuna dokun.
- Kullanıcı adı `pjs` ve şifrenle giriş yap. (İlk girişte sunucu şifreyi kontrol ederken birkaç saniye bekleyebilir.)
- Mesajlar en yenisi üstte listelenir; tek tek silebilirsin.
- Bu sayfa arama motorlarına kapalıdır. Kilit balonunu herkes görür ama kullanıcı adı ve şifre olmadan kimse içeri giremez.
- Gelen mesajlarda gönderenin adı, e-postası veya IP adresi yoktur; sadece metin ve tarih kaydedilir. Spam'e karşı aynı kişi saatte en fazla 5 mesaj gönderebilir (bu kontrol de kimseyi kaydetmeden, sadece geçici bellekte yapılır).
- Kullanıcı adını veya şifreyi değiştirmek için: Render → **pdf-sunucu** → **Environment** → **Add Environment Variable** ile `ADMIN_USERNAME` ve `ADMIN_PASSWORD` ekle → **Save Changes**. Bunlar girilince koddaki tanım yerine onlar geçerli olur.

## Telefona / bilgisayara uygulama olarak ekleme

**iPhone (Safari ile açın, Chrome'da olmaz):**
Linki Safari'de aç → alttaki **Paylaş** (kare ve yukarı ok) → **Ana Ekrana Ekle** → **Ekle**

**Android (Chrome):**
Linki aç → sağ üstte **⋮** → **Uygulamayı yükle** veya **Ana ekrana ekle**

**Bilgisayar (Chrome veya Edge):**
Linki aç → adres çubuğunun sağındaki **yükle** simgesi (⊕ veya bilgisayar simgesi) → **Yükle**

---

## Bilmen gerekenler

- **İlk kullanımda bekleme:** Sunucu 15 dakika kimse kullanmazsa uyur. Sonraki ilk kişi ~1 dakika bekler, sonrası hızlıdır.
- **Dosya boyutu sınırı:** 50 MB (Birleştirme ve Resim → PDF'te sınır yok). Ücretsiz sunucunun belleği az (512 MB): 25 MB'ı aşan, çok resimli PowerPoint dosyaları dönüştürülürken hata verebilir. O zaman PowerPoint'te "Resimleri sıkıştır" ile küçültüp tekrar deneyin. Sınırı değiştirmek için: Render → **pdf-sunucu** → **Environment** → `MAX_MB`.
- **Sıra:** Aynı anda iki kişi dönüştürme yaparsa ikinci kişi birincinin bitmesini bekler (birkaç saniye). 50 kişi için yeterli.
- **Yazı tipleri:** Calibri, Cambria, Arial ve Times New Roman yerine ölçüleri birebir aynı ücretsiz eşdeğerleri kullanılır; sayfa düzeni bozulmaz. Çok özel yazı tipleri biraz farklı görünebilir.
- **Gizlilik:** Yüklenen dosya ve sonucu, indirme biter bitmez sunucudan silinir. İndirme yarıda kalırsa en geç 20 dakika içinde otomatik temizlik siler. Sunucu uyuduğunda diski de tamamen sıfırlanır. Dosyalar hiçbir yere kaydedilmez, yedeklenmez, kayıtlara (log) da yazılmaz.
- **Aylık ücretsiz süre:** Render ücretsiz planda ayda 750 saat veriyor; bir ay en fazla 744 saat olduğu için sürekli açık kalsa bile yeter.

## Bir şeyi değiştirmek istersen

- GitHub'da dosyayı düzenleyip **Commit** et; Render birkaç dakika içinde kendiliğinden günceller.
- `site/` içinde bir şey değiştirdiysen `site/sw.js` dosyasındaki `const SURUM = "v1";` satırını `"v2"`, `"v3"` diye artır. Böylece herkesin telefonundaki uygulama yeni sürüme geçer.
- Erişim kodunu değiştirmek: Render → **pdf-sunucu** → **Environment** → `ACCESS_CODE` → kaydet.

## Lisans notu

Sunucu, PDF sıkıştırma için Ghostscript kullanır. Ghostscript'in lisansı (AGPL), herkese açık bir hizmette kaynak kodunun da erişilebilir olmasını ister. GitHub deposunu **Public** yapmak bunu karşılar. Kodda gizli bir bilgi yok; erişim kodu GitHub'da değil, Render'da durur.

Birleştirme ve Resim → PDF araçları pdf-lib kütüphanesini kullanır (MIT lisansı, `site/vendor/` içinde).
