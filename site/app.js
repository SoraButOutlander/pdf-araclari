"use strict";

const API = ((window.APP_CONFIG && window.APP_CONFIG.API_URL) || "").replace(/\/+$/, "");
const $ = (s) => document.querySelector(s);

// ---------- Balondaki yazılar (panelden düzenlenir) ----------
// Saatte bir sırayla değişir; saat herkeste aynı olduğu için herkes aynı anda aynısını görür.
function yaziSec() {
  const s = document.querySelectorAll("#yazilar .siir");
  const n = Math.floor(Date.now() / 3600000) % (s.length || 1);
  s.forEach((p, i) => { p.hidden = i !== n; });
}
function yazilariCiz(liste) {
  $("#yazilar").replaceChildren(...liste.filter((y) => typeof y === "string").map((y) => {
    const p = document.createElement("p"); p.className = "not siir"; p.textContent = y; return p;
  }));
  yaziSec();
}
// Baştaki başlık da panelden değişir; sunucu cevap verene kadar en son bilineni göster
function basligiYaz(b) { if (typeof b === "string" && b) $("#site-baslik").textContent = b; }
basligiYaz(localStorage.getItem("baslik"));
yaziSec(); // index.html'deki yedekler
try { const y = JSON.parse(localStorage.getItem("yazilar")); if (Array.isArray(y)) yazilariCiz(y); } catch (e) { /* yedekler kalır */ }

// sunucu: true olanların anahtarı, sunucudaki aracın adıyla aynıdır (donustur.py)
const ARACLAR = {
  office: {
    baslik: "Word / PowerPoint / Excel → PDF",
    aciklama: "Word, PowerPoint, Excel, odt, rtf ve txt dosyalarını PDF'e çevirir. Birden fazla dosya seçebilirsiniz.",
    kabul: ".doc,.docx,.odt,.rtf,.txt,.ppt,.pptx,.pps,.ppsx,.odp,.xls,.xlsx,.ods,.csv",
    coklu: true, sunucu: true, buton: "PDF'e çevir", fiil: "PDF'e çevriliyor",
  },
  "pdf-word": {
    baslik: "PDF → Word",
    aciklama: "PDF'i düzenlenebilir Word dosyasına çevirir. Karışık sayfalarda düzen biraz kayabilir. Taranmış PDF'lerde yazılar resim olarak kalır. Birden fazla PDF seçebilirsiniz.",
    kabul: ".pdf,application/pdf", coklu: true, sunucu: true, buton: "Word'e çevir",
    fiil: "Word'e çevriliyor",
  },
  sikistir: {
    baslik: "PDF Sıkıştır",
    aciklama: "PDF'lerin boyutunu küçültür. Özellikle resimli/taranmış dosyalarda çok işe yarar. Birden fazla dosya seçebilirsiniz.",
    kabul: ".pdf,application/pdf", coklu: true, sunucu: true, buton: "Sıkıştır", seviye: true,
    fiil: "Sıkıştırılıyor",
  },
  birlestir: {
    baslik: "PDF Birleştir",
    aciklama: "En az 2 PDF seçin. Sırayı oklarla değiştirebilirsiniz. İşlem telefonunuzda yapılır.",
    kabul: ".pdf,application/pdf", coklu: true, sirali: true, sunucu: false, buton: "Birleştir", enAz: 2,
  },
  "resim-pdf": {
    baslik: "Resim → PDF",
    aciklama: "Fotoğrafları (JPG, PNG, HEIC…) her biri bir sayfa olacak şekilde A4 PDF yapar. İşlem telefonunuzda yapılır.",
    kabul: "image/*", coklu: true, sirali: true, sunucu: false, buton: "PDF oluştur",
  },
  "pdf-resim": {
    baslik: "PDF → Resim",
    aciklama: "Her sayfayı JPG resme çevirir ve hepsini tek ZIP dosyası olarak verir. Birden fazla PDF seçebilirsiniz.",
    kabul: ".pdf,application/pdf", coklu: true, sunucu: true, buton: "Resimlere çevir",
    fiil: "Resme çevriliyor",
  },
};

let aktif = null;       // seçili aracın anahtarı
let dosyalar = [];      // seçilen dosyalar
let sonucUrl = null;    // indirme bağlantısı
let sonucDosyalar = []; // paylaşım için File listesi
let calisiyor = false;
let kosu = 0;           // her işin numarası; sayfadan çıkılınca artar, eski iş ekrana yazamaz
// Sunucuda işlenen her dosyanın durumu: File -> { durum, blob, ad, url, eski, hata }
const isler = new Map();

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
        bakimUygula(!!bilgi.bakim);
        if (Array.isArray(bilgi.linkler)) {
          localStorage.setItem("linkler", JSON.stringify(bilgi.linkler));
          linkleriCiz(bilgi.linkler);
        }
        if (typeof bilgi.baslik === "string") { localStorage.setItem("baslik", bilgi.baslik); basligiYaz(bilgi.baslik); }
        if (Array.isArray(bilgi.yazilar)) {
          localStorage.setItem("yazilar", JSON.stringify(bilgi.yazilar));
          yazilariCiz(bilgi.yazilar);
        }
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

// ---------- İndirme linkleri (panelden düzenlenir) ----------
function linkleriCiz(linkler) {
  $("#linkler").replaceChildren(...linkler.filter((l) => /^https?:\/\//i.test(l.adres)).map((l) => {
    const a = document.createElement("a");
    a.className = "balon"; a.href = l.adres;
    a.textContent = l.ad.replace(/^(\p{Extended_Pictographic}\uFE0F?\s*)+/u, "") || l.ad; // baştaki emoji düğmede görünmesin
    a.target = "_blank"; a.rel = "noopener noreferrer";
    logoEkle(a);
    return a;
  }));
}

