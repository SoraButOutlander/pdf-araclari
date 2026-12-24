"""Dönüştürme araçları ve iş sırası.

Dosya yüklenir, sıraya girer ve hemen bir iş numarası döner. Site durumu sorar, bitince
sonucu indirir. Böylece telefon ekranı kapansa veya bağlantı kopsa da iş yanmaz.

Kendini dener: python donustur.py  (Dockerfile kurulumda çalıştırır; bir araç bozuksa
yeni sürüm yayına çıkmaz, eskisi çalışmaya devam eder.)
"""

import os
import secrets
import shutil
import signal
import subprocess
import tempfile
import time
import traceback
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

SURE = 600         # bir dosya en fazla bu kadar saniye sürebilir
SAKLA = 15 * 60    # sorulmayan işin dosyaları bu kadar saniye sonra silinir
SIRA_EN_FAZLA = 20
LO_PROFIL = Path("/tmp/lo-profil")
PDF_ISLEM = Path(__file__).with_name("pdf_islem.py")
SEVIYELER = {"dusuk": (2500, 82), "orta": (1750, 70), "yuksek": (1100, 45)}  # resmin uzun kenarı (piksel), JPEG kalitesi


class IsHatasi(Exception):
    """Mesajı kullanıcıya olduğu gibi gösterilir."""


class AgirIs(IsHatasi):
    """Süre veya bellek yetmedi; tekrar denemenin anlamı yok."""


def komut(*parcalar) -> str:
    # oom_score_adj: bellek biterse sunucunun kendisi değil bu işlem kapansın
    p = subprocess.Popen(
        ["sh", "-c", '{ echo 1000 > /proc/self/oom_score_adj; } 2>/dev/null; exec "$@"', "sh", *map(str, parcalar)],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True,
    )
    try:
        cikti = p.communicate(timeout=SURE)[0].decode(errors="ignore")
    except subprocess.TimeoutExpired:
        os.killpg(p.pid, signal.SIGKILL)  # LibreOffice alt işlem açar; hepsi kapansın
        p.communicate()
        raise AgirIs("Dosya çok uzun sürdü. Daha az sayfalı bir dosyayla dene.")
    if p.returncode == 0:
        return cikti
    print("HATA:", parcalar[0], p.returncode, cikti[-2000:], flush=True)
    if "SIFRELI" in cikti or "Require password" in cikti:  # pdf_islem.py ve pdf2docx
        raise IsHatasi("Bu PDF şifreli. Şifresini kaldırıp tekrar dene.")
    if p.returncode in (-9, 137):
        raise AgirIs("Dosya sunucuya ağır geldi. Daha az sayfalı bir dosyayla dene.")
    raise IsHatasi("Dönüştürülemedi. Dosya bozuk olabilir.")


# ---------- Araçlar: (girdi, klasör, ad, seviye) -> (çıktı, uyarı) ----------
def office_pdf(girdi: Path, k: Path, ad: str, seviye: str):
    cikti = k / "cikti" / (girdi.stem + ".pdf")
    for profil in (LO_PROFIL, k / "profil"):  # ortak profil bozulduysa temiz profille bir kez daha
        try:
            komut("soffice", "--headless", "--norestore", "--nolockcheck", "--nodefault",
                  f"-env:UserInstallation=file://{profil}",
                  "--convert-to", "pdf", "--outdir", cikti.parent, girdi)
        except AgirIs:
            raise
        except IsHatasi:
            pass
        if cikti.exists():
            return cikti, ""
    raise IsHatasi("Dönüştürülemedi. Dosya bozuk veya şifreli olabilir.")


def sikistir(girdi: Path, k: Path, ad: str, seviye: str):
    cikti = k / "cikti.pdf"
    kayit = komut("python", PDF_ISLEM, "sikistir", girdi, cikti, *SEVIYELER.get(seviye, SEVIYELER["orta"]))
    if kayit.strip():
        print(kayit, flush=True)
    # Zaten küçükse büyüyen kopyayı değil, dosyanın kendisini ver
    return (cikti if cikti.stat().st_size < girdi.stat().st_size else girdi), ""


