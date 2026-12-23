"""PDF Araçları - dönüştürme sunucusu.

Uç noktalar:
  GET  /saglik              -> sunucu ayakta mı (uyandırma için)
  POST /office-pdf          -> Word / PowerPoint / Excel -> PDF (LibreOffice)
  POST /sikistir            -> PDF sıkıştırma (Ghostscript)
  POST /pdf-resim           -> PDF sayfalarını JPG yapıp ZIP olarak döndürür
  POST /pdf-word            -> PDF -> düzenlenebilir Word (pdf2docx)
  POST /geri-bildirim       -> anonim şikayet/öneri kaydı (Neon veritabanına)
  GET  /mesajlar            -> şikayet/önerileri listeler (yönetici şifresiyle)
  DELETE /mesajlar/{id}     -> bir mesajı siler (yönetici şifresiyle)
  POST /ziyaret             -> bugünün ziyaretçi sayısını bir artırır
  GET  /ziyaret             -> ziyaretçi sayıları (yönetici şifresiyle)
  POST /bakim               -> bakım modunu açar/kapatır (yönetici şifresiyle)
  POST /linkler             -> ana sayfadaki indirme linklerini değiştirir (yönetici şifresiyle)
  POST /yazilar             -> ana sayfanın altında dönen yazıları değiştirir (yönetici şifresiyle)
  POST /baslik              -> ana sayfanın üstündeki başlığı değiştirir (yönetici şifresiyle)
"""

import asyncio
import hashlib
import json
import os
import re
import secrets
import shutil
import subprocess
import tempfile
import threading
import time
import zipfile
from pathlib import Path
from urllib.parse import unquote

import psycopg
from fastapi import BackgroundTasks, FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel

MAX_MB = int(os.getenv("MAX_MB", "50"))
ACCESS_CODE = os.getenv("ACCESS_CODE", "").strip()
DATABASE_URL = os.getenv("DATABASE_URL", "").strip()
# Kullanıcı girişi (geri bildirimleri okumak için).
# Kullanıcı adı ve şifre burada tanımlı; Render'da bir şey girmek gerekmez.
# Kod herkese açık depoda durduğu için şifrenin KENDİSİ değil, tuzlanmış PBKDF2-SHA256
# özeti saklanır: bu özetten şifreyi geri çıkarmak mümkün değildir.
# Render'da ADMIN_USERNAME / ADMIN_PASSWORD girilirse bunların yerine onlar geçerli olur
# (şifreyi koda dokunmadan değiştirmek için).
VARSAYILAN_KULLANICI = "pjs"
VARSAYILAN_SIFRE_OZETI = {
    "tuz": "c3abc1f5a1d40616382ca96d59c2fb86",
    "tur": 600_000,
    "ozet": "c9000ef5133d1318cbd42c6e2174a955162aa36a154c552a560edecb1fe13f12",
}
ADMIN_USERNAME = os.getenv("ADMIN_USERNAME", "").strip() or VARSAYILAN_KULLANICI
ADMIN_PASSWORD = os.getenv("ADMIN_PASSWORD", "").strip()
# İkinci kullanıcı (aynı yetkilerle). Sadece Render'da ikisi de girilirse açılır.
ADMIN2_USERNAME = os.getenv("ADMIN2_USERNAME", "").strip()
ADMIN2_PASSWORD = os.getenv("ADMIN2_PASSWORD", "").strip()
ORIGINS = [o.strip() for o in os.getenv("ALLOWED_ORIGINS", "*").split(",") if o.strip()]
LO_PROFILE = "file:///tmp/lo-profile"

OFFICE_EXT = {
    ".doc", ".docx", ".odt", ".rtf", ".txt",
    ".ppt", ".pptx", ".pps", ".ppsx", ".odp",
    ".xls", ".xlsx", ".ods", ".csv",
}
LEVELS = {"dusuk": "/printer", "orta": "/ebook", "yuksek": "/screen"}

