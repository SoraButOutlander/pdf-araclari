"""PDF sıkıştırma ve resme çevirme. donustur.py ayrı işlem olarak çalıştırır (bellek iş bitince geri verilir):

  python pdf_islem.py sikistir girdi.pdf cikti.pdf 1750 70   (resmin uzun kenarı en fazla kaç piksel, JPEG kalitesi)
  python pdf_islem.py resim girdi.pdf klasor
"""

import sys

import pymupdf


def resmi_kucult(d, xref: int, kenar: int, kalite: int) -> None:
    eski = len(d.xref_stream_raw(xref))
    # Küçük resimlerde kazanç yok; Mask/Matte saydamlığını JPEG bozar, OC gizli katmandır
    if eski < 10_000 or d.xref_get_key(xref, "Mask")[0] != "null" or d.xref_get_key(xref, "OC")[0] != "null":
        return
    maske = d.xref_get_key(xref, "SMask")
    if maske[0] == "xref" and d.xref_get_key(int(maske[1].split()[0]), "Matte")[0] != "null":
        return
    p = pymupdf.Pixmap(d, xref)
    if not p.colorspace or d.xref_get_key(xref, "BitsPerComponent")[1] == "1":  # maske veya siyah beyaz tarama
        return
    gri = p.colorspace.name == "DeviceGray"
    if p.alpha or p.colorspace.name not in ("DeviceGray", "DeviceRGB"):
        p = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.Pixmap(p, 0) if p.alpha else p)
    oran = kenar / max(p.width, p.height)
    if oran < 1:
        p = pymupdf.Pixmap(p, max(1, round(p.width * oran)), max(1, round(p.height * oran)), None)
    yeni = p.tobytes("jpeg", jpg_quality=kalite)
    if len(yeni) > eski * 0.9:
        return
    # Kayıt baştan yazılır: eski anahtara "null" vermek yetmiyor, Windows'un okuyucusu o resmi göstermiyor
    d.update_object(xref, f"<</Type/XObject/Subtype/Image/Width {p.width}/Height {p.height}/BitsPerComponent 8"
                          f"/ColorSpace/{'DeviceGray' if gri else 'DeviceRGB'}"
                          f"{'/SMask ' + maske[1] if maske[0] == 'xref' else ''}>>")
    d.update_stream(xref, yeni, compress=False)
    d.xref_set_key(xref, "Filter", "/DCTDecode")

def main() -> None:
    is_adi, girdi, cikti, *ayar = sys.argv[1:]
    d = pymupdf.open(girdi)
    if d.needs_pass:
        sys.exit("SIFRELI")
    if not d.page_count:
        sys.exit("Sayfa yok")
    if is_adi == "sikistir":
        # Sadece resimler küçültülür. Sayfaları yeniden çizen Ghostscript, ücretsiz sunucuda 2,5 MB'lık
        # bir PDF'i 8 dakikada bitiremiyordu; PyMuPDF'in rewrite_images'ı ise bazı dosyalarda çöküyor.
        for xref in {r[0] for s in range(d.page_count) for r in d.get_page_images(s)}:
            try:
                resmi_kucult(d, xref, *map(int, ayar))
            except Exception as e:  # bir resim işlenemezse olduğu gibi kalsın
                print("Resim atlandı:", xref, e)
        d.save(cikti, garbage=3, deflate=True, use_objstms=1)
    else:
        for n, sayfa in enumerate(d, 1):
            sayfa.get_pixmap(dpi=150).save(f"{cikti}/sayfa-{n:03}.jpg", jpg_quality=85)


main()