"use strict";

const API = ((window.APP_CONFIG && window.APP_CONFIG.API_URL) || "").replace(/\/+$/, "");
const $ = (s) => document.querySelector(s);

const ARACLAR = {
  office: {
    baslik: "Word / PowerPoint / Excel → PDF",
    aciklama: "docx, doc, pptx, ppt, xlsx, xls, odt, rtf, txt dosyalarını PDF'e çevirir.",
    kabul: ".doc,.docx,.odt,.rtf,.txt,.ppt,.pptx,.pps,.ppsx,.odp,.xls,.xlsx,.ods,.csv",
    coklu: false, sunucu: true, buton: "PDF'e çevir",
  },
  sikistir: {
    baslik: "PDF Sıkıştır",
    aciklama: "PDF'in boyutunu küçültür. Özellikle resimli/taranmış dosyalarda çok işe yarar.",
    kabul: ".pdf,application/pdf", coklu: false, sunucu: true, buton: "Sıkıştır", seviye: true,
  },
  birlestir: {
    baslik: "PDF Birleştir",
    aciklama: "En az 2 PDF seçin. Sırayı oklarla değiştirebilirsiniz. İşlem telefonunuzda yapılır.",
    kabul: ".pdf,application/pdf", coklu: true, sunucu: false, buton: "Birleştir", enAz: 2,
  },
  "resim-pdf": {
    baslik: "Resim → PDF",
    aciklama: "Fotoğrafları (JPG, PNG, HEIC…) her biri bir sayfa olacak şekilde A4 PDF yapar. İşlem telefonunuzda yapılır.",
    kabul: "image/*", coklu: true, sunucu: false, buton: "PDF oluştur",
  },
  "pdf-resim": {
    baslik: "PDF → Resim",
    aciklama: "Her sayfayı JPG resme çevirir ve hepsini tek ZIP dosyası olarak verir.",
    kabul: ".pdf,application/pdf", coklu: false, sunucu: true, buton: "Resimlere çevir",
  },
};

let aktif = null;       // seçili aracın anahtarı
let dosyalar = [];      // seçilen dosyalar
let sonucUrl = null;    // indirme bağlantısı
let sonucDosya = null;  // paylaşım için File
let calisiyor = false;

// ---------- Yardımcılar ----------
const bekle = (ms) => new Promise((r) => setTimeout(r, ms));
function boyutYaz(b) {
  if (b < 1024) return b + " B";
  if (b < 1024 * 1024) return (b / 1024).toFixed(0) + " KB";
  return (b / 1024 / 1024).toFixed(1).replace(".", ",") + " MB";
}
function goster(el, metin) { el.hidden = false; if (metin !== undefined) el.textContent = metin; }
function gizle(...els) { els.forEach((e) => (e.hidden = true)); }

// ---------- Sunucu durumu ve uyandırma ----------
let sunucuBilgi = null;
let uyandirmaSozu = null;
let sonGorulme = 0;

const DURUM_KEDILERI = {
  bilinmiyor: "img/kedi-kontrol.webp",   // "Sunucu kontrol ediliyor"
  uyaniyor: "img/kedi-uyaniyor.webp",    // "Sunucu uyanıyor"
  hazir: "img/kedi-hazir.webp",          // "Sunucu hazır"
};
// Resimler önceden yüklensin ki durum değişince kedi anında görünsün.
Object.values(DURUM_KEDILERI).forEach((src) => { new Image().src = src; });

function durumYaz(d, metin) {
  $("#durum").dataset.d = d;
  $("#durum-yazi").textContent = metin;
  if (DURUM_KEDILERI[d]) $("#durum-kedi").src = DURUM_KEDILERI[d];
}