app = FastAPI(title="PDF Araçları")
app.add_middleware(
    CORSMiddleware,
    allow_origins=ORIGINS,
    allow_methods=["GET", "POST", "DELETE"],
    allow_headers=["*"],
    expose_headers=["Content-Disposition", "X-Eski-Boyut", "X-Yeni-Boyut"],
)

# Ücretsiz sunucuda bellek az: aynı anda tek ağır iş çalışsın, diğerleri sırada beklesin.
is_kilidi = asyncio.Semaphore(1)


def kod_kontrol(kod: str | None) -> None:
    if ACCESS_CODE and (kod or "").strip() != ACCESS_CODE:
        raise HTTPException(401, "Erişim kodu hatalı.")


async def kaydet(dosya: UploadFile, klasor: Path, izinli: set[str]) -> tuple[Path, str]:
    ad = Path(dosya.filename or "dosya").name
    uzanti = Path(ad).suffix.lower()
    if uzanti not in izinli:
        raise HTTPException(400, f"Bu dosya türü desteklenmiyor: {uzanti or 'uzantısız'}")
    hedef = klasor / f"girdi{uzanti}"
    boyut = 0
    with hedef.open("wb") as f:
        while parca := await dosya.read(1024 * 1024):
            boyut += len(parca)
            if boyut > MAX_MB * 1024 * 1024:
                raise HTTPException(413, f"Dosya {MAX_MB} MB'tan büyük olamaz.")
            f.write(parca)
    if boyut == 0:
        raise HTTPException(400, "Dosya boş.")
    return hedef, Path(ad).stem or "dosya"


def calistir(komut: list[str], zaman_asimi: int = 240) -> None:
    try:
        sonuc = subprocess.run(komut, capture_output=True, timeout=zaman_asimi)
    except subprocess.TimeoutExpired:
        raise HTTPException(504, "İşlem çok uzun sürdü. Daha küçük bir dosya deneyin.")
    if sonuc.returncode != 0:
        print("HATA:", komut[0], sonuc.stderr.decode(errors="ignore")[-2000:], flush=True)
        raise HTTPException(500, "Dönüştürme başarısız oldu. Dosya bozuk veya şifreli olabilir.")


def yeni_klasor() -> Path:
    return Path(tempfile.mkdtemp(prefix="is-"))


def temizle(klasor: Path) -> None:
    shutil.rmtree(klasor, ignore_errors=True)


# LibreOffice aynı profili iki işlem aynı anda kullanırsa takılır; ısınma dahil hep sırayla.
lo_kilidi = threading.Lock()


def libreoffice_pdf(girdi: Path, cikti_klasoru: Path) -> Path:
    cikti_klasoru.mkdir(exist_ok=True)
    with lo_kilidi:
        calistir([
            "soffice", "--headless", "--norestore", "--nolockcheck", "--nodefault",
            f"-env:UserInstallation={LO_PROFILE}",
            "--convert-to", "pdf", "--outdir", str(cikti_klasoru), str(girdi),
        ])
    cikti = cikti_klasoru / (girdi.stem + ".pdf")
    if not cikti.exists():
        raise HTTPException(500, "Dönüştürme başarısız oldu.")
    return cikti


def eski_dosyalari_sil(en_fazla_dakika: int = 15) -> None:
    """Normalde her iş bitince klasörü hemen silinir. Kullanıcı indirme sırasında sayfayı
    kapatırsa bu adım atlanabilir; bu süpürücü öyle kalan her şeyi en geç birkaç dakikada siler."""
    sinir = time.time() - en_fazla_dakika * 60
    for klasor in Path(tempfile.gettempdir()).glob("is-*"):
        try:
            if klasor.stat().st_mtime < sinir:
                temizle(klasor)
        except FileNotFoundError:
            pass


@app.on_event("startup")
def supurucu_baslat() -> None:
    def _dongu() -> None:
        while True:
            eski_dosyalari_sil()
            time.sleep(5 * 60)
    threading.Thread(target=_dongu, daemon=True).start()


