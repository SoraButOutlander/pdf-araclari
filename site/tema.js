// Tema: ilk açılışta telefonun/bilgisayarın ayarını izler.
// Biri tuşla değiştirirse seçimi bu cihazda hatırlanır.
// <head> içinde, sayfa çizilmeden önce çalışır ki açılışta renk "yanıp sönmesin".
(function () {
  "use strict";
  var ANAHTAR = "tema";
  var sistem = window.matchMedia("(prefers-color-scheme: dark)");

  function kayitli() {
    try { return localStorage.getItem(ANAHTAR); } catch (e) { return null; }
  }
  function uygula(tema) {
    document.documentElement.dataset.tema = tema;
    var renk = document.getElementById("tema-rengi");
    if (renk) renk.setAttribute("content", tema === "koyu" ? "#0f1418" : "#f4f6f8");
    var btn = document.getElementById("tema-btn");
    if (btn) {
      // Butonda geçilecek temanın simgesi görünür
      btn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        (tema === "koyu"
          ? '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>'
          : '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>') + "</svg>";
      btn.setAttribute("aria-label", tema === "koyu" ? "Açık temaya geç" : "Koyu temaya geç");
      btn.title = btn.getAttribute("aria-label");
    }
  }
  function gecerli() {
    var k = kayitli();
    if (k === "koyu" || k === "acik") return k;
    return sistem.matches ? "koyu" : "acik";
  }

  uygula(gecerli());

  // Kullanıcı seçim yapmadıysa sistem teması değişince sayfa da değişsin
  var dinle = function () { if (!kayitli()) uygula(gecerli()); };
  if (sistem.addEventListener) sistem.addEventListener("change", dinle);
  else if (sistem.addListener) sistem.addListener(dinle);

  document.addEventListener("DOMContentLoaded", function () {
    uygula(gecerli());
    var btn = document.getElementById("tema-btn");
    if (!btn) return;
    btn.addEventListener("click", function () {
      var yeni = document.documentElement.dataset.tema === "koyu" ? "acik" : "koyu";
      // Seçilen tema sistemle aynıysa kaydı sil: o zaman sistem ayarını izlemeye geri döner
      var sistemTema = sistem.matches ? "koyu" : "acik";
      try {
        if (yeni === sistemTema) localStorage.removeItem(ANAHTAR);
        else localStorage.setItem(ANAHTAR, yeni);
      } catch (e) {}
      uygula(yeni);
    });
  });
})();
