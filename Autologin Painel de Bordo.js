// ==UserScript==
// @name         Auto Login CEMIG - Painel de Bordo
// @namespace    http://tampermonkey.net/
// @version      2.6.0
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
// ==/UserScript==

(function() {
    'use strict';

    const DEFAULT_CNPJ = '41.116.138/0001-38';

    const KEYS = {
        USER: 'cemig_usuario_salvo',
        PASS: 'cemig_senha_salva',
        CNPJ: 'cemig_cnpj_salvo',
        ATTEMPT: 'cemig_tentativa_login',
        AUTOCLOSE: 'cemig_autoclose_tab',
        LAST_SEEN: 'cemig_login_last_seen',
        SUCCESS_SIGNAL: 'cemig_login_success_signal',
        FAILED_SIGNAL: 'cemig_login_failed_signal',
        LOGIN_REQUESTED_TS: 'cemig_login_requested_ts'
    };

    const currentUrlLower = window.location.href.toLowerCase();
    const isLoginPage = currentUrlLower.includes('/account');
    const isPanelClientesPage = currentUrlLower.includes('/geo/clientes');

    if (!isLoginPage) {
        // Na própria aba do Painel de Bordo (/Geo/Clientes), não interferimos nem fechamos a aba
        if (isPanelClientesPage) return;

        const shouldAutoClose =
            sessionStorage.getItem(KEYS.AUTOCLOSE) === 'true' ||
            window.location.search.includes('autoclose=true');
        const cameFromLogin =
            sessionStorage.getItem(KEYS.ATTEMPT) === 'true' ||
            (document.referrer || '').toLowerCase().includes('/account');
        const requestedRecently =
            (Date.now() - parseInt(localStorage.getItem(KEYS.LOGIN_REQUESTED_TS) || '0', 10)) < 120000;

        sessionStorage.removeItem(KEYS.ATTEMPT);
        localStorage.removeItem(KEYS.LAST_SEEN);
        localStorage.removeItem(KEYS.FAILED_SIGNAL);

        // Sinaliza sucesso para o Painel de Bordo recarregar instantaneamente
        if (shouldAutoClose || cameFromLogin || requestedRecently) {
            localStorage.setItem(KEYS.SUCCESS_SIGNAL, Date.now().toString());
        }

        // Fecha a aba SOMENTE se o login tiver sido solicitado pelo Painel de Bordo (?autoclose=true)
        if (shouldAutoClose) {
            sessionStorage.removeItem(KEYS.AUTOCLOSE);
            const tentarFechar = () => {
                try { window.close(); } catch (_) {}
            };
            setTimeout(tentarFechar, 250);
            setTimeout(tentarFechar, 750);
            setTimeout(tentarFechar, 1500);
        }
        return;
    }

    if (window.location.search.includes('autoclose=true')) {
        sessionStorage.setItem(KEYS.AUTOCLOSE, 'true');
    }

    function keepAlive() {
        localStorage.setItem(KEYS.LAST_SEEN, Date.now().toString());
    }
    keepAlive();
    const keepAliveTimer = setInterval(keepAlive, 4000);

    // Limpa o heartbeat imediatamente ao fechar/sair da aba de login
    window.addEventListener('beforeunload', () => {
        clearInterval(keepAliveTimer);
        localStorage.removeItem(KEYS.LAST_SEEN);
    });

    function iniciarAutoLogin() {
        const savedUser = GM_getValue(KEYS.USER, '');
        const savedPass = GM_getValue(KEYS.PASS, '');
        const savedCnpj = GM_getValue(KEYS.CNPJ, DEFAULT_CNPJ) || DEFAULT_CNPJ;
        const justAttempted = sessionStorage.getItem(KEYS.ATTEMPT);
        const hasServerError = Boolean(document.querySelector('.alert-danger'));

        if (justAttempted || hasServerError) {
            sessionStorage.removeItem(KEYS.ATTEMPT);
            localStorage.setItem(KEYS.FAILED_SIGNAL, Date.now().toString());
            mostrarInterfaceAtualizacao(false);
        } else if (savedUser !== '' && savedPass !== '') {
            // Aguarda um breve instante para o jQuery/maskedinput da página inicializar o campo CNPJ
            setTimeout(() => realizarLogin(savedUser, savedPass, savedCnpj), 150);
        } else {
            mostrarInterfaceAtualizacao(true);
        }
    }

    if (document.readyState === 'complete') {
        iniciarAutoLogin();
    } else {
        window.addEventListener('load', iniciarAutoLogin);
    }

    function realizarLogin(usuario, senha, cnpj = DEFAULT_CNPJ) {
        try {
            const inputUser = document.getElementById('usuario');
            const inputPass = document.getElementById('senha');
            const inputContratada = document.getElementById('contratada');
            const inputMarcouContratada = document.getElementById('marcouContratada');
            const inputCnpj = document.getElementById('CNPJ');
            const btnSubmit = document.querySelector('.btn-signin');

            if (inputUser && inputPass && btnSubmit) {
                const cnpjFinal = (cnpj || DEFAULT_CNPJ).trim();

                inputUser.value = usuario;
                inputPass.value = senha;

                // Marca "Contratada?" e sincroniza o campo oculto exigido pelo back-end da CEMIG
                // Nota: não disparamos keyup em #usuario, pois o script nativo desmarca #contratada para matrículas que começam com "e"
                if (inputContratada) {
                    inputContratada.checked = true;
                }
                if (inputMarcouContratada) {
                    inputMarcouContratada.value = '1';
                }
                if (inputCnpj) {
                    inputCnpj.style.display = 'block';
                    inputCnpj.setAttribute('required', 'required');
                    inputCnpj.value = cnpjFinal;
                    inputCnpj.dispatchEvent(new Event('input', { bubbles: true }));
                    inputCnpj.dispatchEvent(new Event('change', { bubbles: true }));
                }

                sessionStorage.setItem(KEYS.ATTEMPT, 'true');
                btnSubmit.click();
            }
        } catch (err) {
            console.error('[Auto Login CEMIG] Erro ao executar login automático:', err);
            mostrarInterfaceAtualizacao(false);
        }
    }

    function mostrarInterfaceAtualizacao(primeiraVez) {
        const container = document.querySelector('.card-container');
        if (!container) return;

        if (!primeiraVez) {
            const aviso = document.createElement('div');
            aviso.style.cssText = 'background:#fee2e2; color:#991b1b; border:1px solid #f87171; padding:10px; border-radius:4px; text-align:center; font-weight:600; margin-bottom:12px; font-size:13px;';
            aviso.textContent = 'Login automático falhou. A senha pode estar incorreta ou expirada.';
            container.insertBefore(aviso, container.firstChild);
        }

        const btnUpdate = document.createElement('button');
        btnUpdate.type = 'button';
        btnUpdate.textContent = primeiraVez ? 'Configurar Login Automático' : 'Atualizar Senha Salva';
        btnUpdate.className = 'btn btn-lg btn-warning btn-block';
        btnUpdate.style.cssText = 'margin-top: 15px; font-size: 14px; font-weight: 600; padding: 8px 12px; border-radius: 4px;';

        btnUpdate.onclick = function(e) {
            e.preventDefault();
            btnUpdate.style.display = 'none';

            const savedCnpj = GM_getValue(KEYS.CNPJ, DEFAULT_CNPJ) || DEFAULT_CNPJ;

            const formHtml = `
                <div id="painel-novas-creds" style="margin-top: 15px; padding: 15px; border: 1px solid #d1d5db; border-radius: 6px; background: #f9fafb;">
                    <p style="text-align: center; font-weight: 700; margin-bottom: 10px; color: #111827;">Configurar Credenciais CEMIG</p>
                    <div id="creds-feedback-msg" style="display:none; color:#b91c1c; font-size:12px; text-align:center; margin-bottom:8px; font-weight:600;"></div>
                    <input type="text" id="novo_usuario" class="form-control" placeholder="Matrícula / Usuário" value="${GM_getValue(KEYS.USER, '')}" style="margin-bottom: 10px;" required>
                    <input type="password" id="nova_senha" class="form-control" placeholder="Nova Senha" style="margin-bottom: 10px;" required>
                    <input type="text" id="novo_cnpj" class="form-control" placeholder="CNPJ da Contratada" value="${savedCnpj}" style="margin-bottom: 12px;" required>
                    <button type="button" id="btn_salvar_creds" class="btn btn-success btn-block" style="font-weight:600;">Salvar e Entrar</button>
                    <button type="button" id="btn_cancelar_creds" class="btn btn-default btn-block" style="margin-top: 6px;">Cancelar</button>
                </div>
            `;
            container.insertAdjacentHTML('beforeend', formHtml);

            document.getElementById('btn_salvar_creds').onclick = function(ev) {
                ev.preventDefault();
                const userVal = document.getElementById('novo_usuario').value.trim();
                const passVal = document.getElementById('nova_senha').value.trim();
                const cnpjVal = document.getElementById('novo_cnpj').value.trim();
                const feedback = document.getElementById('creds-feedback-msg');

                if (userVal !== '' && passVal !== '' && cnpjVal !== '') {
                    GM_setValue(KEYS.USER, userVal);
                    GM_setValue(KEYS.PASS, passVal);
                    GM_setValue(KEYS.CNPJ, cnpjVal);
                    localStorage.removeItem(KEYS.FAILED_SIGNAL);
                    document.getElementById('painel-novas-creds').remove();
                    realizarLogin(userVal, passVal, cnpjVal);
                } else {
                    feedback.textContent = 'Preencha usuário, senha e CNPJ para continuar.';
                    feedback.style.display = 'block';
                }
            };

            document.getElementById('btn_cancelar_creds').onclick = function(ev) {
                ev.preventDefault();
                document.getElementById('painel-novas-creds').remove();
                btnUpdate.style.display = 'block';
            };
        };

        container.appendChild(btnUpdate);
    }

})();