async function ping(zamanAsimi) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), zamanAsimi);
  try {
    const r = await fetch(API + "/saglik", { signal: c.signal, cache: "no-store" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}

// Sunucu uyuyorsa ilk istek onu uyandırır (~1 dk). Biz de hazır olana kadar tekrar deneriz.
function sunucuyuUyandir() {
  if (Date.now() - sonGorulme < 5 * 60 * 1000 && sunucuBilgi) return Promise.resolve(sunucuBilgi);
  if (uyandirmaSozu) return uyandirmaSozu;
  uyandirmaSozu = (async () => {
    const basla = Date.now();
    let ilk = true;
    while (Date.now() - basla < 180000) {
      try {
        const bilgi = await ping(ilk ? 6000 : 30000);
        sunucuBilgi = bilgi; sonGorulme = Date.now();
        durumYaz("hazir", "Sunucu hazır");
        return bilgi;
      } catch (e) {
        if (ilk) durumYaz("uyaniyor", "Sunucu uyanıyor (~1 dk)"); //  : "1" ile "dk" ayrı satıra düşmesin
        ilk = false;
        await bekle(2500);
      }
    }
    durumYaz("hata", "Sunucuya ulaşılamadı");
    throw new Error("Sunucuya ulaşılamadı. İnternet bağlantınızı kontrol edip tekrar deneyin.");
  })().finally(() => { uyandirmaSozu = null; });
  return uyandirmaSozu;
}

function erisimKodu(sor) {
  let kod = localStorage.getItem("erisimKodu") || "";
  if ((!kod || sor) && sunucuBilgi && sunucuBilgi.kod_gerekli) {
    kod = (prompt(sor ? "Erişim kodu hatalı. Lütfen tekrar girin:" : "Erişim kodunu girin (sınıf grubunda paylaşılan kod):") || "").trim();
    if (kod) localStorage.setItem("erisimKodu", kod);
  }
  return kod;
}

function dosyaAdiBul(yanit, yedek) {
  const cd = yanit.headers.get("Content-Disposition") || "";
  const m = cd.match(/filename\*=UTF-8''([^;]+)/i);
  if (m) { try { return decodeURIComponent(m[1]); } catch (e) { /* yedeğe düş */ } }
  const m2 = cd.match(/filename="?([^";]+)"?/i);
  return m2 ? m2[1] : yedek;
}

async function sunucuyaGonder(yol, dosya, ekAlanlar, yedekAd) {
  await sunucuyuUyandir();
  if (sunucuBilgi && dosya.size > sunucuBilgi.max_mb * 1024 * 1024) {
    throw new Error(`Dosya ${sunucuBilgi.max_mb} MB'tan büyük olamaz.`);
  }
  for (let deneme = 0; deneme < 3; deneme++) {
    const form = new FormData();
    form.append("dosya", dosya, dosya.name);
    Object.entries(ekAlanlar || {}).forEach(([k, v]) => form.append(k, v));
    let yanit;
    try {
      yanit = await fetch(API + yol, { method: "POST", body: form, headers: { "X-Erisim-Kodu": erisimKodu(deneme > 0 && sonHata401) } });
    } catch (e) {
      // Bağlantı koptu: sunucu tam o anda uyumuş olabilir; uyandırıp bir kez daha dene.
      sunucuBilgi = null;
      await sunucuyuUyandir();
      continue;
    }
    sonHata401 = yanit.status === 401;
    if (yanit.status === 401) { localStorage.removeItem("erisimKodu"); continue; }
    if (yanit.status === 502 || yanit.status === 503) { sunucuBilgi = null; await bekle(3000); await sunucuyuUyandir(); continue; }
    if (!yanit.ok) {
      let mesaj = "Bir hata oluştu (" + yanit.status + ").";
      try { const j = await yanit.json(); if (j.detail) mesaj = j.detail; } catch (e) { /* mesaj aynı kalır */ }
      throw new Error(mesaj);
    }
    sonGorulme = Date.now();
    return { blob: await yanit.blob(), ad: dosyaAdiBul(yanit, yedekAd), yanit };
  }
  throw new Error(sonHata401 ? "Erişim kodu hatalı." : "Sunucu yanıt vermedi. Biraz sonra tekrar deneyin.");
}
let sonHata401 = false;

// ---------- Tarayıcıda yapılan işlemler (pdf-lib) ----------
async function pdfleriBirlestir(liste) {
  const { PDFDocument } = window.PDFLib;
  const cikti = await PDFDocument.create();
  for (const f of liste) {
    let kaynak;
    try { kaynak = await PDFDocument.load(await f.arrayBuffer(), { ignoreEncryption: true }); }
    catch (e) { throw new Error(`"${f.name}" açılamadı. Dosya bozuk veya şifreli olabilir.`); }
    const sayfalar = await cikti.copyPages(kaynak, kaynak.getPageIndices());
    sayfalar.forEach((s) => cikti.addPage(s));
  }
  return new Blob([await cikti.save()], { type: "application/pdf" });
}

async function resmiJpegYap(dosya) {
  const url = URL.createObjectURL(dosya);
  try {
    const img = await new Promise((tamam, hata) => {
      const i = new Image();
      i.onload = () => tamam(i);
      i.onerror = () => hata(new Error(`"${dosya.name}" okunamadı. Bu resim türü bu cihazda desteklenmiyor olabilir.`));
      i.src = url;
    });
    const enFazla = 2480; // A4 için 300 dpi civarı
    const oran = Math.min(1, enFazla / Math.max(img.naturalWidth, img.naturalHeight));
    const g = Math.max(1, Math.round(img.naturalWidth * oran));
    const y = Math.max(1, Math.round(img.naturalHeight * oran));
    const tuval = document.createElement("canvas");
    tuval.width = g; tuval.height = y;
    const ctx = tuval.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, g, y);
    ctx.drawImage(img, 0, 0, g, y);
    const blob = await new Promise((r) => tuval.toBlob(r, "image/jpeg", 0.88));
    return { bayt: await blob.arrayBuffer(), g, y };
  } finally { URL.revokeObjectURL(url); }
}