// Bilinen sitelerin logosu adresine göre başa eklenir (logolar: simple-icons, CC0)
const LOGOLAR = [
  [/^https?:\/\/([^/]+\.)?proton\.me(\/|$)/i, '<svg width="16" height="16" viewBox="0 0 24 24" fill="#6d4aff" aria-hidden="true"><path d="M2.474 17.75V24h4.401v-5.979c0-.582.232-1.14.645-1.551a2.204 2.204 0 0 1 1.556-.643h4.513a7.955 7.955 0 0 0 5.612-2.318 7.907 7.907 0 0 0 2.325-5.595 7.91 7.91 0 0 0-2.325-5.596A7.958 7.958 0 0 0 13.587 0H2.474v7.812h4.401V4.129h6.416c.995 0 1.951.394 2.656 1.097.704.7 1.1 1.653 1.101 2.646a3.742 3.742 0 0 1-1.101 2.648 3.766 3.766 0 0 1-2.656 1.097H8.627a6.158 6.158 0 0 0-4.352 1.795 6.133 6.133 0 0 0-1.801 4.338Z"/></svg>'],
  [/^https?:\/\/([^/]+\.)?notion\.(site|so)(\/|$)/i, '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4.459 4.208c.746.606 1.026.56 2.428.466l13.215-.793c.28 0 .047-.28-.046-.326L17.86 1.968c-.42-.326-.981-.7-2.055-.607L3.01 2.295c-.466.046-.56.28-.374.466zm.793 3.08v13.904c0 .747.373 1.027 1.214.98l14.523-.84c.841-.046.935-.56.935-1.167V6.354c0-.606-.233-.933-.748-.887l-15.177.887c-.56.047-.747.327-.747.933zm14.337.745c.093.42 0 .84-.42.888l-.7.14v10.264c-.608.327-1.168.514-1.635.514-.748 0-.935-.234-1.495-.933l-4.577-7.186v6.952L12.21 19s0 .84-1.168.84l-3.222.186c-.093-.186 0-.653.327-.746l.84-.233V9.854L7.822 9.76c-.094-.42.14-1.026.793-1.073l3.456-.233 4.764 7.279v-6.44l-1.215-.139c-.093-.514.28-.887.747-.933zM1.936 1.035l13.31-.98c1.634-.14 2.055-.047 3.082.7l4.249 2.986c.7.513.934.653.934 1.213v16.378c0 1.026-.373 1.634-1.68 1.726l-15.458.934c-.98.047-1.448-.093-1.962-.747l-3.129-4.06c-.56-.747-.793-1.306-.793-1.96V2.667c0-.839.374-1.54 1.447-1.632z"/></svg>'],
];
function logoEkle(a) {
  const logo = LOGOLAR.find(([desen]) => desen.test(a.getAttribute("href")));
  if (logo) a.insertAdjacentHTML("afterbegin", logo[1]); // sabit SVG, dışarıdan veri değil
}
document.querySelectorAll("#linkler a").forEach(logoEkle); // sayfadaki yedek linkler

// ---------- Bakım modu ----------
// Yönetici panelden açar. Panelden giriş yapmış sekmede site açık kalır ki yenilikler denenebilsin;
// o sekmenin gerçekten yönetici olduğunu dönüştürme sırasında sunucu ayrıca kontrol eder.
function yoneticiBasliklari() {
  const k = sessionStorage.getItem("yoneticiKullanici"), s = sessionStorage.getItem("yoneticiSifre");
  return k && s ? { "X-Yonetici-Kullanici": encodeURIComponent(k), "X-Yonetici-Sifre": encodeURIComponent(s) } : null;
}

// Ziyaretçi sayısı: her cihaz günde bir kez sayılır, yönetici sayılmaz. Kim olduğu gönderilmez.
(() => {
  const bugun = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Istanbul" });
  if (!API || localStorage.getItem("ziyaret") === bugun || yoneticiBasliklari()) return;
  localStorage.setItem("ziyaret", bugun); // sunucu uyanırken sayfa yenilenirse iki kez sayılmasın
  const geriAl = () => localStorage.removeItem("ziyaret");
  fetch(API + "/ziyaret", { method: "POST", keepalive: true }).then((r) => { if (!r.ok) geriAl(); }, geriAl);
})();

function bakimUygula(acik) {
  // Son durum hatırlanır: sunucu uyurken gelen kişi de bakım ekranını hemen görsün
  if (acik) localStorage.setItem("bakim", "1"); else localStorage.removeItem("bakim");
  const yonetici = !!yoneticiBasliklari();
  $("#bakim-seridi").hidden = !(acik && yonetici);
  // Dönüştürme sürerken ekranı kapatma; biten dosyalar indirilebilsin
  if (acik && calisiyor) return;
  document.body.classList.toggle("bakimda", acik && !yonetici);
  if (acik && sunucuBilgi) durumYaz("bilinmiyor", "Bakımda");
}

async function bakimYenile() {
  const btn = $("#bakim-yenile");
  btn.disabled = true; btn.textContent = "Kontrol ediliyor…";
  sonGorulme = 0;
  try { await sunucuyuUyandir(); } catch (e) { /* durum yazısı hatayı gösterir */ }
  btn.disabled = false; btn.textContent = "Tekrar dene";
}

function erisimKodu(sor) {
  let kod = localStorage.getItem("erisimKodu") || "";
  if ((!kod || sor) && sunucuBilgi && sunucuBilgi.kod_gerekli) {
    kod = (prompt(sor ? "Erişim kodu hatalı. Lütfen tekrar girin:" : "Erişim kodunu girin (sınıf grubunda paylaşılan kod):") || "").trim();
    if (kod) localStorage.setItem("erisimKodu", kod);
  }
  return kod;
}

// ---------- Sunucuda dönüştürme ----------
// Dosya yüklenir, sunucu iş numarası verir; durum sorulur, bitince sonuç indirilir.
// Uzun bir istek açık tutulmadığı için ekran kapansa veya internet kopsa da iş yanmaz.
class IsKayboldu extends Error {}

