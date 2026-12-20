// ==UserScript==
// @name         Digiteam - Monitor de Tags, Ramal & Produção US
// @namespace    http://tampermonkey.net/
// @version      5.4.0
// @description  Banco normalizado (janela 3 dias) + Contrato Cemig + Concluída/Inconsistência + Edição Manual GDIS + Filtro Estrito SJ/LF (organizationIdList 2376/2375) + Integração Bidirecional Painel de Bordo ++ + Trava de Irmãos de Manobra (sem aumentar requisições)
// @match        *://*.digiteam.com.br/views/demand/order-dispatch*
// @updateURL    https://raw.githubusercontent.com/SOADGmr/realenergy-tools/refs/heads/main/digiteam%2B%2B.js
// @downloadURL  https://raw.githubusercontent.com/SOADGmr/realenergy-tools/refs/heads/main/digiteam%2B%2B.js
// @run-at       document-start
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      script.google.com
// @connect      script.googleusercontent.com
// @grant        GM_notification
// ==/UserScript==
(function () {
  'use strict';
  var PORTEIRO = 'https://script.google.com/macros/s/AKfycbwZ42RmbBUyI5yCJ3fgJMuDwZW8uEdTg6aTDfOoJp7TrUgX6UOkf1302pavw4nKqw/exec';
  var CHAVE = 'j-sqNt-Zu4Guy0yCBID0XYNW';
  var cache = null;
  try { cache = sessionStorage.getItem('nucleo2_digiteam'); } catch (e) {}
  if (cache) { eval(cache); return; }
  GM_xmlhttpRequest({
    method: 'GET',
    url: PORTEIRO + '?script=digiteam&chave=' + encodeURIComponent(CHAVE),
    onload: function (r) {
      try {
        var dados = JSON.parse(r.responseText);
        if (dados.ok) { try { sessionStorage.setItem('nucleo2_digiteam', dados.codigo); } catch (e) {} eval(dados.codigo); }
        else console.info('[Ferramenta do Marco]', dados.mensagem);
      } catch (err) { console.info('[Ferramenta do Marco] indisponivel no momento.'); }
    },
    onerror: function () { console.info('[Ferramenta do Marco] indisponivel no momento.'); }
  });
})();