async function resimlerdenPdf(liste) {
  const { PDFDocument } = window.PDFLib;
  const pdf = await PDFDocument.create();
  const A4 = [595.28, 841.89], kenar = 24;
  for (let i = 0; i < liste.length; i++) {
    ilerlemeYaz(`Resim hazırlanıyor (${i + 1}/${liste.length})…`);
    const { bayt, g, y } = await resmiJpegYap(liste[i]);
    const resim = await pdf.embedJpg(bayt);
    const [sg, sy] = g > y ? [A4[1], A4[0]] : A4; // yatay resim → yatay sayfa
    const olcek = Math.min((sg - 2 * kenar) / g, (sy - 2 * kenar) / y);
    const w = g * olcek, h = y * olcek;
    pdf.addPage([sg, sy]).drawImage(resim, { x: (sg - w) / 2, y: (sy - h) / 2, width: w, height: h });
  }
  return new Blob([await pdf.save()], { type: "application/pdf" });
}

// ---------- Arayüz ----------
function aracAc(anahtar, gecmiseEkle = true) {
  aktif = anahtar;
  const a = ARACLAR[anahtar];
  dosyalar = [];
  sonucuTemizle();
  $("#arac-baslik").textContent = a.baslik;
  // Araç sayfası, ana sayfadaki kartın rengini ve simgesini alsın
  $("#arac-sayfasi").dataset.arac = anahtar;
  const kartIkonu = document.querySelector(`.arac[data-arac="${anahtar}"] i`);
  $("#arac-ikon").textContent = kartIkonu ? kartIkonu.textContent : "";
  $("#arac-aciklama").textContent = a.aciklama;
  const girdi = $("#dosya-girdi");
  girdi.accept = a.kabul;
  girdi.multiple = a.coklu;
  girdi.value = "";
  $("#birak-yazi").textContent = a.coklu ? "Dosyaları seç" : "Dosya seç";
  $("#baslat").textContent = a.buton;
  $("#seviye").hidden = !a.seviye;
  $("#ana-sayfa").hidden = true;
  $("#oneri-sayfasi").hidden = true;
  $("#arac-sayfasi").hidden = false;
  listeCiz();
  window.scrollTo(0, 0);
  if (a.sunucu) sunucuyuUyandir().catch(() => {}); // kullanıcı dosya seçerken sunucu ısınsın
  if (gecmiseEkle) history.pushState({ arac: anahtar }, "", "#" + anahtar);
}

