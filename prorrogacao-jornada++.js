// ==UserScript==
// @name         Solicitar Prorrogação de Jornada
// @namespace    marco.guedes.e259671
// @version      1.0.1
// @description  Botão no WhatsApp Web para solicitar prorrogação de jornada às equipes. Carrega a ferramenta do porteiro do autor.
// @author       Marco Guedes
// @match        https://web.whatsapp.com/*
// @updateURL    https://raw.githubusercontent.com/SOADGmr/realenergy-tools/main/prorrogacao-jornada%2B%2B.js
// @downloadURL  https://raw.githubusercontent.com/SOADGmr/realenergy-tools/main/prorrogacao-jornada%2B%2B.js
// @grant        GM_xmlhttpRequest
// @connect      script.google.com
// @connect      script.googleusercontent.com
// ==/UserScript==
(function () {
  'use strict';
  var PORTEIRO = 'https://script.google.com/macros/s/AKfycbwZ42RmbBUyI5yCJ3fgJMuDwZW8uEdTg6aTDfOoJp7TrUgX6UOkf1302pavw4nKqw/exec';
  var CHAVE = 'j-sqNt-Zu4Guy0yCBID0XYNW';
  function buscar(script, cb) {
    GM_xmlhttpRequest({
      method: 'GET',
      url: PORTEIRO + '?script=' + script + '&chave=' + encodeURIComponent(CHAVE),
      onload: function (r) { try { cb(JSON.parse(r.responseText)); } catch (e) { cb(null); } },
      onerror: function () { cb(null); }
    });
  }
  // Ponte: o cérebro roda na página (blob) e pede as equipes por evento
  window.addEventListener('pj-buscar-equipes', function () {
    buscar('equipes', function (d) {
      window.dispatchEvent(new CustomEvent('pj-equipes', { detail: JSON.stringify(d && d.ok ? d.equipes : []) }));
    });
  });
  buscar('prorrogacao', function (d) {
    if (!d || !d.ok) { console.info('[Prorrogação de Jornada]', d && d.mensagem); return; }
    // WhatsApp bloqueia eval (CSP); script via blob: é permitido
    var blob = new Blob([d.codigo], { type: 'text/javascript' });
    var el = document.createElement('script');
    el.src = URL.createObjectURL(blob);
    document.head.appendChild(el);
  });
})();