@app.on_event("startup")
def isit() -> None:
    """LibreOffice ilk çalışmada profil oluşturur (birkaç saniye). Bunu açılışta arka planda yap."""
    def _isit() -> None:
        k = yeni_klasor()
        try:
            (k / "bos.txt").write_text("isinma")
            libreoffice_pdf(k / "bos.txt", k)
        except Exception as e:  # ısınma başarısız olsa da sunucu çalışmaya devam eder
            print("Isınma atlandı:", e, flush=True)
        finally:
            temizle(k)
    threading.Thread(target=_isit, daemon=True).start()


# ---------------------------------------------------------------------------
# Panelden yönetilen ayarlar: bakım modu ve ana sayfadaki indirme linkleri.
# Veritabanında dururlar (sunucu uyuyup uyansa da unutulmaz), bellekten okunurlar.
# ---------------------------------------------------------------------------
# Panelden hiç değişiklik yapılmadıysa bunlar görünür (index.html'deki linklerle aynı).
VARSAYILAN_LINKLER = [
    {"ad": "📁 Proton İndirme Linki", "adres": "https://drive.proton.me/urls/45K2PTS230#OJ3q7NLgEtPY"},
    {"ad": "📓 Notion İndirme Linki", "adres": "https://dolomite-banjo-3dc.notion.site/Avrasya-Hem-irelik-1-415c79252af2806c8223efbf3c527c5e"},
]
LINK_EN_FAZLA = 8
# Ana sayfanın altında iki saatte bir sırayla değişen yazılar (index.html'deki yedeklerle aynı)
VARSAYILAN_YAZILAR = [
    "Sanma şâhım / herkesi sen / sâdıkâne / yâr olur\nHerkesi sen / dost mu sandın / belki ol / ağyâr olur\n"
    "Sâdıkâne / belki ol / bu âlemde / dildâr olur\nYâr olur / ağyâr olur / dildâr olur / serdâr olur",
    "Aman, kendini asmış yüz kiloluk bir zenci,\nÜstelik gece inmiş, ses gelmiyor kümesten;\n"
    "Ben olsam utanırım, bu ne biçim öğrenci?\nHem dersini bilmiyor, hem de şişman herkesten.",
]
YAZI_EN_FAZLA = 50
VARSAYILAN_BASLIK = "HEM PDF Araçları"
_baslik: str | None = None
_bakim = False
_linkler: list[dict] | None = None  # None: veritabanından henüz okunamadı
_yazilar: list[str] | None = None
_ayar_kilidi = threading.Lock()
_ayar_denendi = threading.Event()  # açılışta veritabanına en az bir kez bakıldı


def _ayarlari_oku() -> None:
    global _bakim, _linkler, _yazilar, _baslik
    with _ayar_kilidi:
        if _linkler is not None:
            return
        with db_baglan() as b:
            tablo_olustur(b)
            ayar = dict(b.execute("SELECT anahtar, deger FROM ayarlar").fetchall())
        _bakim = ayar.get("bakim") == "1"
        _yazilar = json.loads(ayar["yazilar"]) if "yazilar" in ayar else VARSAYILAN_YAZILAR
        _baslik = ayar.get("baslik", VARSAYILAN_BASLIK)
        _linkler = json.loads(ayar["linkler"]) if "linkler" in ayar else VARSAYILAN_LINKLER


def _ayar_yaz(anahtar: str, deger: str) -> None:
    with _ayar_kilidi, db_baglan() as b:
        tablo_olustur(b)
        b.execute(
            "INSERT INTO ayarlar (anahtar, deger) VALUES (%s, %s)"
            " ON CONFLICT (anahtar) DO UPDATE SET deger = EXCLUDED.deger",
            (anahtar, deger),
        )


def _bakim_yaz(acik: bool) -> None:
    global _bakim
    _ayarlari_oku()  # açılışta okunamadıysa önce oku ki sonradan üstüne yazılmasın
    _ayar_yaz("bakim", "1" if acik else "0")
    _bakim = acik


def _linkleri_yaz(linkler: list[dict]) -> None:
    global _linkler
    _ayarlari_oku()
    _ayar_yaz("linkler", json.dumps(linkler, ensure_ascii=False))
    _linkler = linkler