function anaSayfayaDon() {
  aktif = null;
  $("#arac-sayfasi").hidden = true;
  $("#oneri-sayfasi").hidden = true;
  $("#ana-sayfa").hidden = false;
}

// ---------- Geri bildirim (öneri / şikayet) ----------
function oneriAc(gecmiseEkle = true) {
  aktif = null;
  $("#ana-sayfa").hidden = true;
  $("#arac-sayfasi").hidden = true;
  $("#oneri-sayfasi").hidden = false;
  gizle($("#oneri-tamam"), $("#oneri-hata"), $("#oneri-ilerleme"));
  window.scrollTo(0, 0);
  sunucuyuUyandir().catch(() => {});
  if (gecmiseEkle) history.pushState({ arac: "oneri" }, "", "#oneri");
}

function oneriSayacGuncelle() {
  const n = $("#oneri-metin").value.trim().length;
  $("#oneri-sayac").textContent = $("#oneri-metin").value.length;
  $("#oneri-gonder").disabled = n < 3;
}

async function oneriGonder(e) {
  e.preventDefault();
  const metin = $("#oneri-metin").value.trim();
  if (metin.length < 3) return;
  const btn = $("#oneri-gonder");
  btn.disabled = true;
  gizle($("#oneri-tamam"), $("#oneri-hata"));
  goster($("#oneri-ilerleme"), sunucuBilgi ? "Gönderiliyor…" : "Sunucu uyandırılıyor, ilk seferde 1 dakika kadar sürebilir…");
  try {
    await sunucuyuUyandir();
    goster($("#oneri-ilerleme"), "Gönderiliyor…");
    const govde = JSON.stringify({
      tur: "geri_bildirim",
      mesaj: metin,
      web: $("#oneri-web").value,
    });
    let yanit;
    for (let deneme = 0; deneme < 2; deneme++) {
      yanit = await fetch(API + "/geri-bildirim", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Erisim-Kodu": erisimKodu(deneme > 0) },
        body: govde,
      });
      if (yanit.status !== 401) break;
      localStorage.removeItem("erisimKodu");
    }
    if (!yanit.ok) {
      let mesaj = "Mesaj gönderilemedi (" + yanit.status + ").";
      try { const j = await yanit.json(); if (j.detail) mesaj = typeof j.detail === "string" ? j.detail : mesaj; } catch (x) { /* aynı kalır */ }
      throw new Error(mesaj);
    }
    $("#oneri-metin").value = "";
    goster($("#oneri-tamam"));
  } catch (err) {
    goster($("#oneri-hata"), err.message || "Mesaj gönderilemedi.");
  } finally {
    gizle($("#oneri-ilerleme"));
    oneriSayacGuncelle();
  }
}

function dosyaEkle(yeni) {
  const a = ARACLAR[aktif];
  const liste = Array.from(yeni);
  if (!liste.length) return;
  dosyalar = a.coklu ? dosyalar.concat(liste) : [liste[0]];
  sonucuTemizle();
  listeCiz();
}

