// ==UserScript==
// @name         Digiteam - Injetor API (Motor Avançado v12)
// @namespace    http://tampermonkey.net/
// @version      12.0.1
// @description  Injeção de Rede com UI Dinâmica e Trava de Vazamento
// @match        *://*.digiteam.com.br/*
// @match        *://*.digiteam.cloud/*
// @match        *://localhost:*/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addStyle
// @run-at       document-start
// @updateURL    https://raw.githubusercontent.com/SOADGmr/realenergy-tools/refs/heads/main/Digiteam%20-%20Sistema%20de%20Filtros.js
// @downloadURL  https://raw.githubusercontent.com/SOADGmr/realenergy-tools/refs/heads/main/Digiteam%20-%20Sistema%20de%20Filtros.js

// @grant        GM_xmlhttpRequest
// @connect      script.google.com
// @connect      script.googleusercontent.com
// ==/UserScript==
(function () {
  'use strict';
  var PORTEIRO = 'https://script.google.com/macros/s/AKfycbwZ42RmbBUyI5yCJ3fgJMuDwZW8uEdTg6aTDfOoJp7TrUgX6UOkf1302pavw4nKqw/exec';
  var CHAVE = 'j-sqNt-Zu4Guy0yCBID0XYNW';
  var cache = null;
  try { cache = sessionStorage.getItem('nucleo_filtros'); } catch (e) {}
  if (cache) { eval(cache); return; }
  GM_xmlhttpRequest({
    method: 'GET',
    url: PORTEIRO + '?script=filtros&chave=' + encodeURIComponent(CHAVE),
    onload: function (r) {
      try {
        var dados = JSON.parse(r.responseText);
        if (dados.ok) { try { sessionStorage.setItem('nucleo_filtros', dados.codigo); } catch (e) {} eval(dados.codigo); }
        else console.info('[Ferramenta do Marco]', dados.mensagem);
      } catch (err) { console.info('[Ferramenta do Marco] indisponivel no momento.'); }
    },
    onerror: function () { console.info('[Ferramenta do Marco] indisponivel no momento.'); }
  });
})();