def _yazilari_yaz(yazilar: list[str]) -> None:
    global _yazilar
    _ayarlari_oku()
    _ayar_yaz("yazilar", json.dumps(yazilar, ensure_ascii=False))
    _yazilar = yazilar


def _baslik_yaz(baslik: str) -> None:
    global _baslik
    _ayarlari_oku()
    _ayar_yaz("baslik", baslik)
    _baslik = baslik


@app.on_event("startup")
def ayarlari_yukle() -> None:
    if not DATABASE_URL:
        _ayar_denendi.set()
        return

    def _yukle() -> None:
        while True:
            try:
                _ayarlari_oku()
                return
            except Exception as e:  # veritabanı yoksa da dönüştürme çalışmaya devam etsin
                print("Ayarlar okunamadı, tekrar denenecek:", e, flush=True)
            finally:
                _ayar_denendi.set()
            time.sleep(60)
    threading.Thread(target=_yukle, daemon=True).start()


async def bakim_kontrol(kullanici: str | None, sifre: str | None) -> None:
    """Bakım sırasında sadece yönetici dosya dönüştürebilir (yenilikleri denemek için)."""
    if not _bakim:
        return
    if kullanici and sifre:
        await asyncio.to_thread(yonetici_kontrol, kullanici, sifre)
        return
    raise HTTPException(423, "Sitede şu an bakım var. Biraz sonra tekrar deneyin.")


@app.get("/saglik")
async def saglik() -> dict:
    if not _ayar_denendi.is_set():  # sunucu yeni uyandı; ayarları en fazla 4 sn bekle
        await asyncio.to_thread(_ayar_denendi.wait, 4)
    return {
        "ok": True, "kod_gerekli": bool(ACCESS_CODE), "max_mb": MAX_MB,
        "bakim": _bakim, "linkler": _linkler, "yazilar": _yazilar, "baslik": _baslik,
    }


@app.post("/office-pdf")
async def office_pdf(
    arka: BackgroundTasks,
    dosya: UploadFile = File(...),
    x_erisim_kodu: str | None = Header(None),
    x_yonetici_kullanici: str | None = Header(None),
    x_yonetici_sifre: str | None = Header(None),
):
    await bakim_kontrol(x_yonetici_kullanici, x_yonetici_sifre)
    kod_kontrol(x_erisim_kodu)
    k = yeni_klasor()
    arka.add_task(temizle, k)
    try:
        girdi, ad = await kaydet(dosya, k, OFFICE_EXT)
        async with is_kilidi:
            cikti = await asyncio.to_thread(libreoffice_pdf, girdi, k / "cikti")
    except Exception:
        temizle(k)
        raise
    return FileResponse(cikti, media_type="application/pdf", filename=f"{ad}.pdf")


@app.post("/sikistir")
async def sikistir(
    arka: BackgroundTasks,
    dosya: UploadFile = File(...),
    seviye: str = Form("orta"),
    x_erisim_kodu: str | None = Header(None),
    x_yonetici_kullanici: str | None = Header(None),
    x_yonetici_sifre: str | None = Header(None),
):
    await bakim_kontrol(x_yonetici_kullanici, x_yonetici_sifre)
    kod_kontrol(x_erisim_kodu)
    ayar = LEVELS.get(seviye, "/ebook")
    k = yeni_klasor()
    arka.add_task(temizle, k)
    try:
        girdi, ad = await kaydet(dosya, k, {".pdf"})
        cikti = k / "cikti.pdf"
        async with is_kilidi:
            await asyncio.to_thread(calistir, [
                "gs", "-sDEVICE=pdfwrite", "-dCompatibilityLevel=1.5",
                f"-dPDFSETTINGS={ayar}", "-dDetectDuplicateImages=true",
                "-dNOPAUSE", "-dQUIET", "-dBATCH", "-dSAFER",
                f"-sOutputFile={cikti}", str(girdi),
            ])
    except Exception:
        temizle(k)
        raise
    eski, yeni = girdi.stat().st_size, cikti.stat().st_size
    # Sıkıştırılmış hali daha büyük çıktıysa orijinali geri ver.
    sonuc = cikti if yeni < eski else girdi
    return FileResponse(
        sonuc,
        media_type="application/pdf",
        filename=f"{ad}-kucuk.pdf",
        headers={"X-Eski-Boyut": str(eski), "X-Yeni-Boyut": str(min(eski, yeni))},
    )