def pdf_resim(girdi: Path, k: Path, ad: str, seviye: str):
    sayfalar = k / "sayfalar"
    sayfalar.mkdir()
    komut("python", PDF_ISLEM, "resim", girdi, sayfalar)
    cikti = k / "sayfalar.zip"
    with zipfile.ZipFile(cikti, "w", zipfile.ZIP_STORED) as z:  # site bu ZIP'i sıkıştırmasız bekler
        for r in sorted(sayfalar.iterdir()):
            z.write(r, f"{ad}-{r.name}")
    return cikti, ""


def pdf_word(girdi: Path, k: Path, ad: str, seviye: str):
    cikti = k / "cikti.docx"
    kayit = komut("pdf2docx", "convert", girdi, cikti)
    if not cikti.exists():
        raise IsHatasi("Dönüştürülemedi. Dosya bozuk olabilir.")
    # Tek bir sorunlu sayfa bütün dosyayı yakmasın; ama eksik olduğu da söylensin
    return cikti, "Bazı sayfalar çevrilemedi, Word'de eksik olabilir." if "Ignore page" in kayit else ""


ARACLAR = {
    "office": (office_pdf, ".pdf", "application/pdf"),
    "sikistir": (sikistir, "-kucuk.pdf", "application/pdf"),
    "pdf-resim": (pdf_resim, "-sayfalar.zip", "application/zip"),
    "pdf-word": (pdf_word, ".docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
}

# ---------- İş sırası ----------
# Sunucuda bellek az: aynı anda tek iş çalışır. İşler bellektedir; sunucu yeniden başlarsa
# silinirler, site bunu 404'ten anlayıp dosyayı baştan yollar.
isler: dict[str, dict] = {}
_calisan = ThreadPoolExecutor(max_workers=1)


def _bekleyenler() -> list[str]:
    return [n for n, i in list(isler.items()) if i["durum"] in ("sirada", "isleniyor")]


def dolu_mu() -> bool:
    return len(_bekleyenler()) >= SIRA_EN_FAZLA


def ekle(arac: str, klasor: Path, girdi: Path, ad: str, seviye: str) -> str:
    no = secrets.token_urlsafe(16)
    isler[no] = {"durum": "sirada", "klasor": klasor, "ad": ad + ARACLAR[arac][1], "tur": ARACLAR[arac][2],
                 "hata": "", "uyari": "", "cikti": None, "zaman": time.time()}
    _calisan.submit(_yap, no, arac, girdi, ad, seviye)
    return no


def _yap(no: str, arac: str, girdi: Path, ad: str, seviye: str) -> None:
    i = isler.get(no)
    if not i:  # sırada beklerken vazgeçilmiş
        return
    i["durum"] = "isleniyor"
    try:
        i["cikti"], i["uyari"] = ARACLAR[arac][0](girdi, i["klasor"], ad, seviye)
        i["durum"] = "hazir"
    except Exception as e:
        if not isinstance(e, IsHatasi):
            traceback.print_exc()
        i["hata"] = str(e) if isinstance(e, IsHatasi) else "Dönüştürülemedi. Biraz sonra tekrar dene."
        i["durum"] = "hata"
    i["zaman"] = time.time()
    if no not in isler:  # çalışırken vazgeçilmiş
        shutil.rmtree(i["klasor"], ignore_errors=True)


def durum(no: str) -> dict | None:
    i = isler.get(no)
    if not i:
        return None
    i["zaman"] = time.time()
    bekleyen = _bekleyenler()
    return {"durum": i["durum"], "hata": i["hata"], "uyari": i["uyari"], "ad": i["ad"],
            "onunde": bekleyen.index(no) if no in bekleyen else 0}


def sil(no: str) -> None:
    i = isler.pop(no, None)
    if i and i["durum"] != "isleniyor":  # çalışan işin klasörünü _yap siler
        shutil.rmtree(i["klasor"], ignore_errors=True)


def supur() -> None:
    for no, i in list(isler.items()):
        if i["durum"] != "isleniyor" and time.time() - i["zaman"] > SAKLA:
            sil(no)


def kendini_dene() -> None:
    k = Path(tempfile.mkdtemp())
    yazi = k / "deneme.txt"
    yazi.write_text("Hemşirelik ağrı İĞNE şırınga\n" * 200, encoding="utf-8")
    pdf, _ = office_pdf(yazi, k, "deneme", "")
    assert pdf.read_bytes()[:4] == b"%PDF"
    assert sikistir(pdf, k, "deneme", "orta")[0].stat().st_size > 0
    with zipfile.ZipFile(pdf_resim(pdf, k, "deneme", "")[0]) as z:
        assert len(z.namelist()) > 1 and z.read(z.namelist()[0])[:2] == b"\xff\xd8"
    word, uyari = pdf_word(pdf, k, "deneme", "")
    with zipfile.ZipFile(word) as z:
        assert "ırınga" in z.read("word/document.xml").decode() and not uyari
    resimli, r = k / "resimli.pdf", Path(tempfile.mkdtemp())
    komut("python", "-c", "import os, sys, pymupdf; d = pymupdf.open(); "
          "p = pymupdf.Pixmap(pymupdf.csRGB, 2000, 2000, os.urandom(2000 * 2000 * 3), False); "
          "d.new_page().insert_image((50, 50, 350, 350), pixmap=p); "
          "s = pymupdf.Pixmap(pymupdf.csRGB, 500, 500, os.urandom(500 * 500 * 4), True); "
          "d[0].insert_image((50, 400, 200, 550), pixmap=s); d.save(sys.argv[1])", resimli)
    assert "atlandı" not in komut("python", PDF_ISLEM, "sikistir", resimli, r / "x.pdf", *SEVIYELER["orta"])
    kayitlar = komut("python", "-c", "import sys, pymupdf; d = pymupdf.open(sys.argv[1]); "
                     "print(*(d.xref_object(r[0], compressed=True) for r in d.get_page_images(0)), sep='\\n')", r / "x.pdf")
    assert kayitlar.count("/DCTDecode") == 2 and "/SMask" in kayitlar and "null" not in kayitlar, kayitlar
    boylar = [sikistir(resimli, r, "r", s)[0].stat().st_size for s in ("dusuk", "orta", "yuksek")]
    assert resimli.stat().st_size > boylar[0] > boylar[1] > boylar[2], boylar
    shutil.rmtree(r)
    kilitli = k / "kilitli.pdf"
    komut("python", "-c", "import sys, pymupdf; pymupdf.open(sys.argv[1]).save(sys.argv[2], "
          "encryption=pymupdf.PDF_ENCRYPT_AES_256, user_pw='b', owner_pw='a')", pdf, kilitli)
    bozuk = k / "bozuk.pdf"
    bozuk.write_bytes(b"%PDF-1.4\nbozuk")
    for dosya, beklenen in ((kilitli, "şifreli"), (bozuk, "bozuk")):
        for arac in (sikistir, pdf_resim, pdf_word):
            shutil.rmtree(k / "sayfalar", ignore_errors=True)
            (k / "cikti.docx").unlink(missing_ok=True)
            try:
                arac(dosya, k, "x", "orta")
            except IsHatasi as e:
                assert beklenen in str(e), e
            else:
                raise AssertionError(f"{arac.__name__}: {dosya.name} hata vermeliydi")
    klasor = Path(tempfile.mkdtemp())
    no = ekle("sikistir", klasor, shutil.copy(pdf, klasor / "girdi.pdf"), "deneme", "orta")
    while durum(no)["durum"] in ("sirada", "isleniyor"):
        time.sleep(0.2)
    assert durum(no)["durum"] == "hazir" and durum(no)["ad"] == "deneme-kucuk.pdf"
    sil(no)
    assert durum(no) is None and not klasor.exists()
    shutil.rmtree(k)
    print("Bütün araçlar çalışıyor.")


if __name__ == "__main__":
    kendini_dene()