function listeCiz() {
  const ul = $("#liste");
  ul.innerHTML = "";
  const a = ARACLAR[aktif];
  dosyalar.forEach((f, i) => {
    const li = document.createElement("li");
    const ad = document.createElement("span"); ad.className = "ad"; ad.textContent = f.name;
    const bo = document.createElement("span"); bo.className = "boyut"; bo.textContent = boyutYaz(f.size);
    li.append(ad, bo);
    if (a.coklu && dosyalar.length > 1) {
      li.append(kucukButon("↑", "Yukarı taşı", i === 0, () => tasi(i, -1)));
      li.append(kucukButon("↓", "Aşağı taşı", i === dosyalar.length - 1, () => tasi(i, 1)));
    }
    li.append(kucukButon("✕", "Kaldır", false, () => { dosyalar.splice(i, 1); sonucuTemizle(); listeCiz(); }));
    ul.append(li);
  });
  $("#baslat").disabled = calisiyor || dosyalar.length < (a.enAz || 1);
}

function kucukButon(metin, etiket, pasif, fn) {
  const b = document.createElement("button");
  b.className = "kucuk-btn"; b.textContent = metin; b.setAttribute("aria-label", etiket); b.disabled = pasif;
  b.addEventListener("click", fn);
  return b;
}

function tasi(i, yon) {
  const j = i + yon;
  [dosyalar[i], dosyalar[j]] = [dosyalar[j], dosyalar[i]];
  sonucuTemizle(); listeCiz();
}

function ilerlemeYaz(metin) { goster($("#ilerleme"), metin); }

function sonucuTemizle() {
  if (sonucUrl) URL.revokeObjectURL(sonucUrl);
  sonucUrl = null; sonucDosya = null;
  gizle($("#sonuc"), $("#hata"), $("#ilerleme"));
}

function sonucGoster(blob, ad, aciklama) {
  sonucUrl = URL.createObjectURL(blob);
  sonucDosya = new File([blob], ad, { type: blob.type });
  const indir = $("#indir");
  indir.href = sonucUrl;
  indir.download = ad;
  $("#sonuc-yazi").textContent = aciklama || `Hazır: ${ad} (${boyutYaz(blob.size)})`;
  const paylasilabilir = navigator.canShare && navigator.canShare({ files: [sonucDosya] });
  $("#paylas").hidden = !paylasilabilir;
  goster($("#sonuc"));
}

// Kartların üzerindeki renkli ışık fareyi takip etsin
document.querySelectorAll(".arac").forEach((kart) => {
  kart.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse") return;
    const k = kart.getBoundingClientRect();
    kart.style.setProperty("--mx", (e.clientX - k.left) + "px");
    kart.style.setProperty("--my", (e.clientY - k.top) + "px");
  });
});