@app.post("/pdf-resim")
async def pdf_resim(
    arka: BackgroundTasks,
    dosya: UploadFile = File(...),
    x_erisim_kodu: str | None = Header(None),
    x_yonetici_kullanici: str | None = Header(None),
    x_yonetici_sifre: str | None = Header(None),
):
    await bakim_kontrol(x_yonetici_kullanici, x_yonetici_sifre)
    kod_kontrol(x_erisim_kodu)
    k = yeni_klasor()
    arka.add_task(temizle, k)
    try:
        girdi, ad = await kaydet(dosya, k, {".pdf"})
        sayfalar = k / "sayfalar"
        sayfalar.mkdir()
        async with is_kilidi:
            await asyncio.to_thread(calistir, [
                "gs", "-sDEVICE=jpeg", "-r150", "-dJPEGQ=85",
                "-dNOPAUSE", "-dQUIET", "-dBATCH", "-dSAFER",
                f"-sOutputFile={sayfalar / 'sayfa-%03d.jpg'}", str(girdi),
            ])
        zip_yolu = k / "sayfalar.zip"
        with zipfile.ZipFile(zip_yolu, "w", zipfile.ZIP_STORED) as z:
            for s in sorted(sayfalar.glob("*.jpg")):
                z.write(s, f"{ad}-{s.name}")
    except Exception:
        temizle(k)
        raise
    return FileResponse(zip_yolu, media_type="application/zip", filename=f"{ad}-sayfalar.zip")


@app.post("/pdf-word")
async def pdf_word(
    arka: BackgroundTasks,
    dosya: UploadFile = File(...),
    x_erisim_kodu: str | None = Header(None),
    x_yonetici_kullanici: str | None = Header(None),
    x_yonetici_sifre: str | None = Header(None),
):
    await bakim_kontrol(x_yonetici_kullanici, x_yonetici_sifre)
    kod_kontrol(x_erisim_kodu)
    k = yeni_klasor()
    arka.add_task(temizle, k)
    try:
        girdi, ad = await kaydet(dosya, k, {".pdf"})
        cikti = k / "cikti.docx"
        async with is_kilidi:
            # Ayrı işlem: iş bitince belleği geri verir.
            # raw_exceptions: çevrilemeyen sayfa sessizce atlanmasın, hata versin.
            await asyncio.to_thread(calistir, [
                "pdf2docx", "convert", str(girdi), str(cikti), "--raw_exceptions=True",
            ])
        if not cikti.exists():
            raise HTTPException(500, "Dönüştürme başarısız oldu.")
    except Exception:
        temizle(k)
        raise
    return FileResponse(
        cikti,
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        filename=f"{ad}.docx",
    )

# ---------------------------------------------------------------------------
# Anonim şikayet / öneri
# Kaydedilen tek şey: tür, mesaj metni ve tarih. Ad, e-posta, IP, tarayıcı bilgisi
# hiçbir yere yazılmaz. (Uvicorn erişim kaydı da Dockerfile'da kapatıldı.)
# ---------------------------------------------------------------------------
# Sitede artık tür seçimi yok; her mesaj "geri_bildirim" olarak gelir.
# Eski türler, olası eski kayıtlar düzgün görünsün diye duruyor.
TURLER = {"geri_bildirim": "Geri bildirim", "sikayet": "Şikayet", "oneri": "Öneri"}
MESAJ_EN_FAZLA = 2000
_tablo_hazir = False
# Spam koruması: aynı kişiden saatte en fazla 5 mesaj. Sadece bellekte, IP'nin
# tuzlanmış özeti tutulur; sunucu uyuyunca tamamen silinir, veritabanına yazılmaz.
_tuz = secrets.token_bytes(16)
_gonderimler: dict[str, list[float]] = {}


class GeriBildirim(BaseModel):
    tur: str = "geri_bildirim"
    mesaj: str
    web: str = ""  # botları yakalamak için gizli alan; insanlar bunu boş bırakır


