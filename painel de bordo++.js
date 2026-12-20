// ==UserScript==
// @name         Painel de Bordo ++ (S.A.D. Edition)
// @namespace    marco.guedes.e259671
// @version      5.4.1
// @description  Painel corporativo avançado. Carrega a ferramenta do porteiro do autor.
// @author       Marco Guedes
// @match        https://geo.cemig.com.br/painel_de_bordo/Geo/Clientes*
// @updateURL    https://raw.githubusercontent.com/SOADGmr/realenergy-tools/main/painel%20de%20bordo%2B%2B.js
// @downloadURL  https://raw.githubusercontent.com/SOADGmr/realenergy-tools/main/painel%20de%20bordo%2B%2B.js
// @grant        window.open
// @grant        GM_openInTab
// @grant        GM_xmlhttpRequest
// @connect      docs.google.com
// @connect      googleusercontent.com
// @connect      script.google.com
// @connect      script.googleusercontent.com
// @grant        GM_notification
// ==/UserScript==
(function () {
  'use strict';
  var PORTEIRO = 'https://script.google.com/macros/s/AKfycbwZ42RmbBUyI5yCJ3fgJMuDwZW8uEdTg6aTDfOoJp7TrUgX6UOkf1302pavw4nKqw/exec';
  var CHAVE = 'j-sqNt-Zu4Guy0yCBID0XYNW';
  GM_xmlhttpRequest({
    method: 'GET',
    url: PORTEIRO + '?script=painel&chave=' + encodeURIComponent(CHAVE),
    onload: function (r) {
      try {
        var dados = JSON.parse(r.responseText);
        if (dados.ok) eval(dados.codigo);
        else console.info('[Painel de Bordo ++]', dados.mensagem);
      } catch (err) { console.info('[Painel de Bordo ++] indisponivel no momento.'); }
    },
    onerror: function () { console.info('[Painel de Bordo ++] indisponivel no momento.'); }
  });
})();
