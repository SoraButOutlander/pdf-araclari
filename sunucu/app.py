"""PDF Araçları - dönüştürme sunucusu.

Uç noktalar:
  GET  /saglik              -> sunucu ayakta mı (uyandırma için)
  POST /is/{arac}           -> dosyayı sıraya alır, iş numarası döner (araçlar: donustur.py)
  GET  /is/{no}             -> işin durumu
  GET  /is/{no}/dosya       -> biten işin sonucu
  DELETE /is/{no}           -> işi ve dosyalarını siler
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
import tempfile
import threading
import time
from pathlib import Path
from urllib.parse import unquote

import psycopg
from fastapi import FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel

import donustur

MAX_MB = int(os.getenv("MAX_MB", "100"))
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

OFFICE_EXT = {
    ".doc", ".docx", ".odt", ".rtf", ".txt",
    ".ppt", ".pptx", ".pps", ".ppsx", ".odp",
    ".xls", ".xlsx", ".ods", ".csv",
}

app = FastAPI(title="PDF Araçları")
app.add_middleware(
    CORSMiddleware,
    allow_origins=ORIGINS,
    allow_methods=["GET", "POST", "DELETE"],
    allow_headers=["*"],
)


def kod_kontrol(kod: str | None) -> None:
    if ACCESS_CODE and (kod or "").strip() != ACCESS_CODE:
        raise HTTPException(401, "Erişim kodu hatalı.")


async def kaydet(dosya: UploadFile, klasor: Path, office: bool) -> tuple[Path, str]:
    ad = Path(dosya.filename or "dosya").name
    uzanti = Path(ad).suffix.lower() if office else ".pdf"
    if office and uzanti not in OFFICE_EXT:
        raise HTTPException(400, f"Bu dosya türü desteklenmiyor: {uzanti or 'uzantısız'}")
    hedef = klasor / f"girdi{uzanti}"
    boyut = 0
    with hedef.open("wb") as f:
        while parca := await dosya.read(1024 * 1024):
            # PDF mi diye ada değil içeriğe bakılır; telefon bazen uzantısız yollar
            if not office and boyut == 0 and b"%PDF" not in parca[:1024]:
                raise HTTPException(400, "Bu dosya PDF değil veya bozuk.")
            boyut += len(parca)
            if boyut > MAX_MB * 1024 * 1024:
                raise HTTPException(413, f"Dosya {MAX_MB} MB'tan büyük olamaz.")
            f.write(parca)
    if boyut == 0:
        raise HTTPException(400, "Dosya boş.")
    return hedef, Path(ad).stem or "dosya"


@app.on_event("startup")
def supurucu_baslat() -> None:
    """Site sonucu alınca dosyaları sildirir; sayfası kapananlarınkini bu siler."""
    def _dongu() -> None:
        while True:
            time.sleep(60)
            donustur.supur()
    threading.Thread(target=_dongu, daemon=True).start()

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


@app.post("/is/{arac}", status_code=202)
async def is_al(
    arac: str,
    dosya: UploadFile = File(...),
    seviye: str = Form("orta"),
    x_erisim_kodu: str | None = Header(None),
    x_yonetici_kullanici: str | None = Header(None),
    x_yonetici_sifre: str | None = Header(None),
):
    await bakim_kontrol(x_yonetici_kullanici, x_yonetici_sifre)
    kod_kontrol(x_erisim_kodu)
    if arac not in donustur.ARACLAR:
        raise HTTPException(400, "Böyle bir araç yok.")
    if donustur.dolu_mu():
        raise HTTPException(429, "Sunucu şu an çok yoğun. Birkaç dakika sonra tekrar dene.")
    klasor = Path(tempfile.mkdtemp(prefix="is-"))
    try:
        girdi, ad = await kaydet(dosya, klasor, office=arac == "office")
    except BaseException:  # yükleme yarıda kesilse de dosya kalmasın
        shutil.rmtree(klasor, ignore_errors=True)
        raise
    return {"no": donustur.ekle(arac, klasor, girdi, ad, seviye)}


@app.get("/is/{no}")
async def is_durumu(no: str):
    d = donustur.durum(no)
    if not d:
        raise HTTPException(404, "İş bulunamadı.")
    return d


@app.get("/is/{no}/dosya")
async def is_dosyasi(no: str):
    i = donustur.isler.get(no)
    if not i or i["durum"] != "hazir":
        raise HTTPException(404, "Dosya bulunamadı.")
    return FileResponse(i["cikti"], media_type=i["tur"], filename=i["ad"])


@app.delete("/is/{no}")
async def is_sil(no: str):
    donustur.sil(no)
    return {"ok": True}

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
