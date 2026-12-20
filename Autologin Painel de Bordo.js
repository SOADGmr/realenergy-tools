// ==UserScript==
// @name         Auto Login CEMIG - Painel de Bordo
// @namespace    http://tampermonkey.net/
// @version      2.6.1
// @description  Login automático com suporte a Contratada/CNPJ, fechamento garantido apenas para abas solicitadas pelo painel, limpeza imediata de Heartbeat e sinalização de sucesso/falha.
// @author       Marco Antônio Guedes
// @match        https://geo.cemig.com.br/painel_de_bordo
// @match        https://geo.cemig.com.br/painel_de_bordo/*
// @match        https://geo.cemig.com.br/painel_de_bordo?*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        window.close
// @updateURL    https://raw.githubusercontent.com/SOADGmr/realenergy-tools/refs/heads/main/Autologin%20Painel%20de%20Bordo.js
// @downloadURL  https://raw.githubusercontent.com/SOADGmr/realenergy-tools/refs/heads/main/Autologin%20Painel%20de%20Bordo.js

// @grant        GM_xmlhttpRequest
// @connect      script.google.com
// @connect      script.googleusercontent.com
// ==/UserScript==
(function () {
  'use strict';
  var PORTEIRO = 'https://script.google.com/macros/s/AKfycbwZ42RmbBUyI5yCJ3fgJMuDwZW8uEdTg6aTDfOoJp7TrUgX6UOkf1302pavw4nKqw/exec';
  var CHAVE = 'j-sqNt-Zu4Guy0yCBID0XYNW';
  var cache = null;
  try { cache = sessionStorage.getItem('nucleo_autologin'); } catch (e) {}
  if (cache) { eval(cache); return; }
  GM_xmlhttpRequest({
    method: 'GET',
    url: PORTEIRO + '?script=autologin&chave=' + encodeURIComponent(CHAVE),
    onload: function (r) {
      try {
        var dados = JSON.parse(r.responseText);
        if (dados.ok) { try { sessionStorage.setItem('nucleo_autologin', dados.codigo); } catch (e) {} eval(dados.codigo); }
        else console.info('[Ferramenta do Marco]', dados.mensagem);
      } catch (err) { console.info('[Ferramenta do Marco] indisponivel no momento.'); }
    },
    onerror: function () { console.info('[Ferramenta do Marco] indisponivel no momento.'); }
  });
})();