def db_baglan():
    if not DATABASE_URL:
        raise HTTPException(503, "Veritabanı henüz kurulmamış.")
    try:
        return psycopg.connect(DATABASE_URL, autocommit=True, connect_timeout=20)
    except psycopg.Error as e:
        print("Veritabanı bağlantı hatası:", e, flush=True)
        raise HTTPException(503, "Şu an kaydedilemiyor, biraz sonra tekrar deneyin.")


def tablo_olustur(baglanti) -> None:
    global _tablo_hazir
    if not _tablo_hazir:
        baglanti.execute(
            "CREATE TABLE IF NOT EXISTS geri_bildirim ("
            " id SERIAL PRIMARY KEY,"
            " tur TEXT NOT NULL,"
            " mesaj TEXT NOT NULL,"
            " tarih TIMESTAMPTZ NOT NULL DEFAULT now())"
        )
        baglanti.execute("CREATE TABLE IF NOT EXISTS ayarlar (anahtar TEXT PRIMARY KEY, deger TEXT NOT NULL)")
        baglanti.execute("CREATE TABLE IF NOT EXISTS ziyaret (gun DATE PRIMARY KEY, sayi INTEGER NOT NULL)")
        _tablo_hazir = True


# Özet hesaplamak bu küçük sunucuda 1-3 saniye sürer. Doğru şifre bir kez onaylanınca
# hızlı bir SHA-256 özeti bellekte tutulur; sonraki istekler (listeleme, silme) beklemez.
_onayli_sifre: bytes | None = None


def _sifre_dogru_mu(sifre: str) -> bool:
    global _onayli_sifre
    if ADMIN_PASSWORD:  # Render'da şifre girildiyse o geçerli
        return secrets.compare_digest(sifre.encode(), ADMIN_PASSWORD.encode())
    hizli = hashlib.sha256(sifre.encode()).digest()
    if _onayli_sifre is not None and secrets.compare_digest(hizli, _onayli_sifre):
        return True
    o = VARSAYILAN_SIFRE_OZETI
    hesap = hashlib.pbkdf2_hmac("sha256", sifre.encode(), bytes.fromhex(o["tuz"]), o["tur"])
    if secrets.compare_digest(hesap, bytes.fromhex(o["ozet"])):
        _onayli_sifre = hizli
        return True
    return False


def yonetici_kontrol(kullanici: str | None, sifre: str | None) -> None:
    # Tarayıcı Türkçe karakterler bozulmasın diye değerleri URL kodlamasıyla gönderir.
    kullanici = unquote(kullanici or "").strip()
    sifre = unquote(sifre or "")
    if len(sifre) > 200:  # aşırı uzun girişle sunucuyu yormayı engelle
        sifre = ""
    if ADMIN2_USERNAME and ADMIN2_PASSWORD:
        ad2_dogru = secrets.compare_digest(kullanici.encode(), ADMIN2_USERNAME.encode())
        sifre2_dogru = secrets.compare_digest(sifre.encode(), ADMIN2_PASSWORD.encode())
        if ad2_dogru and sifre2_dogru:
            return
    # İkisini de her zaman kontrol et: hangisinin yanlış olduğu belli olmasın.
    ad_dogru = secrets.compare_digest(kullanici.encode(), ADMIN_USERNAME.encode())
    sifre_dogru = _sifre_dogru_mu(sifre)
    if not (ad_dogru and sifre_dogru):
        time.sleep(1)  # şifre denemeyi yavaşlat
        raise HTTPException(401, "Kullanıcı adı veya şifre hatalı.")


def cok_sik_mi(istek: Request) -> bool:
    ip = (istek.headers.get("x-forwarded-for") or (istek.client.host if istek.client else "")).split(",")[0].strip()
    anahtar = hashlib.sha256(_tuz + ip.encode()).hexdigest()
    simdi = time.time()
    son = [t for t in _gonderimler.get(anahtar, []) if simdi - t < 3600]
    if len(son) >= 5:
        _gonderimler[anahtar] = son
        return True
    son.append(simdi)
    _gonderimler[anahtar] = son
    if len(_gonderimler) > 5000:  # bellek şişmesin
        _gonderimler.clear()
    return False


