FROM python:3.12-slim

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    HOME=/tmp

# LibreOffice (Word/PowerPoint/Excel -> PDF), Ghostscript (sıkıştırma),
# ve Office dosyalarının düzgün görünmesi için Calibri/Cambria/Arial uyumlu yazı tipleri.
RUN apt-get update && apt-get install -y --no-install-recommends \
        libreoffice-writer libreoffice-impress libreoffice-calc \
        ghostscript \
        fonts-liberation fonts-crosextra-carlito fonts-crosextra-caladea fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app.py donustur.py ./
# Her aracı gerçek dosyayla dener; biri bozuksa kurulum durur, eski sürüm yayında kalır.
RUN python donustur.py && python -c "import app"

# Render PORT değişkenini kendisi verir; yerelde 8000 kullanılır.
# --no-access-log: kimin hangi isteği attığı (IP adresleri) kayda geçmesin.
CMD uvicorn app:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1 --no-access-log