async function isiGonder(arac, dosya, icerik, seviye) {
  let kodHatali = false;
  for (let deneme = 0; deneme < 4; deneme++) {
    await sunucuyuUyandir();
    if (dosya.size > sunucuBilgi.max_mb * 1024 * 1024) throw new Error(`Dosya ${sunucuBilgi.max_mb} MB'tan büyük olamaz.`);
    const form = new FormData();
    form.append("dosya", icerik, dosya.name);
    form.append("seviye", seviye);
    let yanit;
    try {
      yanit = await fetch(`${API}/is/${arac}`, { method: "POST", body: form, headers: {
        "X-Erisim-Kodu": erisimKodu(kodHatali), ...(sunucuBilgi.bakim ? yoneticiBasliklari() : null),
      } });
    } catch (e) { yanit = null; }
    if (!yanit || yanit.status === 502 || yanit.status === 503) { // sunucu o anda uyumuş olabilir
      sunucuBilgi = null;
      await bekle(3000);
      continue;
    }
    if (yanit.status === 423) { // biz buradayken bakım başlamış
      sunucuBilgi.bakim = true;
      bakimUygula(true);
      throw new Error("Sitede şu an bakım var. Biraz sonra tekrar deneyin.");
    }
    kodHatali = yanit.status === 401;
    if (kodHatali) { localStorage.removeItem("erisimKodu"); continue; }
    const j = await yanit.json().catch(() => ({}));
    if (yanit.ok && j.no) return j.no;
    throw new Error(typeof j.detail === "string" ? j.detail : `Bir hata oluştu (${yanit.status}).`);
  }
  const hata = new Error(kodHatali ? "Erişim kodu hatalı." : "Sunucu yanıt vermedi. Biraz sonra tekrar deneyin.");
  hata.kodHatali = kodHatali;
  throw hata;
}

// İşin adresinden okur; bağlantı koparsa bir süre dener, sunucu işi unuttuysa IsKayboldu atar.
async function istenOku(adres, oku) {
  for (let hata = 0; hata < 40; hata++) {
    try {
      const yanit = await fetch(adres, { cache: "no-store" });
      if (yanit.status === 404) throw new IsKayboldu();
      if (yanit.ok) { const sonuc = await oku(yanit); sonGorulme = Date.now(); return sonuc; }
    } catch (e) { if (e instanceof IsKayboldu) throw e; }
    await bekle(3000);
  }
  throw new Error("Bağlantı koptu. İnternetinizi kontrol edip tekrar deneyin.");
}