def _kaydet(tur: str, mesaj: str) -> None:
    with db_baglan() as b:
        tablo_olustur(b)
        b.execute("INSERT INTO geri_bildirim (tur, mesaj) VALUES (%s, %s)", (tur, mesaj))


def _listele() -> list[dict]:
    with db_baglan() as b:
        tablo_olustur(b)
        satirlar = b.execute(
            "SELECT id, tur, mesaj, tarih FROM geri_bildirim ORDER BY tarih DESC LIMIT 500"
        ).fetchall()
    return [
        {"id": s[0], "tur": TURLER.get(s[1], s[1]), "mesaj": s[2], "tarih": s[3].isoformat()}
        for s in satirlar
    ]


def _sil(mesaj_id: int) -> None:
    with db_baglan() as b:
        tablo_olustur(b)
        b.execute("DELETE FROM geri_bildirim WHERE id = %s", (mesaj_id,))


@app.post("/geri-bildirim")
async def geri_bildirim(veri: GeriBildirim, istek: Request, x_erisim_kodu: str | None = Header(None)):
    kod_kontrol(x_erisim_kodu)
    if veri.web:  # bot; sessizce "tamam" de
        return {"ok": True}
    mesaj = veri.mesaj.strip()
    if len(mesaj) < 3:
        raise HTTPException(400, "Mesaj çok kısa.")
    if len(mesaj) > MESAJ_EN_FAZLA:
        raise HTTPException(400, f"Mesaj en fazla {MESAJ_EN_FAZLA} karakter olabilir.")
    if cok_sik_mi(istek):
        raise HTTPException(429, "Çok fazla mesaj gönderdiniz. Biraz sonra tekrar deneyin.")
    tur = veri.tur if veri.tur in TURLER else "geri_bildirim"
    await asyncio.to_thread(_kaydet, tur, mesaj)
    return {"ok": True}


@app.get("/mesajlar")
async def mesajlar(
    x_yonetici_kullanici: str | None = Header(None),
    x_yonetici_sifre: str | None = Header(None),
):
    await asyncio.to_thread(yonetici_kontrol, x_yonetici_kullanici, x_yonetici_sifre)
    return await asyncio.to_thread(_listele)


# Ziyaretçi sayısı: gün başına tek bir sayı tutulur; kim olduğu veya IP'si kaydedilmez.
# shortcut: tekrarı tarayıcı engeller, isteyen sayıyı şişirebilir; sorun olursa IP başına sınır koy.
BUGUN = "(now() AT TIME ZONE 'Europe/Istanbul')::date"


def _ziyaret_yaz() -> None:
    with db_baglan() as b:
        tablo_olustur(b)
        b.execute(
            f"INSERT INTO ziyaret (gun, sayi) VALUES ({BUGUN}, 1)"
            " ON CONFLICT (gun) DO UPDATE SET sayi = ziyaret.sayi + 1"
        )


def _ziyaret_oku() -> dict:
    with db_baglan() as b:
        tablo_olustur(b)
        s = b.execute(
            f"SELECT COALESCE(SUM(sayi) FILTER (WHERE gun = {BUGUN}), 0),"
            f" COALESCE(SUM(sayi) FILTER (WHERE gun > {BUGUN} - 7), 0),"
            " COALESCE(SUM(sayi), 0) FROM ziyaret"
        ).fetchone()
    return {"bugun": s[0], "hafta": s[1], "toplam": s[2]}


@app.post("/ziyaret")
async def ziyaret_say():
    await asyncio.to_thread(_ziyaret_yaz)
    return {"ok": True}


@app.get("/ziyaret")
async def ziyaret_goster(
    x_yonetici_kullanici: str | None = Header(None),
    x_yonetici_sifre: str | None = Header(None),
):
    await asyncio.to_thread(yonetici_kontrol, x_yonetici_kullanici, x_yonetici_sifre)
    return await asyncio.to_thread(_ziyaret_oku)