async function baslat() {
  if (calisiyor || !aktif) return;
  calisiyor = true;
  $("#baslat").disabled = true;
  sonucuTemizle();
  const a = ARACLAR[aktif];
  try {
    if (a.sunucu) {
      ilerlemeYaz(sunucuBilgi ? "Yükleniyor ve dönüştürülüyor…" : "Sunucu uyandırılıyor, bu ilk seferde 1 dakika kadar sürebilir…");
      const dosya = dosyalar[0];
      const temelAd = dosya.name.replace(/\.[^.]+$/, "");
      if (aktif === "office") {
        await sunucuyuUyandir(); ilerlemeYaz("Yükleniyor ve PDF'e çevriliyor…");
        const r = await sunucuyaGonder("/office-pdf", dosya, {}, temelAd + ".pdf");
        sonucGoster(r.blob, r.ad);
      } else if (aktif === "sikistir") {
        const seviye = document.querySelector('input[name="seviye"]:checked').value;
        await sunucuyuUyandir(); ilerlemeYaz("Yükleniyor ve sıkıştırılıyor…");
        const r = await sunucuyaGonder("/sikistir", dosya, { seviye }, temelAd + "-kucuk.pdf");
        const eski = +r.yanit.headers.get("X-Eski-Boyut") || dosya.size;
        const yeni = r.blob.size;
        const yuzde = Math.round((1 - yeni / eski) * 100);
        const metin = yuzde > 0
          ? `${boyutYaz(eski)} → ${boyutYaz(yeni)} (%${yuzde} küçüldü)`
          : `Bu dosya zaten sıkıştırılmış; daha fazla küçültülemedi (${boyutYaz(eski)}).`;
        sonucGoster(r.blob, r.ad, metin);
      } else if (aktif === "pdf-resim") {
        await sunucuyuUyandir(); ilerlemeYaz("Yükleniyor ve sayfalar resme çevriliyor…");
        const r = await sunucuyaGonder("/pdf-resim", dosya, {}, temelAd + "-sayfalar.zip");
        sonucGoster(r.blob, r.ad, `Hazır: ${r.ad} (${boyutYaz(r.blob.size)}). ZIP'i açınca her sayfa ayrı JPG olarak çıkar.`);
      }
    } else {
      if (!window.PDFLib) throw new Error("Gerekli bileşen yüklenemedi. Sayfayı yenileyip tekrar deneyin.");
      if (aktif === "birlestir") {
        ilerlemeYaz("PDF'ler birleştiriliyor…");
        const blob = await pdfleriBirlestir(dosyalar);
        sonucGoster(blob, "birlestirilmis.pdf");
      } else if (aktif === "resim-pdf") {
        const blob = await resimlerdenPdf(dosyalar);
        sonucGoster(blob, "resimler.pdf", `Hazır: ${dosyalar.length} sayfalık PDF (${boyutYaz(blob.size)})`);
      }
    }
  } catch (e) {
    goster($("#hata"), e.message || "Bir hata oluştu.");
  } finally {
    gizle($("#ilerleme"));
    calisiyor = false;
    listeCiz();
  }
}

// ---------- Olaylar ----------
document.querySelectorAll(".arac").forEach((b) => b.addEventListener("click", () => aracAc(b.dataset.arac)));
document.querySelectorAll(".geri").forEach((b) => b.addEventListener("click", () => {
  if (history.state && history.state.arac) history.back();
  else { history.replaceState(null, "", location.pathname); anaSayfayaDon(); }
}));
window.addEventListener("popstate", () => {
  const a = location.hash.slice(1);
  if (ARACLAR[a]) aracAc(a, false);
  else if (a === "oneri") oneriAc(false);
  else anaSayfayaDon();
});
$("#oneri-ac").addEventListener("click", (e) => { e.preventDefault(); oneriAc(); });
$("#oneri-metin").addEventListener("input", oneriSayacGuncelle);
$("#oneri-form").addEventListener("submit", oneriGonder);
$("#dosya-girdi").addEventListener("change", (e) => { dosyaEkle(e.target.files); e.target.value = ""; });
const birak = $("#birak");
["dragenter", "dragover"].forEach((t) => birak.addEventListener(t, (e) => { e.preventDefault(); birak.classList.add("uzerinde"); }));
["dragleave", "drop"].forEach((t) => birak.addEventListener(t, () => birak.classList.remove("uzerinde")));
birak.addEventListener("drop", (e) => { e.preventDefault(); dosyaEkle(e.dataTransfer.files); });
$("#baslat").addEventListener("click", baslat);
$("#paylas").addEventListener("click", async () => {
  try { await navigator.share({ files: [sonucDosya], title: sonucDosya.name }); }
  catch (e) { /* kullanıcı paylaşımı iptal etti */ }
});

// Sayfa açılır açılmaz sunucuyu uyandırmaya başla: kullanıcı dosya seçene kadar büyük ihtimalle hazır olur.
if (API) sunucuyuUyandir().catch(() => {});
else durumYaz("hata", "Sunucu adresi ayarlanmamış");

if (location.hash && ARACLAR[location.hash.slice(1)]) aracAc(location.hash.slice(1), false);
else if (location.hash === "#oneri") oneriAc(false);

if ("serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
