"""PDF sıkıştırma ve resme çevirme. donustur.py ayrı işlem olarak çalıştırır (bellek iş bitince geri verilir):

  python pdf_islem.py sikistir girdi.pdf cikti.pdf 150 75
  python pdf_islem.py resim girdi.pdf klasor
"""

import sys

import pymupdf

is_adi, girdi, cikti, *ayar = sys.argv[1:]
d = pymupdf.open(girdi)
if d.needs_pass:
    sys.exit("SIFRELI")
if not d.page_count:
    sys.exit("Sayfa yok")

if is_adi == "sikistir":
    # Sadece resimler küçültülür. Sayfaları yeniden çizen Ghostscript, ücretsiz sunucuda
    # 2,5 MB'lık bir PDF'i 8 dakikada bitiremiyordu.
    dpi, kalite = map(int, ayar)
    d.rewrite_images(dpi_threshold=dpi + 30, dpi_target=dpi, quality=kalite)
    d.save(cikti, garbage=3, deflate=True, use_objstms=1)
else:
    for n, sayfa in enumerate(d, 1):
        sayfa.get_pixmap(dpi=150).save(f"{cikti}/sayfa-{n:03}.jpg", jpg_quality=85)