class BakimAyari(BaseModel):
    acik: bool


@app.post("/bakim")
async def bakim_ayarla(
    veri: BakimAyari,
    x_yonetici_kullanici: str | None = Header(None),
    x_yonetici_sifre: str | None = Header(None),
):
    await asyncio.to_thread(yonetici_kontrol, x_yonetici_kullanici, x_yonetici_sifre)
    await asyncio.to_thread(_bakim_yaz, veri.acik)
    return {"bakim": _bakim}


class Link(BaseModel):
    ad: str
    adres: str


class LinkListesi(BaseModel):
    linkler: list[Link]


@app.post("/linkler")
async def linkleri_ayarla(
    veri: LinkListesi,
    x_yonetici_kullanici: str | None = Header(None),
    x_yonetici_sifre: str | None = Header(None),
):
    await asyncio.to_thread(yonetici_kontrol, x_yonetici_kullanici, x_yonetici_sifre)
    if len(veri.linkler) > LINK_EN_FAZLA:
        raise HTTPException(400, f"En fazla {LINK_EN_FAZLA} link eklenebilir.")
    temiz = []
    for link in veri.linkler:
        ad, adres = link.ad.strip(), link.adres.strip()
        if not 1 <= len(ad) <= 40:
            raise HTTPException(400, "Link adı 1-40 karakter olmalı.")
        # Sadece web adresi: "javascript:" gibi tehlikeli adresler siteye konamasın
        if not re.fullmatch(r"https?://[^\s/]+\.\S+", adres, re.IGNORECASE) or len(adres) > 1000:
            raise HTTPException(400, f"Adres geçersiz: {ad}")
        temiz.append({"ad": ad, "adres": adres})
    await asyncio.to_thread(_linkleri_yaz, temiz)
    return {"linkler": _linkler}


class YaziListesi(BaseModel):
    yazilar: list[str]


@app.post("/yazilar")
async def yazilari_ayarla(
    veri: YaziListesi,
    x_yonetici_kullanici: str | None = Header(None),
    x_yonetici_sifre: str | None = Header(None),
):
    await asyncio.to_thread(yonetici_kontrol, x_yonetici_kullanici, x_yonetici_sifre)
    # Satır sonlarını düzelt, satırların sağındaki boşlukları ve boş yazıları at
    temiz = ["\n".join(s.rstrip() for s in y.replace("\r\n", "\n").strip().split("\n")) for y in veri.yazilar]
    temiz = [y for y in temiz if y]
    if len(temiz) > YAZI_EN_FAZLA:
        raise HTTPException(400, f"En fazla {YAZI_EN_FAZLA} yazı eklenebilir.")
    if any(len(y) > 600 or y.count("\n") > 9 for y in temiz):
        raise HTTPException(400, "Her yazı en fazla 600 karakter ve 10 satır olabilir.")
    await asyncio.to_thread(_yazilari_yaz, temiz)
    return {"yazilar": _yazilar}


class BaslikAyari(BaseModel):
    baslik: str


@app.post("/baslik")
async def baslik_ayarla(
    veri: BaslikAyari,
    x_yonetici_kullanici: str | None = Header(None),
    x_yonetici_sifre: str | None = Header(None),
):
    await asyncio.to_thread(yonetici_kontrol, x_yonetici_kullanici, x_yonetici_sifre)
    baslik = " ".join(veri.baslik.split())  # satır sonu ve fazla boşluk olmasın
    if not 1 <= len(baslik) <= 40:
        raise HTTPException(400, "Başlık 1-40 karakter olmalı.")
    await asyncio.to_thread(_baslik_yaz, baslik)
    return {"baslik": _baslik}


@app.delete("/mesajlar/{mesaj_id}")
async def mesaj_sil(
    mesaj_id: int,
    x_yonetici_kullanici: str | None = Header(None),
    x_yonetici_sifre: str | None = Header(None),
):
    await asyncio.to_thread(yonetici_kontrol, x_yonetici_kullanici, x_yonetici_sifre)
    await asyncio.to_thread(_sil, mesaj_id)
    return {"ok": True}
