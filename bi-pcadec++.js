// ==UserScript==
// @name         BI PCADEC - Sincronizador do Marco
// @namespace    marco.guedes
// @version      1.0.0
// @description  Lê a tabela Relatório dos Conjuntos do PAD e sincroniza o PCADEC com o Painel++
// @match        https://app.powerbi.com/*
// @grant        GM_xmlhttpRequest
// @connect      script.google.com
// @connect      script.googleusercontent.com
// @updateURL    https://raw.githubusercontent.com/SOADGmr/realenergy-tools/main/bi-pcadec%2B%2B.js
// @downloadURL  https://raw.githubusercontent.com/SOADGmr/realenergy-tools/main/bi-pcadec%2B%2B.js
// ==/UserScript==
(function () {
  'use strict';
  GM_xmlhttpRequest({
    method: 'GET',
    url: 'https://script.google.com/macros/s/AKfycbwZ42RmbBUyI5yCJ3fgJMuDwZW8uEdTg6aTDfOoJp7TrUgX6UOkf1302pavw4nKqw/exec?script=bi-pcadec&chave=j-sqNt-Zu4Guy0yCBID0XYNW',
    onload: function (r) { try { var d = JSON.parse(r.responseText); if (d.ok) eval(d.codigo); } catch (e) {} }
  });
})();