async function sunucudaIsle(arac, dosya, seviye, yaz, vazgecildi) {
  yaz("Yükleniyor");
  let icerik;
  // Baştan belleğe alınır: buluttaki veya sonradan silinen dosya, yükleme ortasında belirsiz hata vermesin
  try { icerik = new Blob([await dosya.arrayBuffer()], { type: dosya.type }); }
  catch (e) { throw new Error("Dosya okunamadı. Önce cihazınıza indirip oradan seçin."); }
  if (!icerik.size) throw new Error("Dosya boş.");
  for (let deneme = 0; deneme < 3; deneme++) {
    const adres = `${API}/is/${await isiGonder(arac, dosya, icerik, seviye)}`;
    const sil = () => fetch(adres, { method: "DELETE", keepalive: true }).catch(() => {});
    try {
      for (let tur = 0; !vazgecildi(); tur++) {
        const d = await istenOku(adres, (y) => y.json());
        if (d.durum === "hata") throw new Error(d.hata);
        if (d.durum === "hazir") return { blob: await istenOku(adres + "/dosya", (y) => y.blob()), ad: d.ad, uyari: d.uyari };
        yaz(d.durum === "sirada" ? `Sırada, önünde ${d.onunde} dosya var` : ARACLAR[arac].fiil);
        await bekle(tur < 5 ? 1000 : 2500);
      }
      return null;
    } catch (e) {
      if (!(e instanceof IsKayboldu)) throw e; // sunucu yeniden başlamış: dosya baştan yollanır
      sunucuBilgi = null;
      yaz("Yeniden yükleniyor");
    } finally { sil(); }
  }
  throw new Error("Sunucu bu dosyayı bitiremedi. Daha az sayfalı bir dosyayla deneyin.");
}
// ---------- ZIP (birden çok sonucu tek dosyada indirmek için; sıkıştırmasız) ----------
const CRC_TABLO = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});
function crc32(bayt) {
  let c = 0xffffffff;
  for (let i = 0; i < bayt.length; i++) c = CRC_TABLO[(c ^ bayt[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// Aynı adlı dosyalar birbirinin üstüne yazılmasın: "odev.pdf", "odev (2).pdf"
function benzersizAd(ad, kullanilan) {
  const m = ad.match(/^(.*?)(\.[^.]+)?$/);
  let yeni = ad;
  for (let n = 2; kullanilan.has(yeni.toLowerCase()); n++) yeni = `${m[1]} (${n})${m[2] || ""}`;
  kullanilan.add(yeni.toLowerCase());
  return yeni;
}

async function zipYap(girdiler) {
  const parcalar = [], dizin = [], kullanilan = new Set();
  const z = new Date();
  const saat = (z.getHours() << 11) | (z.getMinutes() << 5) | (z.getSeconds() >> 1);
  const gun = ((z.getFullYear() - 1980) << 9) | ((z.getMonth() + 1) << 5) | z.getDate();
  let konum = 0, dizinBoyu = 0;
  for (const g of girdiler) {
    const ad = new TextEncoder().encode(benzersizAd(g.ad, kullanilan));
    const crc = crc32(new Uint8Array(await g.blob.arrayBuffer()));
    const ortak = new DataView(new ArrayBuffer(26)); // yerel ve dizin başlığının ortak alanları
    [20, 0x0800, 0, saat, gun].forEach((v, i) => ortak.setUint16(i * 2, v, true)); // 0x0800: ad UTF-8
    ortak.setUint32(10, crc, true); ortak.setUint32(14, g.blob.size, true); ortak.setUint32(18, g.blob.size, true);
    ortak.setUint16(22, ad.length, true);
    parcalar.push(new Uint8Array([0x50, 0x4b, 3, 4]), ortak.buffer, ad, g.blob);
    const son = new DataView(new ArrayBuffer(14)); // açıklama, disk, nitelikler (hepsi 0) + konum
    son.setUint32(10, konum, true);
    dizin.push(new Uint8Array([0x50, 0x4b, 1, 2, 20, 0]), ortak.buffer, son.buffer.slice(0), ad);
    dizinBoyu += 46 + ad.length;
    konum += 30 + ad.length + g.blob.size;
  }
  const bitis = new DataView(new ArrayBuffer(22));
  bitis.setUint32(0, 0x06054b50, true);
  bitis.setUint16(8, girdiler.length, true); bitis.setUint16(10, girdiler.length, true);
  bitis.setUint32(12, dizinBoyu, true); bitis.setUint32(16, konum, true);
  return new Blob([...parcalar, ...dizin, bitis.buffer], { type: "application/zip" });
}

// Sunucunun verdiği (sıkıştırmasız) sayfa ZIP'ini açar; böylece "ZIP içinde ZIP" olmaz.
async function zipAc(blob) {
  const d = new DataView(await blob.arrayBuffer());
  let b = d.byteLength - 22;
  while (b >= 0 && d.getUint32(b, true) !== 0x06054b50) b--;
  if (b < 0) throw new Error("ZIP okunamadı.");
  const adet = d.getUint16(b + 10, true), cikan = [];
  let i = d.getUint32(b + 16, true);
  for (let n = 0; n < adet; n++) {
    const boy = d.getUint32(i + 20, true), adBoy = d.getUint16(i + 28, true), yer = d.getUint32(i + 42, true);
    const ad = new TextDecoder().decode(new Uint8Array(d.buffer, i + 46, adBoy));
    const bas = yer + 30 + d.getUint16(yer + 26, true) + d.getUint16(yer + 28, true);
    cikan.push({ ad, blob: blob.slice(bas, bas + boy, "image/jpeg") });
    i += 46 + adBoy + d.getUint16(i + 30, true) + d.getUint16(i + 32, true);
  }
  return cikan;
}

// ---------- Tarayıcıda yapılan işlemler (pdf-lib) ----------
async function pdfleriBirlestir(liste) {
  const { PDFDocument } = window.PDFLib;
  const cikti = await PDFDocument.create();
  for (const f of liste) {
    let kaynak;
    try { kaynak = await PDFDocument.load(await f.arrayBuffer(), { ignoreEncryption: true }); }
    catch (e) { throw new Error(`"${f.name}" açılamadı. Dosya bozuk olabilir.`); }
    // Kilitli PDF'in sayfaları birleşince boş çıkar; sessizce bozuk dosya vermeyelim
    if (kaynak.isEncrypted) throw new Error(`"${f.name}" kilitli bir PDF, birleştirilemiyor. Onu listeden çıkarıp tekrar deneyin.`);
    (await cikti.copyPages(kaynak, kaynak.getPageIndices())).forEach((s) => cikti.addPage(s));
  }
  return new Blob([await cikti.save()], { type: "application/pdf" });
}

async function resmiJpegYap(dosya) {
  const url = URL.createObjectURL(dosya);
  const tuval = document.createElement("canvas");
  try {
    const img = new Image();
    img.src = url;
    try { await img.decode(); }
    catch (e) { throw new Error(`"${dosya.name}" açılamadı. Bu resim türü bu cihazda desteklenmiyor olabilir.`); }
    const oran = Math.min(1, 2480 / Math.max(img.naturalWidth, img.naturalHeight)); // A4 için 300 dpi civarı
    const g = tuval.width = Math.max(1, Math.round(img.naturalWidth * oran));
    const y = tuval.height = Math.max(1, Math.round(img.naturalHeight * oran));
    const ctx = tuval.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, g, y); // saydam PNG siyah çıkmasın
    ctx.drawImage(img, 0, 0, g, y);
    const blob = await new Promise((r) => tuval.toBlob(r, "image/jpeg", 0.88));
    if (!blob) throw new Error(`"${dosya.name}" işlenemedi. Daha az resimle deneyin.`);
    return { bayt: await blob.arrayBuffer(), g, y };
  } finally {
    URL.revokeObjectURL(url);
    tuval.width = tuval.height = 0; // iPhone tuval belleğini geç bırakır; çok resimde biter
  }
}

async function resimlerdenPdf(liste, yaz) {
  const pdf = await window.PDFLib.PDFDocument.create();
  const kenar = 24;
  for (const [i, dosya] of liste.entries()) {
    yaz(`Resim hazırlanıyor (${i + 1}/${liste.length})…`);
    const { bayt, g, y } = await resmiJpegYap(dosya);
    const [sg, sy] = g > y ? [841.89, 595.28] : [595.28, 841.89]; // A4; yatay resim → yatay sayfa
    const olcek = Math.min((sg - 2 * kenar) / g, (sy - 2 * kenar) / y);
    const w = g * olcek, h = y * olcek;
    pdf.addPage([sg, sy]).drawImage(await pdf.embedJpg(bayt), { x: (sg - w) / 2, y: (sy - h) / 2, width: w, height: h });
  }
  return new Blob([await pdf.save()], { type: "application/pdf" });
}
// ---------- Arayüz ----------
// Sayfadan çıkılınca süren iş bırakılır: sıradaki dosyalar gönderilmez, sonucu ekrana yazılmaz.
function isiBirak() { kosu++; calisiyor = false; $("#dosya-girdi").disabled = false; }

function aracAc(anahtar, gecmiseEkle = true) {
  isiBirak();
  aktif = anahtar;
  const a = ARACLAR[anahtar];
  dosyalar = [];
  isleriSil();
  sonucuTemizle();
  $("#arac-baslik").textContent = a.baslik;
  // Araç sayfası, ana sayfadaki kartın rengini ve simgesini alsın
  $("#arac-sayfasi").dataset.arac = anahtar;
  const kartIkonu = document.querySelector(`.arac[data-arac="${anahtar}"] i`);
  $("#arac-ikon").innerHTML = kartIkonu ? kartIkonu.innerHTML : ""; // sayfadaki sabit SVG, dışarıdan veri değil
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
  $("#ders-sayfasi").hidden = true;
  $("#arac-sayfasi").hidden = false;
  listeCiz();
  window.scrollTo(0, 0);
  if (a.sunucu) sunucuyuUyandir().catch(() => {}); // kullanıcı dosya seçerken sunucu ısınsın
  if (gecmiseEkle) history.pushState({ arac: anahtar }, "", "#" + anahtar);
}

function anaSayfayaDon() {
  isiBirak();
  aktif = null;
  $("#arac-sayfasi").hidden = true;
  $("#oneri-sayfasi").hidden = true;
  $("#ders-sayfasi").hidden = true;
  $("#ana-sayfa").hidden = false;
}

// ---------- Geri bildirim (öneri / şikayet) ----------
function oneriAc(gecmiseEkle = true) {
  isiBirak();
  aktif = null;
  $("#ana-sayfa").hidden = true;
  $("#arac-sayfasi").hidden = true;
  $("#ders-sayfasi").hidden = true;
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

// ---------- Fakülte duyuruları ----------
// Son başlıklar doğrudan fakültenin sitesinden okunur; metin kopyalanmaz, tıklayan asıl sayfaya gider.
const DUYURU_SITESI = "https://sbf.avrasya.edu.tr/";
const duzMetin = (html) => new DOMParser().parseFromString(html, "text/html").body.textContent;
// "Önemli": hemşirelik geçenler (başlıkta ya da içerikte; HEM 1015 gibi ders kodu da olur) ve herkesi ilgilendiren
// sınav programı, resmi tatil, telafi duyuruları. Sadece başka bölümün adı geçiyorsa etiketlenmez.
const BASKA_BOLUM = /beslenmevediyet|fizyoterapi|ergoterapi|ebelik|cocukgelisim|sosyalhizmet|odyoloji|saglikyonetim/;
function onemliMi(y) {
  const baslik = adSade(duzMetin(y.title.rendered)), hepsi = baslik + adSade(duzMetin(y.content ? y.content.rendered : ""));
  // Site 1. ve 2. sınıflar için: HEM kodu varsa 1000'li ya da 2000'li olmalı (3000 = 3. sınıf)
  const kodlar = hepsi.match(/hem(sec)?\d{4}/g);
  if (kodlar) return kodlar.some((k) => /[12]\d{3}$/.test(k)) || /sinavprogrami|resmitatil/.test(baslik);
  if (hepsi.includes("hemsirelik")) return true;
  if (/sinavprogrami|resmitatil|telafi/.test(baslik)) return !BASKA_BOLUM.test(baslik);
  return /telafi/.test(hepsi) && !BASKA_BOLUM.test(hepsi);
}
function duyurulariAyikla(yazilar) {
  return yazilar.map((y) => ({
    // Başlıkta &#8211; gibi kodlar var; DOMParser çözer, içindeki hiçbir şeyi çalıştırmaz
    ad: duzMetin(y.title.rendered).replace(/\s+/g, " ").trim().replace(/^SBF\s*[-–—]\s*/i, ""),
    adres: y.link, tarih: y.date.slice(0, 10), onemli: onemliMi(y),
  })).filter((d) => d.ad && d.adres.startsWith(DUYURU_SITESI));
}
function duyurulariCiz(liste) {
  $("#duyurular").hidden = !liste.length;
  const fazla = $("#duyuru-fazla"), acik = fazla.dataset.acik === "1"; // liste tazelenince açık kalsın
  fazla.hidden = liste.length <= 5;
  $("#duyuru-liste").replaceChildren(...liste.map((d, i) => {
    const li = document.createElement("li"), a = document.createElement("a"), t = document.createElement("time");
    a.href = d.adres; a.target = "_blank"; a.rel = "noopener noreferrer";
    t.dateTime = d.tarih;
    t.textContent = new Date(d.tarih + "T12:00").toLocaleDateString("tr-TR", { day: "numeric", month: "short" });
    const ad = document.createElement("span"); ad.textContent = d.ad;
    if (d.onemli) { const e = document.createElement("em"); e.textContent = "Önemli"; ad.append(" ", e); }
    a.append(t, ad); li.append(a); li.hidden = !acik && i >= 5;
    return li;
  }));
}
$("#duyuru-fazla").addEventListener("click", (e) => {
  const acik = e.target.dataset.acik !== "1";
  e.target.dataset.acik = acik ? "1" : "";
  e.target.textContent = acik ? "Daha az göster" : "Daha fazla göster";
  document.querySelectorAll("#duyuru-liste li").forEach((li, i) => { li.hidden = !acik && i >= 5; });
  if (!acik) $("#duyurular").scrollIntoView({ block: "nearest" }); // liste kısalınca ekran boşta kalmasın
});
async function duyurulariYukle(zorla = false) { // liste alınamazsa false döner
  let eski = null;
  try { eski = JSON.parse(localStorage.getItem("duyurular")); } catch (e) { /* yeniden alınır */ }
  if (eski && Array.isArray(eski.liste)) duyurulariCiz(eski.liste);
  if (!zorla && eski && Date.now() - eski.zaman < 30 * 60 * 1000) return true;
  try {
    const r = await fetch(DUYURU_SITESI + "wp-json/wp/v2/posts?per_page=20&_fields=date,link,title,content");
    if (!r.ok) throw new Error("HTTP " + r.status);
    const liste = duyurulariAyikla(await r.json());
    duyurulariCiz(liste);
    localStorage.setItem("duyurular", JSON.stringify({ zaman: Date.now(), liste }));
    return true;
  } catch (e) { return false; /* son bilinen liste kalır; hiç yoksa bölüm gizli */ }
}
$("#duyuru-yenile").addEventListener("click", async () => {
  const d = $("#duyuru-yenile"), yazi = $("#duyuru-durum");
  d.disabled = true; yazi.textContent = "Bakılıyor…";
  const oldu = await duyurulariYukle(true);
  d.disabled = false; d.focus({ preventScroll: true });
  const son = yazi.textContent = oldu ? "Güncel" : "Alınamadı";
  setTimeout(() => { if (yazi.textContent === son) yazi.textContent = ""; }, 4000);
});
duyurulariYukle();

// ---------- Ders dosyaları (GitHub Releases: her sürüm bir ders, ekleri dosyalar) ----------
// Liste doğrudan GitHub'dan gelir; sunucu uyusa da çalışır.
// shortcut: GitHub aynı internetten saatte 60 liste isteğine izin verir; liste bu yüzden 10 dk saklanır.
// Okul ağında yetmezse listeyi sunucuda saklayın.
// Her sınıfın dosyaları ayrı depoda durur; anahtar aynı zamanda sayfanın adresidir (#dosyalar, #dosyalar-2).
const SINIFLAR = {
  "dosyalar": { depo: "SoraButOutlander/pdf-araclari", kayit: "dersler",
    bos: "Dosyalar şu an burada görünmüyor. Aşağıdaki yedek linklerden indirebilirsin." },
  "dosyalar-2": { depo: "SoraButOutlander/ikinci-sinif-dosyalari", kayit: "dersler-2",
    bos: "2. sınıf dosyaları henüz eklenmedi." },
};
let sinif = null;
let dersler = [];
let acikDersler = new Set(); // arama silinince kutular aramadan önceki hâline döner
let araniyor = false;

// GitHub dosya adlarındaki Türkçe harfleri ve boşlukları siler ("Hafta.1.-.Giris.pdf").
// Düzgün adlar sürümün açıklamasında satır satır durur; ikisi sadeleştirilip eşleştirilir.
const adSade = (ad) => ad.normalize("NFD").replace(/ı/g, "i").toLowerCase().replace(/[^a-z0-9]/g, "");
function duzgunAd(dosyaAdi, aciklama) {
  const satir = (aciklama || "").split(/\r?\n/).map((s) => s.replace(/^\s*[-*]\s+/, "").trim())
    .find((s) => s && adSade(s) === adSade(dosyaAdi));
  return satir || dosyaAdi.replace(/\.(?=.*\.)/g, " ");
}
function dersleriAyikla(surumler) {
  return surumler.map((s) => ({
    ad: s.name || s.tag_name,
    dosyalar: (s.assets || [])
      .filter((d) => d.state === "uploaded" && d.browser_download_url.startsWith("https://github.com/"))
      .map((d) => ({ ad: d.label || duzgunAd(d.name, s.body), boyut: d.size, adres: d.browser_download_url }))
      .sort((a, b) => a.ad.localeCompare(b.ad, "tr", { numeric: true })),
  })).filter((s) => s.dosyalar.length).sort((a, b) => a.ad.localeCompare(b.ad, "tr", { numeric: true }));
}

function dersleriCiz(bosYazi) {
  $("#ders-bos").textContent = bosYazi;
  $("#ders-bos").hidden = !!dersler.length;
  if (!araniyor) acikDersler = new Set([...document.querySelectorAll("#dersler details[open]")].map((d) => d.dataset.ders));
  // Yazılan her kelime ders veya dosya adında geçmeli; Türkçe harf ve büyük-küçük fark etmez
  const kelimeler = $("#ders-ara").value.split(/\s+/).map(adSade).filter(Boolean);
  araniyor = kelimeler.length > 0;
  const gorunen = !araniyor ? dersler : dersler.map((s) => ({ ...s, dosyalar: s.dosyalar.filter((d) => {
    const metin = adSade(s.ad) + " " + adSade(d.ad.replace(/\.pdf$/i, ""));
    return kelimeler.every((k) => metin.includes(k));
  }) })).filter((s) => s.dosyalar.length);
  const bulunan = gorunen.reduce((t, s) => t + s.dosyalar.length, 0);
  $("#ara-durum").textContent = !araniyor || !dersler.length ? ""
    : bulunan ? `${bulunan} dosya bulundu` : "Bu sınıfta bulunamadı. Öbür sınıfa da bakabilirsin.";
  $("#dersler").replaceChildren(...gorunen.map((s) => {
    const kutu = document.createElement("details");
    kutu.className = "ders"; kutu.dataset.ders = s.ad; kutu.open = araniyor || dersler.length === 1 || acikDersler.has(s.ad);
    const bas = document.createElement("summary"); bas.textContent = s.ad;
    const adet = document.createElement("span"); adet.textContent = `${s.dosyalar.length} dosya`;
    bas.append(adet);
    const ul = document.createElement("ul"); ul.className = "liste";
    ul.append(...s.dosyalar.map((d) => {
      const li = document.createElement("li");
      const ad = document.createElement("span"); ad.className = "ad"; ad.textContent = d.ad;
      const bo = document.createElement("span"); bo.className = "boyut"; bo.textContent = boyutYaz(d.boyut);
      const l = document.createElement("a"); l.className = "satir-indir"; l.href = d.adres; l.textContent = "İndir";
      l.setAttribute("aria-label", d.ad + " dosyasını indir");
      li.append(ad, bo, l);
      return li;
    }));
    kutu.append(bas, ul);
    return kutu;
  }));
}

$("#ders-ara").addEventListener("input", () => dersleriCiz($("#ders-bos").textContent));

async function dersleriYukle(anahtar) {
  const s = SINIFLAR[anahtar];
  let eski = null;
  try { eski = JSON.parse(localStorage.getItem(s.kayit)); } catch (e) { /* yeniden alınır */ }
  dersler = eski && Array.isArray(eski.liste) ? eski.liste : [];
  const taze = eski && Date.now() - eski.zaman < 10 * 60 * 1000;
  dersleriCiz(taze ? s.bos : "Dosyalar yükleniyor…");
  if (taze) return;
  let liste = dersler, bosYazi = s.bos;
  try {
    const r = await fetch(`https://api.github.com/repos/${s.depo}/releases?per_page=100`);
    if (!r.ok) throw new Error("HTTP " + r.status);
    liste = dersleriAyikla(await r.json());
    localStorage.setItem(s.kayit, JSON.stringify({ zaman: Date.now(), liste }));
  } catch (e) { // son bilinen liste kalır
    if (anahtar !== "dosyalar") bosYazi = "Dosyalar şu an alınamadı. Biraz sonra tekrar dene.";
  }
  if (sinif !== anahtar) return; // bu arada öbür sınıfa geçildi
  dersler = liste;
  dersleriCiz(bosYazi);
}

function derslerAc(anahtar, gecmiseEkle = true) {
  isiBirak();
  aktif = null;
  $("#ana-sayfa").hidden = true;
  $("#arac-sayfasi").hidden = true;
  $("#oneri-sayfasi").hidden = true;
  $("#ders-sayfasi").hidden = false;
  if (sinif !== anahtar) { $("#dersler").replaceChildren(); acikDersler = new Set(); }
  sinif = anahtar;
  document.querySelectorAll(".sinif-sec a").forEach((l) => {
    if (l.hash === "#" + anahtar) l.setAttribute("aria-current", "true"); else l.removeAttribute("aria-current");
  });
  $("#yedekler").hidden = anahtar !== "dosyalar"; // yedek linkler 1. sınıfın
  dersleriYukle(anahtar);
  window.scrollTo(0, 0);
  if (gecmiseEkle) history.pushState({ arac: anahtar }, "", "#" + anahtar);
}

function dosyaEkle(yeni) {
  const a = ARACLAR[aktif];
  const liste = Array.from(yeni);
  if (!liste.length || calisiyor || !a) return;
  dosyalar = a.coklu ? dosyalar.concat(liste) : [liste[0]];
  sonucuTemizle();
  listeCiz();
}

function bittiMi(f) { const s = isler.get(f); return !!s && s.durum === "tamam"; }

function isiSil(f) {
  const s = isler.get(f);
  if (s && s.url) URL.revokeObjectURL(s.url);
  isler.delete(f);
}
function isleriSil() { [...isler.keys()].forEach(isiSil); }

function dosyaKaldir(i) {
  isiSil(dosyalar[i]);
  dosyalar.splice(i, 1);
  sonucuTemizle(); listeCiz();
  if (ARACLAR[aktif].sunucu && dosyalar.some(bittiMi)) ozetGoster(kosu);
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
    const s = isler.get(f);
    if (s) {
      li.dataset.durum = s.durum;
      if (s.durum === "tamam") {
        if (aktif === "sikistir") bo.textContent = kuculmeYaz(s);
        if (s.uyari) {
          const u = document.createElement("span"); u.className = "satir-hata"; u.textContent = s.uyari;
          li.append(u);
        }
        if (dosyalar.length > 1) {
          const l = document.createElement("a");
          l.className = "satir-indir"; l.href = s.url; l.download = s.ad; l.textContent = "İndir";
          l.setAttribute("aria-label", s.ad + " dosyasını indir");
          li.append(l);
        }
      } else if (s.durum === "hata") {
        const h = document.createElement("span"); h.className = "satir-hata"; h.textContent = s.hata;
        li.append(h);
      } else {
        bo.textContent = s.durum === "isleniyor" ? s.yazi + "…" : "Sırada";
      }
    }
    if (a.sirali && dosyalar.length > 1) {
      li.append(kucukButon("↑", "Yukarı taşı", i === 0, () => tasi(i, -1)));
      li.append(kucukButon("↓", "Aşağı taşı", i === dosyalar.length - 1, () => tasi(i, 1)));
    }
    if (!calisiyor) li.append(kucukButon("✕", "Kaldır", false, () => dosyaKaldir(i)));
    ul.append(li);
  });
  const kalan = dosyalar.filter((f) => !bittiMi(f)).length;
  $("#baslat").disabled = calisiyor || dosyalar.length < (a.enAz || 1) || !kalan;
  $("#baslat").textContent = a.sunucu && kalan > 1 ? `${a.buton} (${kalan} dosya)` : a.buton;
}

function kuculmeYaz(s) {
  const yuzde = Math.round((1 - s.blob.size / s.eski) * 100);
  return yuzde > 0 ? `${boyutYaz(s.eski)} → ${boyutYaz(s.blob.size)} (%${yuzde} küçüldü)` : `${boyutYaz(s.eski)}, zaten küçük`;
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
  sonucUrl = null; sonucDosyalar = [];
  gizle($("#sonuc"), $("#hata"), $("#ilerleme"));
}

// paylasilacak: ZIP yerine dosyaların kendisi paylaşılsın diye (WhatsApp'ta tek tek açılabilsinler)
function sonucGoster(blob, ad, aciklama, paylasilacak) {
  sonucUrl = URL.createObjectURL(blob);
  sonucDosyalar = (paylasilacak || [{ blob, ad }]).map((p) => new File([p.blob], p.ad, { type: p.blob.type }));
  const indir = $("#indir");
  indir.href = sonucUrl;
  indir.download = ad;
  indir.textContent = paylasilacak ? "Hepsini indir (ZIP)" : "İndir";
  $("#sonuc-yazi").textContent = aciklama || `Hazır: ${ad} (${boyutYaz(blob.size)})`;
  const paylasilabilir = navigator.canShare && navigator.canShare({ files: sonucDosyalar });
  $("#paylas").hidden = !paylasilabilir;
  goster($("#sonuc"));
}

// Seçilen dosyaları sunucuda işler. Biten her dosya hemen indirilebilir; biri hata verirse diğerleri sürer.
async function topluIsle(arac, benim) {
  const sira = dosyalar.filter((f) => !bittiMi(f));
  const seviye = document.querySelector('input[name="seviye"]:checked').value;
  const vazgecildi = () => benim !== kosu;
  sira.forEach((f) => isler.set(f, { durum: "bekliyor" }));
  listeCiz();
  ilerlemeYaz(sunucuBilgi ? "Yükleniyor…" : "Sunucu uyandırılıyor, bu ilk seferde 1 dakika kadar sürebilir…");
  try { await sunucuyuUyandir(); }
  catch (e) { if (!vazgecildi()) sira.forEach(isiSil); throw e; }

  let biten = 0;
  const isle = async (f) => {
    const yaz = (yazi) => {
      if (vazgecildi() || (isler.get(f) || {}).yazi === yazi) return;
      isler.set(f, { durum: "isleniyor", yazi });
      listeCiz();
      ilerlemeYaz(sira.length > 1 ? `${biten}/${sira.length} dosya tamamlandı…` : yazi + "…");
    };
    let s;
    try {
      const r = await sunucudaIsle(arac, f, seviye, yaz, vazgecildi);
      s = { durum: "tamam", eski: f.size, ...r };
    } catch (e) { s = { durum: "hata", hata: e.message || "Bir hata oluştu.", kodHatali: e.kodHatali }; }
    if (vazgecildi()) return;
    if (s.blob) s.url = URL.createObjectURL(s.blob);
    isler.set(f, s);
    biten++;
    listeCiz();
    if (sira.length > 1) ilerlemeYaz(`${biten}/${sira.length} dosya tamamlandı…`);
    if (s.kodHatali) { kuyruk.length = 0; dosyalar.filter((d) => !bittiMi(d)).forEach(isiSil); throw new Error(s.hata); }
  };

  // İlk dosya tek başına gider (erişim kodu bir kez sorulsun). Sonra ikişer ikişer:
  // sunucu birini çevirirken sıradaki yüklenmiş olur.
  const kuyruk = sira.slice();
  await isle(kuyruk.shift());
  const isci = async () => { while (kuyruk.length && !vazgecildi()) await isle(kuyruk.shift()); };
  await Promise.all([isci(), isci()]);
}
async function ozetGoster(benim) {
  const tamam = dosyalar.filter(bittiMi).map((f) => isler.get(f));
  const hatali = dosyalar.filter((f) => isler.has(f) && isler.get(f).durum === "hata");
  if (hatali.length) {
    goster($("#hata"), dosyalar.length === 1 ? isler.get(hatali[0]).hata
      : `${hatali.length} dosya dönüştürülemedi; nedeni listede yazıyor. Düğmeye tekrar basarsanız sadece onlar yeniden denenir.`);
  }
  if (!tamam.length) return;
  if (tamam.length === 1) {
    const s = tamam[0];
    sonucGoster(s.blob, s.ad, aktif === "sikistir" ? kuculmeYaz(s)
      : aktif === "pdf-resim" ? `Hazır: ${s.ad} (${boyutYaz(s.blob.size)}). ZIP'i açınca her sayfa ayrı JPG olarak çıkar.` : undefined);
    return;
  }
  const girdiler = aktif === "pdf-resim" ? (await Promise.all(tamam.map((s) => zipAc(s.blob)))).flat() : tamam;
  const zip = await zipYap(girdiler);
  // ZIP hazırlanırken sayfa veya liste değiştiyse bu özet artık geçersiz
  if (benim !== kosu || dosyalar.filter(bittiMi).length !== tamam.length) return;
  if (sonucUrl) URL.revokeObjectURL(sonucUrl);
  let metin = `${tamam.length} dosya hazır.`;
  if (aktif === "sikistir") {
    const eski = tamam.reduce((t, s) => t + s.eski, 0), yeni = tamam.reduce((t, s) => t + s.blob.size, 0);
    metin += ` Toplam ${boyutYaz(eski)} → ${boyutYaz(yeni)}.`;
  }
  sonucGoster(zip, "hem-pdf.zip", metin + " Tek tek de indirebilirsiniz.", tamam);
}

async function baslat() {
  if (calisiyor || !aktif) return;
  const benim = ++kosu, arac = aktif;
  const yaz = (m) => { if (benim === kosu) ilerlemeYaz(m); };
  calisiyor = true;
  $("#dosya-girdi").disabled = true;
  $("#baslat").disabled = true;
  sonucuTemizle();
  try {
    if (ARACLAR[arac].sunucu) {
      await topluIsle(arac, benim);
      if (benim === kosu) await ozetGoster(benim);
    } else {
      if (!window.PDFLib) throw new Error("Gerekli bileşen yüklenemedi. Sayfayı yenileyip tekrar deneyin.");
      if (arac === "birlestir") yaz("PDF'ler birleştiriliyor…");
      const blob = arac === "birlestir" ? await pdfleriBirlestir(dosyalar) : await resimlerdenPdf(dosyalar, yaz);
      if (benim !== kosu) return;
      if (arac === "birlestir") sonucGoster(blob, "birlestirilmis.pdf");
      else sonucGoster(blob, "resimler.pdf", `Hazır: ${dosyalar.length} sayfalık PDF (${boyutYaz(blob.size)})`);
    }
  } catch (e) {
    if (benim === kosu) goster($("#hata"), e.message || "Bir hata oluştu.");
  } finally {
    if (benim === kosu) {
      gizle($("#ilerleme"));
      calisiyor = false;
      $("#dosya-girdi").disabled = false;
      listeCiz();
      if (sunucuBilgi && sunucuBilgi.bakim && !sonucUrl) bakimUygula(true);
    }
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
  else if (SINIFLAR[a]) derslerAc(a, false);
  else anaSayfayaDon();
});
$("#dosyalar-ac").addEventListener("click", (e) => { e.preventDefault(); derslerAc("dosyalar"); });
// Sınıf değişimi geçmişe eklenmez; geri tuşu doğrudan ana sayfaya döner
document.querySelectorAll(".sinif-sec a").forEach((l) => l.addEventListener("click", (e) => {
  e.preventDefault();
  history.replaceState(history.state, "", l.hash);
  derslerAc(l.hash.slice(1), false);
}));
$("#oneri-ac").addEventListener("click", (e) => { e.preventDefault(); oneriAc(); });
$("#oneri-metin").addEventListener("input", oneriSayacGuncelle);
$("#oneri-form").addEventListener("submit", oneriGonder);
$("#dosya-girdi").addEventListener("change", (e) => { dosyaEkle(e.target.files); e.target.value = ""; });
const birak = $("#birak");
["dragenter", "dragover"].forEach((t) => birak.addEventListener(t, (e) => { e.preventDefault(); birak.classList.add("uzerinde"); }));
["dragleave", "drop"].forEach((t) => birak.addEventListener(t, () => birak.classList.remove("uzerinde")));
birak.addEventListener("drop", (e) => { e.preventDefault(); dosyaEkle(e.dataTransfer.files); });
$("#baslat").addEventListener("click", baslat);
// Sıkıştırma seviyesi değişince eski sonuçlar geçersiz: dosyalar yeni seviyeyle yeniden işlenebilsin
$("#seviye").addEventListener("change", () => { if (!calisiyor) { isleriSil(); sonucuTemizle(); listeCiz(); } });
$("#paylas").addEventListener("click", async () => {
  try { await navigator.share({ files: sonucDosyalar, title: sonucDosyalar[0].name }); }
  catch (e) { /* kullanıcı paylaşımı iptal etti */ }
});

$("#bakim-yenile").addEventListener("click", bakimYenile);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && document.body.classList.contains("bakimda") && !uyandirmaSozu) bakimYenile();
});
if (localStorage.getItem("bakim")) bakimUygula(true);
// Sunucu cevap verene kadar en son bilinen linkler görünsün
try { const l = JSON.parse(localStorage.getItem("linkler")); if (Array.isArray(l)) linkleriCiz(l); } catch (e) { /* sayfadakiler kalır */ }

// Sayfa açılır açılmaz sunucuyu uyandırmaya başla: kullanıcı dosya seçene kadar büyük ihtimalle hazır olur.
if (API) sunucuyuUyandir().catch(() => {});
else durumYaz("hata", "Sunucu adresi ayarlanmamış");

if (location.hash && ARACLAR[location.hash.slice(1)]) aracAc(location.hash.slice(1), false);
else if (location.hash === "#oneri") oneriAc(false);
else if (SINIFLAR[location.hash.slice(1)]) derslerAc(location.hash.slice(1), false);

if ("serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
