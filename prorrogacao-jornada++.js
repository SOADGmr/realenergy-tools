// ==UserScript==
// @name         Solicitar Prorrogação de Jornada
// @namespace    marco.guedes.e259671
// @version      1.0.0
// @description  Botão no WhatsApp Web para solicitar prorrogação de jornada às equipes. Carrega a ferramenta do porteiro do autor.
// @author       Marco Guedes
// @updateURL    https://raw.githubusercontent.com/SOADGmr/realenergy-tools/main/prorrogacao-jornada%2B%2B.js
// @downloadURL  https://raw.githubusercontent.com/SOADGmr/realenergy-tools/main/prorrogacao-jornada%2B%2B.js
// @match        https://web.whatsapp.com/*
// @grant        GM_xmlhttpRequest
// @connect      script.google.com
// @connect      script.googleusercontent.com
// ==/UserScript==
(function () {
  'use strict';
  var PORTEIRO = 'https://script.google.com/macros/s/AKfycbwZ42RmbBUyI5yCJ3fgJMuDwZW8uEdTg6aTDfOoJp7TrUgX6UOkf1302pavw4nKqw/exec';
  var CHAVE = 'j-sqNt-Zu4Guy0yCBID0XYNW';
  GM_xmlhttpRequest({
    method: 'GET',
    url: PORTEIRO + '?script=prorrogacao&chave=' + encodeURIComponent(CHAVE),
    onload: function (r) {
      try {
        var dados = JSON.parse(r.responseText);
        if (dados.ok) eval(dados.codigo);
        else console.info('[Prorrogação de Jornada]', dados.mensagem);
      } catch (err) { console.info('[Prorrogação de Jornada] indisponivel no momento.'); }
    },
    onerror: function () { console.info('[Prorrogação de Jornada] indisponivel no momento.'); }
  });
})();
