// ==UserScript==
// @name         Digiteam - Monitor de Tags, Ramal & Produção US
// @namespace    http://tampermonkey.net/
// @version      5.3.0
// @description  Banco normalizado (janela 3 dias) + Contrato Cemig + Concluída/Inconsistência + Edição Manual GDIS + Filtro Estrito SJ/LF (organizationIdList 2376/2375) + Integração Bidirecional Painel de Bordo ++ + Trava de Irmãos de Manobra (sem aumentar requisições)
// @match        *://*.digiteam.com.br/views/demand/order-dispatch*
// @updateURL    https://raw.githubusercontent.com/SOADGmr/realenergy-tools/refs/heads/main/digiteam%2B%2B.js
// @downloadURL  https://raw.githubusercontent.com/SOADGmr/realenergy-tools/refs/heads/main/digiteam%2B%2B.js
// @run-at       document-start
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      script.google.com
// @connect      script.googleusercontent.com
// ==/UserScript==

(function () {
    'use strict';

    // =========================================================================
    // CONFIGURAÇÃO DO BANCO UNIFICADO (GOOGLE SHEETS / APPS SCRIPT v5.2)
    // =========================================================================
    const CLOUD_API_URL = 'https://script.google.com/macros/s/AKfycbzJZ2wlcpLMwPPsgwZ_enr9bis6QLSmv2dBZVNenXLiNEaRQSvGgyqTr5vfW__wwloW/exec';
    const CLOUD_API_TOKEN = 'REAL_ENERGY_2026';

    // Polos permitidos para leitura de API e gravação na nuvem (bloqueia outros polos da Cemig)
    const ORG_ID_TO_POLO = { 2376: 'SJ', 2375: 'LF' };
    const ALLOWED_POLOS = new Set(['SJ', 'LF']);

    const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

    const ORDER_API_BASE = 'https://cemig.digiteam.com.br/api-v1/angular/orders/';
    const FORM_API_BASE = 'https://cemig.digiteam.com.br/api-v1/angular/forms/instance/';
    const TEAM_SUMMARY_API_BASE = 'https://cemig.digiteam.com.br/api-v1/angular/fsm/analytics/summary/';

    const RAMAL_CLOSING_CODES = new Set(['7.10', '7.11', '7.12', '7.18', '7.19', '7.20', 'Z.18', 'Z.19']);
    const RAMAL_MATERIAL_CODES = new Set([
        '5', '6', '7', '8', '9', '10', '11', '12', '13',
        '211', '212', '213', '214', '215', '216', '217', '218', '219', '220', '221', '222',
        '250', '251', '809', '815', '936', '1026', '1027', '1028', '1029', '1079'
    ]);
    const RAMAL_OUTLIER_LIMIT = 40;

    // Tabela 11 (Nota 10) + Tabela 14 — Códigos pagos por Homem-Hora (sem acréscimo Rural nem COD)
    const HOURLY_US_CODES = new Set(['1.62', '1.73', '5.63', '5.64']);
    const HOURLY_RATE_CAMINHONETE_2E = 0.1097;
    const HOURLY_RATE_CAMINHONETE_1E = 0.0922;
    const HOURLY_RATE_MOTO_1E = 0.0366;

    // Tabela 12 (Notas 2 e 3) — Transposição de RCs para Tabela 11
    const TRANSPOSITION_CODES = new Set([
        '1.62', '1.73', '2.01', '2.05', '2.06', '3.01', '3.05', '3.06',
        '4.01', '4.05', '4.06', '5.01', '5.62', '5.63', '5.64', '5.70',
        '7.70', '8.74', '8.75', '8.81', '8.82', '8.83', '8.84', '8.85',
        '8.88', '8.8D', '8.93', '8.A1', '8.A2', '8.A3', '8.A4', '8.A5',
        '9.82', 'G.02', 'T.10'
    ]);

    const TAGS_CONFIG = {
        falha: { iconClass: 'pi-ban', label: 'Falha', color: '#ef4444', bg: 'rgba(239, 68, 68, 0.15)' },
        autodespacho: { iconClass: 'pi-bolt', label: 'Autodespachada', color: '#f59e0b', bg: 'rgba(245, 158, 11, 0.15)' },
        reprovada: { iconClass: 'pi-thumbs-down-fill', label: 'Reprovada', color: '#a855f7', bg: 'rgba(168, 85, 247, 0.15)' }
    };

    const STATUS_MAP = {
        'order-finalized': 'Finalizada',
        'order-concluded': 'Concluída',
        'order-inconsistency': 'Inconsistência',
        'order-order-in-execution': 'Em Execução',
        'order-agent-in-way': 'Acionada',
        'order-dispatched': 'Designada',
        'order-paused': 'Pausada',
        'order-cancelled': 'Cancelada'
    };

    // =========================================================================
    // UTILITÁRIOS DE DATA, TEXTO E EQUIPE
    // =========================================================================

    function getTodayKey() {
        const now = new Date();
        return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    }

    function formatDateBR(isoDate) {
        const parts = String(isoDate || '').split('-');
        return parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : isoDate;
    }

    function normalizeText(str) {
        return String(str || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
    }

    function extractTeamNumber(vehicleNumber, fallbackName = 'Equipe desconhecida') {
        const vtr = String(vehicleNumber || '').trim();
        const numMatch = vtr.match(/^(\d{3,6})\b/);
        if (numMatch) return numMatch[1];
        if (vtr) return vtr;
        return String(fallbackName || 'Equipe desconhecida').trim();
    }

    function formatTeamLabel(equipe) {
        const clean = String(equipe || '').trim();
        return /^\d+$/.test(clean) ? `Equipe ${clean}` : clean;
    }

    function extractRegionalLabel(parentName, teamFullName = '', orgId = null) {
        if (orgId !== null && orgId !== undefined && ORG_ID_TO_POLO[Number(orgId)]) {
            return ORG_ID_TO_POLO[Number(orgId)];
        }
        const pNorm = normalizeText(parentName || '').toUpperCase();
        const tNorm = normalizeText(teamFullName || '').toUpperCase();

        const matchKnown = (txt) => {
            if (!txt) return '';
            if (/\bSJ\b|SAO\s*JOAO/.test(txt)) return 'SJ';
            if (/\bLF\b|LAFAIETE|CONSELHEIRO/.test(txt)) return 'LF';
            if (/\bBC\b|BARBACENA/.test(txt)) return 'BC';
            if (/\bJF\b|JUIZ\s*DE\s*FORA/.test(txt)) return 'JF';
            if (/\bLV\b|LAVRAS/.test(txt)) return 'LV';
            return '';
        };

        const fromParent = matchKnown(pNorm);
        if (fromParent) return fromParent;

        if (parentName) {
            const parts = String(parentName).split(/[\/\-|]/).map(s => s.trim()).filter(Boolean);
            for (const part of parts) {
                if (/^[A-Z]{2,4}$/.test(part) && part !== 'REAL' && part !== 'CEMIG') return part;
            }
        }

        const fromTeam = matchKnown(tNorm);
        if (fromTeam) return fromTeam;

        const baseMatch = `${parentName || ''} ${teamFullName || ''}`.match(/\b(1[1-4]\d{2})\b/);
        if (baseMatch) {
            const prefix = baseMatch[1].slice(0, 2);
            if (prefix === '11' || prefix === '14') return 'SJ';
            if (prefix === '12') return 'LF';
            if (prefix === '13') return 'BC';
        }

        const cleanParent = String(parentName || '').replace(/MALHA\s+MANTIQUEIRA\s*\/?\s*/i, '').trim();
        return cleanParent || 'OUTROS';
    }

    // =========================================================================
    // CACHE LOCAL v5 (JANELA DE 3 DIAS + MANOBRA MÃE + OCORRÊNCIAS PAINEL)
    // =========================================================================

    const TODAY = getTodayKey();
    const CACHE_KEY_V5 = 'dt_cache_v5_rolling';
    const AUTO_SCAN_BATCH_LIMIT = 6;
    const MAX_EMPTY_CODE_RETRIES = 2;
    // Trava de irmãos de manobra: mesmo teto de antes (3 buscas/varredura),
    // só muda a mira. Miss de mãe expira e pode ser tentado de novo depois.
    const MAE_FETCH_BUDGET = 3;
    const MAE_MISS_TTL_MS = 30 * 60 * 1000;

    const orderTypeCache = new Map();
    const ramalCache = new Map();
    const manobraMaeCache = new Map();
    const manobraMaeMissCache = new Map(); // OS -> ts da última busca sem mãe
    const teamJourneyCache = new Map();
    const emptyCodeRetries = new Map();
    let usTables = { services: {}, codes: {} };
    let liveOcorrenciasCache = [];
    let liveOcorrenciasByOs = new Map();

    function rebuildLiveOcorrenciasIndex() {
        liveOcorrenciasByOs = new Map();
        (liveOcorrenciasCache || []).forEach(o => {
            const key = String(o.OS || '').trim();
            if (key) liveOcorrenciasByOs.set(key, o);
        });
    }

    function getPainelInfoForOrder(osNum) {
        const direct = liveOcorrenciasByOs.get(osNum);
        if (direct) return direct;
        const mae = manobraMaeCache.get(osNum);
        if (mae && mae !== '-') return liveOcorrenciasByOs.get(mae) || null;
        return null;
    }

    function getCriticalGanttOrders() {
        const out = [];
        allGanttOrders.forEach(it => {
            const pb = getPainelInfoForOrder(it.os);
            if (!pb) return;
            const nivel = String(pb.Nivel || '').toUpperCase();
            if (nivel === 'CRITICO' || nivel === 'MEDIO') {
                out.push({ ...it, pb, nivel });
            }
        });
        return out.sort((a, b) => (Number(b.pb.Score_SAD) || 0) - (Number(a.pb.Score_SAD) || 0));
    }

    (function initCache() {
        try {
            for (let i = localStorage.length - 1; i >= 0; i--) {
                const k = localStorage.key(i);
                if (k && k.startsWith('dt_local_cache_')) localStorage.removeItem(k);
            }
            const raw = JSON.parse(localStorage.getItem(CACHE_KEY_V5) || '{}');
            const cutoff = new Date();
            cutoff.setDate(cutoff.getDate() - 3);
            const minDate = `${cutoff.getFullYear()}-${String(cutoff.getMonth() + 1).padStart(2, '0')}-${String(cutoff.getDate()).padStart(2, '0')}`;

            if (raw.types) Object.entries(raw.types).forEach(([k, v]) => orderTypeCache.set(k, v));
            if (raw.ramal) {
                Object.entries(raw.ramal).forEach(([k, v]) => {
                    if (!v.date || v.date >= minDate) ramalCache.set(k, v);
                });
            }
            if (raw.manobraMae) Object.entries(raw.manobraMae).forEach(([k, v]) => { if (v && v !== '-') manobraMaeCache.set(k, v); });
            if (raw.manobraMaeMiss) Object.entries(raw.manobraMaeMiss).forEach(([k, v]) => manobraMaeMissCache.set(k, Number(v) || 0));
            if (raw.teamJourneys && raw.savedAt === TODAY) {
                Object.entries(raw.teamJourneys).forEach(([k, v]) => teamJourneyCache.set(k, v));
            }
            if (raw.usTables && raw.usTables.services && raw.usTables.codes) usTables = raw.usTables;
        } catch (_) {}
    })();

    let saveCacheTimer = null;
    function persistCaches() {
        clearTimeout(saveCacheTimer);
        saveCacheTimer = setTimeout(() => {
            try {
                const manobraEntries = [...manobraMaeCache.entries()].slice(-600);
                const payload = {
                    savedAt: TODAY,
                    types: Object.fromEntries([...orderTypeCache.entries()].slice(-2000)),
                    ramal: Object.fromEntries(ramalCache),
                    manobraMae: Object.fromEntries(manobraEntries),
                    manobraMaeMiss: Object.fromEntries([...manobraMaeMissCache.entries()].slice(-600)),
                    teamJourneys: Object.fromEntries(teamJourneyCache),
                    usTables
                };
                localStorage.setItem(CACHE_KEY_V5, JSON.stringify(payload));
            } catch (_) {}
        }, 400);
    }

    function needsOrderFetch(osNum) {
        const c = ramalCache.get(osNum);
        if (!c || !c.setor) return true;
        if (c.origemCod === 'MANUAL' || c.origemCod === 'GDIS') return false;
        if (!Array.isArray(c.allCodes) || c.allCodes.length === 0) {
            const tries = emptyCodeRetries.get(osNum) || 0;
            if (tries < MAX_EMPTY_CODE_RETRIES) return true;
        }
        return false;
    }

    // =========================================================================
    // MOTOR DE CÁLCULO DE US (100% CONTRATO CEMIG)
    // =========================================================================

    function normalizeClosingCode(raw) {
        let s = String(raw || '').trim().toUpperCase().replace(',', '.');
        if (!s) return '';
        s = s.replace(/^0+(\d\.)/, '$1');
        if (/^\d+\.\d$/.test(s)) s += '0';
        return s;
    }

    function parseManualCodesInput(text) {
        return String(text || '').split(/[,;]+/).map(part => {
            const p = part.trim();
            const m = p.match(/^([A-Z0-9.]+)(?:\s*\((\d+)\))?$/i);
            if (!m) return null;
            const code = normalizeClosingCode(m[1]);
            const amount = m[2] ? parseInt(m[2], 10) : 1;
            return code ? { code, amount } : null;
        }).filter(Boolean);
    }

    function extractConclusionDate(orderJson) {
        const items = orderJson?.historicItems;
        if (Array.isArray(items) && items.length) {
            const pick = (pred) => {
                for (const h of items) {
                    if (h?.createdOn && pred(normalizeText(h.title || ''))) {
                        const d = new Date(h.createdOn);
                        if (!isNaN(d.getTime())) {
                            return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                        }
                    }
                }
                return '';
            };
            const dConcl = pick(t => t.includes('conclu'));
            if (dConcl) return dConcl;
            const dFin = pick(t => t.includes('finaliz'));
            if (dFin) return dFin;
        }
        return TODAY;
    }

    function extractExecutionHours(orderJson) {
        const items = orderJson?.historicItems;
        if (!Array.isArray(items) || !items.length) return 0;

        const sorted = items
            .filter(h => h && h.createdOn)
            .map(h => ({ title: normalizeText(h.title || ''), ts: Date.parse(h.createdOn), wf: h.workflowId || '' }))
            .filter(h => !isNaN(h.ts))
            .sort((a, b) => a.ts - b.ts);

        if (!sorted.length) return 0;

        let lastConclIdx = -1;
        for (let i = sorted.length - 1; i >= 0; i--) {
            if (sorted[i].title.includes('conclu')) { lastConclIdx = i; break; }
        }
        if (lastConclIdx === -1) return 0;

        const targetWf = sorted[lastConclIdx].wf;
        const wfItems = targetWf
            ? sorted.filter((h, idx) => idx <= lastConclIdx && h.wf === targetWf)
            : sorted.slice(0, lastConclIdx + 1);

        let totalMs = 0;
        let execStartTs = null;
        for (const ev of wfItems) {
            if (ev.title.includes('em execucao')) {
                if (execStartTs === null) execStartTs = ev.ts;
            } else if (execStartTs !== null) {
                if (ev.ts > execStartTs) totalMs += (ev.ts - execStartTs);
                execStartTs = null;
            }
        }

        if (totalMs === 0) {
            const conclTs = wfItems[wfItems.length - 1].ts;
            for (let i = wfItems.length - 2; i >= 0; i--) {
                if (wfItems[i].title.includes('acionad')) {
                    if (conclTs > wfItems[i].ts) totalMs = conclTs - wfItems[i].ts;
                    break;
                }
            }
        }

        return totalMs > 0 ? Number((totalMs / 3600000).toFixed(4)) : 0;
    }

    function extractManobraMae(orderJson) {
        if (!Array.isArray(orderJson?.requestFormData)) return '';
        const field = orderJson.requestFormData.find(f => normalizeText(f?.name || '').includes('numero da manobra'));
        if (!field || !field.value) return '';
        const val = String(field.value).trim();
        const m = val.match(/\b(\d{7,12})\b/);
        return m ? m[1] : '';
    }

    function isClosedByGdisWithoutForm(orderJson) {
        const items = orderJson?.historicItems;
        if (!Array.isArray(items) || !items.length) return false;
        const currentWf = orderJson.workflowId || items[0]?.workflowId || '';
        const relevant = currentWf ? items.filter(h => !h?.workflowId || h.workflowId === currentWf) : items;

        let hasGdisFinal = false;
        let hasConclForm = false;
        for (const h of relevant) {
            const title = normalizeText(h?.title || '');
            const author = normalizeText(h?.author || '');
            if (title.includes('finaliz') && author.includes('gdis')) hasGdisFinal = true;
            if (title.includes('conclu') && (h?.formId || h?.formInstanceId)) hasConclForm = true;
        }
        return hasGdisFinal && !hasConclForm;
    }

    function isTransferenciaDispositivo(orderJson) {
        const items = orderJson?.historicItems;
        if (!Array.isArray(items) || !items.length) return false;
        const currentWf = orderJson.workflowId || items[0]?.workflowId || '';
        const relevant = currentWf ? items.filter(h => !h?.workflowId || h.workflowId === currentWf) : items;

        let hasTransf = false;
        let hasConcluida = false;
        for (const h of relevant) {
            const title = normalizeText(h?.title || '');
            if (title.includes('transf') && title.includes('dispositivo')) hasTransf = true;
            if (title.includes('conclu')) hasConcluida = true;
        }
        return hasTransf && !hasConcluida;
    }

    function resolveCodMultiplier(row, isCod) {
        if (!isCod) return 1;
        if (row && row.multCod !== undefined && row.multCod !== null) return Number(row.multCod) || 1;
        if (row && row.csi > 0 && row.cod > 0) return row.cod / row.csi;
        return 1.2;
    }

    function getHourlyRate(eletricistas, equipeNome, codeRow) {
        const nElec = Number(eletricistas) || 2;
        if (nElec === 1) {
            const nomeNorm = normalizeText(equipeNome || '');
            return nomeNorm.includes('moto') ? HOURLY_RATE_MOTO_1E : HOURLY_RATE_CAMINHONETE_1E;
        }
        return (codeRow && codeRow.csi > 0) ? codeRow.csi : HOURLY_RATE_CAMINHONETE_2E;
    }

    function sumCodesTable11(codesList, isCod, isRural, isMoto) {
        let total = 0;
        codesList.forEach(c => {
            const codeKey = normalizeClosingCode(c.code);
            const row = usTables.codes?.[codeKey];
            if (!row || !row.csi) return;
            const mCod = resolveCodMultiplier(row, isCod);
            const mRural = isRural ? (row.multRural !== undefined ? row.multRural : 1.2) : 1;
            const mMoto = isMoto ? (row.multMoto !== undefined ? row.multMoto : 0.7) : 1;
            const amount = Number(c.amount) || 1;
            total += row.csi * amount * mCod * mRural * mMoto;
        });
        return Number(total.toFixed(4));
    }

    function calculateOrderUS({ tipo, setor, area, eletricistas, produtiva, allCodes, execHours, equipeNome }) {
        const cleanTipo = String(tipo || '').trim().toUpperCase();
        const isCod = String(setor || '').toUpperCase() === 'COD';
        const isRural = String(area || '').toUpperCase() === 'R';
        const isMoto = Number(eletricistas) === 1;
        const hours = Number(execHours) || 0;
        const codesArr = Array.isArray(allCodes) ? allCodes : [];

        if (produtiva === false && codesArr.length === 0) {
            return { us: 0, usRule: 'IMPRODUTIVA' };
        }

        const hasTransfCode = codesArr.some(c => normalizeClosingCode(c.code) === '0.06');
        if (hasTransfCode) {
            const row = usTables.codes?.['0.06'];
            if (!row || !row.csi) return { us: 0, usRule: 'TRANSF_DISP' };
            const mCod = resolveCodMultiplier(row, isCod);
            const mRural = isRural ? (row.multRural !== undefined ? row.multRural : 1.2) : 1;
            const mMoto = isMoto ? (row.multMoto !== undefined ? row.multMoto : 0.7) : 1;
            return { us: Number((row.csi * mCod * mRural * mMoto).toFixed(4)), usRule: 'TRANSF_DISP' };
        }

        const hasHourlyCode = codesArr.some(c => HOURLY_US_CODES.has(normalizeClosingCode(c.code)));
        if (hasHourlyCode) {
            let totalHora = 0;
            codesArr.forEach(c => {
                const codeKey = normalizeClosingCode(c.code);
                const row = usTables.codes?.[codeKey];
                if (HOURLY_US_CODES.has(codeKey)) {
                    totalHora += getHourlyRate(eletricistas, equipeNome, row) * hours;
                } else if (row && row.csi > 0) {
                    const mCod = resolveCodMultiplier(row, isCod);
                    const mRural = isRural ? (row.multRural !== undefined ? row.multRural : 1.2) : 1;
                    const mMoto = isMoto ? (row.multMoto !== undefined ? row.multMoto : 0.7) : 1;
                    totalHora += row.csi * (Number(c.amount) || 1) * mCod * mRural * mMoto;
                }
            });
            return { us: Number(totalHora.toFixed(4)), usRule: 'HORA' };
        }

        const srv = usTables.services?.[cleanTipo];
        if (srv && srv.csi > 0) {
            if (codesArr.length > 0) {
                const paidCodes = [];
                const zeroTranspCodes = [];
                codesArr.forEach(c => {
                    const ck = normalizeClosingCode(c.code);
                    const row = usTables.codes?.[ck];
                    const csiVal = row ? Number(row.csi) || 0 : 0;
                    if (csiVal > 0) paidCodes.push(c);
                    else if (TRANSPOSITION_CODES.has(ck)) zeroTranspCodes.push(c);
                });

                const singlePaidIsTransp =
                    paidCodes.length === 1 &&
                    TRANSPOSITION_CODES.has(normalizeClosingCode(paidCodes[0].code));
                const onlyZeroTransp = paidCodes.length === 0 && zeroTranspCodes.length > 0;

                if (singlePaidIsTransp || onlyZeroTransp) {
                    return { us: sumCodesTable11(paidCodes, isCod, isRural, isMoto), usRule: 'TRANSPOSICAO' };
                }
            }

            const mCod = resolveCodMultiplier(srv, isCod);
            const mRural = isRural ? (srv.multRural !== undefined ? srv.multRural : 1.2) : 1;
            const mMoto = isMoto ? (srv.multMoto !== undefined ? srv.multMoto : 0.7) : 1;
            return { us: Number((srv.csi * mCod * mRural * mMoto).toFixed(4)), usRule: 'FIXO' };
        }

        const total = sumCodesTable11(codesArr, isCod, isRural, isMoto);
        return { us: total, usRule: produtiva === false ? 'IMPROD_TAB11' : 'SOMA' };
    }

    function getOrderUS(item, info) {
        if (!info) return 0;
        const tipo = orderTypeCache.get(item.os) || item.tipo || '';
        const isProd = item.produtiva !== false && info.produtiva !== false;
        if (info.setor && (Object.keys(usTables.services || {}).length || Object.keys(usTables.codes || {}).length)) {
            return calculateOrderUS({
                tipo,
                setor: info.setor,
                area: info.area,
                eletricistas: info.eletricistas || item.eletricistas || 2,
                produtiva: isProd,
                allCodes: info.allCodes || [],
                execHours: info.execHours || 0,
                equipeNome: item.equipeNome || ''
            }).us;
        }
        return Number(info.us) || 0;
    }

    function formatUS(val) {
        return Number(val || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
    }

    function formatHours(h) {
        return `${Number(h || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}h`;
    }

    function resolveRamalMeters(info) {
        const materials = Array.isArray(info?.materials) ? info.materials : [];
        const codes = Array.isArray(info?.codes) ? info.codes : [];
        const matMeters = materials.reduce((acc, m) => acc + (Number(m.qty) || 0), 0);
        const croquiMeters = Number(info?.croquiMeters) || 0;
        const warnings = [];
        let effectiveMeters = 0;

        if (matMeters <= 1 && croquiMeters > 1) {
            effectiveMeters = croquiMeters;
            if (matMeters === 1) warnings.push('Mat: 1m → usado Croqui');
        } else if (matMeters > 1 && croquiMeters <= 1) {
            effectiveMeters = matMeters;
        } else if (matMeters > 1 && croquiMeters > 1) {
            effectiveMeters = matMeters;
            if (matMeters !== croquiMeters) warnings.push(`Divergência: Croqui ${croquiMeters}m`);
        } else {
            effectiveMeters = matMeters > 0 ? matMeters : (codes.length ? croquiMeters : 0);
        }

        if (effectiveMeters > RAMAL_OUTLIER_LIMIT) {
            warnings.push(`Acima de ${RAMAL_OUTLIER_LIMIT}m (verificar)`);
        }

        return { effectiveMeters, matMeters, croquiMeters, warnings };
    }

    // =========================================================================
    // EXCLUSÃO DE EQUIPES (BLACKLIST PERMANENTE)
    // =========================================================================

    const EXCLUDE_CONFIG_KEY = 'dt_excluded_teams_config_v1';
    let excludeConfig = { enabled: true, terms: [] };
    let allTimelineTeams = [];
    let hiddenTeamsCount = 0;

    (function loadExcludeConfig() {
        try {
            const saved = JSON.parse(localStorage.getItem(EXCLUDE_CONFIG_KEY) || '{}');
            if (typeof saved.enabled === 'boolean') excludeConfig.enabled = saved.enabled;
            if (Array.isArray(saved.terms)) {
                excludeConfig.terms = saved.terms.map(t => String(t).trim()).filter(Boolean);
            }
        } catch (_) {}
    })();

    function saveExcludeConfig() {
        try { localStorage.setItem(EXCLUDE_CONFIG_KEY, JSON.stringify(excludeConfig)); } catch (_) {}
    }

    function isTeamExcluded(group) {
        if (!excludeConfig.enabled || !excludeConfig.terms.length) return false;
        const haystack = normalizeText(`${group.name || ''} ${group.data?.vehicleNumber || ''} ${group.id || ''}`);
        return excludeConfig.terms.some(term => {
            const needle = normalizeText(term);
            return needle && haystack.includes(needle);
        });
    }

    function filterTimelinePayload(rawJson) {
        if (!rawJson || !Array.isArray(rawJson.groups) || !Array.isArray(rawJson.items)) return rawJson;

        allTimelineTeams = rawJson.groups
            .filter(g => g.treeLevel === 2)
            .map(g => ({
                id: String(g.id),
                name: g.name || g.data?.name || 'Sem nome',
                vehicle: g.data?.vehicleNumber || '',
                orderCount: Number(g.orderCount) || 0,
                excluded: isTeamExcluded(g)
            }))
            .sort((a, b) => a.name.localeCompare(b.name));

        const excludedIds = new Set(allTimelineTeams.filter(t => t.excluded).map(t => t.id));
        hiddenTeamsCount = excludedIds.size;
        if (!excludedIds.size) return rawJson;

        const keptOrderCounts = new Map();
        const filteredGroups = [];

        rawJson.groups.forEach(g => {
            if (g.treeLevel === 2 && !excludedIds.has(String(g.id))) {
                keptOrderCounts.set(String(g.id), Number(g.orderCount) || 0);
                filteredGroups.push(g);
            }
        });

        rawJson.groups.forEach(g => {
            if (g.treeLevel !== 2) {
                if (Array.isArray(g.nestedGroups)) {
                    const remainingNested = g.nestedGroups.filter(id => !excludedIds.has(String(id)));
                    if (!remainingNested.length) return;
                    const regionalOrders = remainingNested.reduce((sum, id) => sum + (keptOrderCounts.get(String(id)) || 0), 0);
                    filteredGroups.push({ ...g, nestedGroups: remainingNested, teams: remainingNested.length, orders: regionalOrders });
                } else {
                    filteredGroups.push(g);
                }
            }
        });

        const filteredItems = rawJson.items.filter(it => !excludedIds.has(String(it.group)));
        let totalKeptOrders = 0;
        keptOrderCounts.forEach(c => { totalKeptOrders += c; });

        return {
            ...rawJson,
            groups: filteredGroups,
            items: filteredItems,
            workUnitTotal: keptOrderCounts.size,
            workUnitCount: keptOrderCounts.size,
            orderCount: totalKeptOrders
        };
    }

    function triggerNativeGanttRefresh() {
        const refreshIcon = document.querySelector('div[app-topbar] i.pi-refresh');
        const btn = refreshIcon ? refreshIcon.closest('a, button') : null;
        if (btn) btn.click();
    }

    // =========================================================================
    // SINCRONIZAÇÃO COM GOOGLE SHEETS v5.2 (NUVEM)
    // =========================================================================

    let cloudStatus = CLOUD_API_URL ? 'Aguardando sync...' : 'Nuvem não configurada';
    let lastLiveGanttPush = 0;

    function isCloudEnabled() {
        return Boolean(CLOUD_API_URL && CLOUD_API_URL.startsWith('http'));
    }

    function syncFromCloud(includeTables = true, includeLive = true) {
        if (!isCloudEnabled()) return Promise.resolve(false);

        return new Promise((resolve) => {
            const url = `${CLOUD_API_URL}?token=${encodeURIComponent(CLOUD_API_TOKEN)}&action=sync&days=3&tables=${includeTables ? '1' : '0'}&live=${includeLive ? '1' : '0'}`;
            GM_xmlhttpRequest({
                method: 'GET',
                url,
                timeout: 15000,
                onload: (res) => {
                    try {
                        const data = JSON.parse(res.responseText);
                        if (!data.ok) {
                            cloudStatus = `⚠️ Nuvem: ${data.error || 'erro'}`;
                            resolve(false);
                            return;
                        }
                        if (data.types) {
                            Object.entries(data.types).forEach(([os, tipo]) => {
                                if (!orderTypeCache.has(os)) orderTypeCache.set(os, tipo);
                            });
                        }
                        if (data.manobraMae) {
                            Object.entries(data.manobraMae).forEach(([os, mae]) => {
                                if (mae && mae !== '-' && !manobraMaeCache.has(os)) manobraMaeCache.set(os, mae);
                            });
                        }
                        if (data.orders) {
                            Object.entries(data.orders).forEach(([os, info]) => {
                                const cur = ramalCache.get(os);
                                const curIsManual = cur && cur.origemCod === 'MANUAL';
                                const newIsManual = info.origemCod === 'MANUAL';
                                if (!cur || newIsManual || (!curIsManual && (!cur.setor || (!cur.allCodes?.length && info.allCodes?.length)))) {
                                    ramalCache.set(os, info);
                                }
                            });
                        }
                        if (data.usTables && data.usTables.services && data.usTables.codes) {
                            usTables = data.usTables;
                        }
                        if (Array.isArray(data.liveOcorrencias)) {
                            liveOcorrenciasCache = data.liveOcorrencias;
                            rebuildLiveOcorrenciasIndex();
                        }
                        persistCaches();
                        cloudStatus = `☁️ Nuvem OK (${data.osCount || 0} OSs / 3d)`;
                        scanGanttDOM();
                        renderBar();
                        updateGanttTeamUSBages();
                        resolve(true);
                    } catch (_) {
                        cloudStatus = '⚠️ Erro ao ler nuvem';
                        resolve(false);
                    }
                },
                onerror: () => { cloudStatus = '⚠️ Sem conexão com nuvem'; resolve(false); },
                ontimeout: () => { cloudStatus = '⚠️ Tempo esgotado na nuvem'; resolve(false); }
            });
        });
    }

    function pushRecordsToCloud(records) {
        const filtered = (records || []).filter(r => ALLOWED_POLOS.has(String(r.polo || r.regional || '').toUpperCase()));
        if (!isCloudEnabled() || !filtered.length) return Promise.resolve(true);

        return new Promise((resolve) => {
            GM_xmlhttpRequest({
                method: 'POST',
                url: CLOUD_API_URL,
                headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                data: JSON.stringify({
                    token: CLOUD_API_TOKEN,
                    action: 'save_os',
                    records: filtered
                }),
                timeout: 20000,
                onload: (res) => {
                    try {
                        const data = JSON.parse(res.responseText);
                        if (data.ok) {
                            cloudStatus = `☁️ Nuvem sincronizada (+${data.savedOS || 0} OSs)`;
                            resolve(true);
                        } else {
                            cloudStatus = `⚠️ Nuvem: ${data.error || 'erro ao salvar'}`;
                            resolve(false);
                        }
                    } catch (_) { resolve(false); }
                },
                onerror: () => resolve(false),
                ontimeout: () => resolve(false)
            });
        });
    }

    function pushLiveGanttToCloud(force = false) {
        if (!isCloudEnabled() || !activeTimelinePolos.length) return;
        const now = Date.now();
        if (!force && now - lastLiveGanttPush < 45000) return;
        lastLiveGanttPush = now;

        const items = allGanttOrders
            .filter(it => ALLOWED_POLOS.has(it.regional))
            .map(it => {
                const info = ramalCache.get(it.os);
                const codigosStr = info && Array.isArray(info.allCodes)
                    ? info.allCodes.map(c => c.amount > 1 ? `${c.code}(${c.amount})` : c.code).join(', ')
                    : '';
                return {
                    os: it.os,
                    manobraMae: (manobraMaeCache.get(it.os) && manobraMaeCache.get(it.os) !== '-')
                        ? manobraMaeCache.get(it.os) : '',
                    tipo: orderTypeCache.get(it.os) || it.tipo || '',
                    equipe: it.equipe,
                    regional: it.regional,
                    status: it.status,
                    produtiva: it.produtiva,
                    codigos: codigosStr
                };
            });

        const teams = allGanttTeams.filter(t => ALLOWED_POLOS.has(t.polo));

        GM_xmlhttpRequest({
            method: 'POST',
            url: CLOUD_API_URL,
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            data: JSON.stringify({
                token: CLOUD_API_TOKEN,
                action: 'push_live_gantt',
                activePolos: activeTimelinePolos,
                isSubFiltered: timelineIsSubFiltered,
                items,
                teams
            }),
            timeout: 15000,
            onload: (res) => {
                try {
                    const data = JSON.parse(res.responseText);
                    if (data.ok) {
                        const polosTxt = (data.activePolos || activeTimelinePolos).join('/');
                        console.info(`[Digiteam Live] [${polosTxt}${timelineIsSubFiltered ? ' - parcial' : ''}] Enviado: ${data.savedLiveGantt || 0} OSs | ${data.savedEquipes || 0} equipes.`);
                    } else {
                        lastLiveGanttPush = 0;
                        console.warn('[Digiteam Live] Erro do Apps Script:', data.error);
                    }
                } catch (_) {
                    lastLiveGanttPush = 0;
                }
            },
            onerror: () => { lastLiveGanttPush = 0; },
            ontimeout: () => { lastLiveGanttPush = 0; }
        });
    }

    // =========================================================================
    // CONTROLE DE RITMO (ANTI-ALERTA)
    // =========================================================================

    const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
    const humanDelay = () => sleep(300 + Math.floor(Math.random() * 300));

    const capturedHeaders = { 'digiteamrequestchannel': 'WEB' };
    const fetchingSet = new Set();
    let rateLimited = false;

    let hasTimelineJson = false;
    let dadosAtuais = { falha: [], autodespacho: [], reprovada: [] };
    let finalizadasAtuais = [];     // Somente SJ e LF (Finalizada, Concluída e Inconsistência)
    let allGanttOrders = [];        // Somente SJ e LF (ponte Live_Gantt + Críticas)
    let allGanttTeams = [];         // Somente SJ e LF (ponte Equipes_Do_Dia)
    let activeTimelinePolos = [];   // Polos selecionados no filtro do Digiteam (ex: ['SJ'], ['LF'], ['SJ','LF'])
    let timelineIsSubFiltered = false; // true se o usuário filtrou por viatura/equipe específica
    let debounceTimer = null;
    let bgScanRunning = false;
    let bgScanTimer = null;
    let initialBgScanScheduled = false;
    let autoDateAttempted = false;
    let autoDateRunning = false;
    let autoRefreshAttempted = false;
    let autoRefreshRunning = false;
    let manualEditTargetOs = null;

    async function fetchJsonWithRetry(url) {
        for (let attempt = 1; attempt <= 2; attempt++) {
            const headers = getAuthHeaders();
            try {
                const res = await pageWin.fetch(url, { method: 'GET', headers, credentials: 'include' });
                if (res.status === 429) { rateLimited = true; return { ok: false, status: 429, data: null }; }
                if (res.ok) return { ok: true, status: res.status, data: await res.json() };
                if (attempt < 2) { await sleep(1000); continue; }
                return { ok: false, status: res.status, data: null };
            } catch (_) {
                if (attempt < 2) { await sleep(1000); continue; }
                return { ok: false, status: 0, data: null };
            }
        }
        return { ok: false, status: 0, data: null };
    }

    // =========================================================================
    // AUTO-FILTRO 6 MESES & AUTO-ATUALIZAÇÃO 1 MIN
    // =========================================================================

    const MONTH_NAME_TO_IDX = {
        'janeiro': 0, 'january': 0, 'jan': 0, 'fevereiro': 1, 'february': 1, 'fev': 1, 'feb': 1,
        'março': 2, 'marco': 2, 'march': 2, 'mar': 2, 'abril': 3, 'april': 3, 'abr': 3, 'apr': 3,
        'maio': 4, 'may': 4, 'mai': 4, 'junho': 5, 'june': 5, 'jun': 5, 'julho': 6, 'july': 6, 'jul': 6,
        'agosto': 7, 'august': 7, 'ago': 7, 'aug': 7, 'setembro': 8, 'september': 8, 'set': 8, 'sep': 8,
        'outubro': 9, 'october': 9, 'oct': 9, 'out': 9, 'novembro': 10, 'november': 10, 'nov': 10,
        'dezembro': 11, 'december': 11, 'dez': 11, 'dec': 11
    };

    function getSixMonthRange() {
        const now = new Date();
        const start = new Date(now.getFullYear(), now.getMonth() - 5, 1);
        const end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
        const fmt = (d) => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
        return {
            start, end,
            startAttr: `${start.getFullYear()}-${start.getMonth()}-${start.getDate()}`,
            endAttr: `${end.getFullYear()}-${end.getMonth()}-${end.getDate()}`,
            expectedText: `${fmt(start)} - ${fmt(end)}`
        };
    }

    async function waitForElement(getter, timeoutMs = 2000, stepMs = 80) {
        const start = Date.now();
        while (Date.now() - start < timeoutMs) {
            const el = getter();
            if (el) return el;
            await sleep(stepMs);
        }
        return null;
    }

    function findRightDateSelect() {
        const selects = Array.from(document.querySelectorAll('p-select'));
        const dateKeywords = /(hoje|ontem|semana|m[eê]s|intervalo|dias|per[ií]odo|todos|data)/i;
        for (const sel of selects) {
            const rect = sel.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0 || rect.left <= window.innerWidth * 0.45) continue;
            const text = (sel.querySelector('.p-select-label')?.textContent || '').trim();
            if (dateKeywords.test(text)) return sel;
        }
        return null;
    }

    function findRangeDatepickerInput() {
        for (const pk of document.querySelectorAll('p-datepicker[selectionmode="range"]')) {
            const rect = pk.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) {
                const inp = pk.querySelector('input.p-datepicker-input');
                if (inp) return inp;
            }
        }
        return null;
    }

    function readCalendarMonthYear(panel) {
        const mText = (panel.querySelector('.p-datepicker-select-month')?.textContent || '').trim().toLowerCase();
        const yText = (panel.querySelector('.p-datepicker-select-year')?.textContent || '').trim();
        const month = MONTH_NAME_TO_IDX[mText];
        const year = parseInt(yText, 10);
        return (month === undefined || isNaN(year)) ? null : { month, year };
    }

    async function navigateCalendarTo(panel, targetYear, targetMonth) {
        for (let guard = 0; guard < 24; guard++) {
            const cur = readCalendarMonthYear(panel);
            if (!cur) return false;
            const diff = (targetYear * 12 + targetMonth) - (cur.year * 12 + cur.month);
            if (diff === 0) return true;
            const btn = diff < 0
                ? panel.querySelector('button.p-datepicker-prev-button')
                : panel.querySelector('button.p-datepicker-next-button');
            if (!btn) return false;
            btn.click();
            await sleep(70);
        }
        return false;
    }

    async function applySixMonthDateFilter(force = false) {
        if (autoDateRunning) return false;
        if (!force && autoDateAttempted) return false;
        const dateSelect = findRightDateSelect();
        let rangeInput = findRangeDatepickerInput();
        if (!dateSelect && !rangeInput) return false;

        autoDateRunning = true;
        try {
            const range = getSixMonthRange();
            if (dateSelect) {
                const currentLabel = (dateSelect.querySelector('.p-select-label')?.textContent || '').trim().toLowerCase();
                if (currentLabel !== 'intervalo') {
                    (dateSelect.querySelector('.p-select-dropdown') || dateSelect).click();
                    const intervaloOpt = await waitForElement(() => {
                        const opts = document.querySelectorAll('li.p-select-option, [role="option"]');
                        return Array.from(opts).find(o => o.textContent.trim().toLowerCase() === 'intervalo');
                    }, 1500);
                    if (!intervaloOpt) {
                        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                        return false;
                    }
                    intervaloOpt.click();
                    await sleep(200);
                }
            }
            rangeInput = await waitForElement(() => findRangeDatepickerInput(), 2000);
            if (!rangeInput) return false;
            if (!force && (rangeInput.value || '').replace(/\s+/g, '') === range.expectedText.replace(/\s+/g, '')) {
                autoDateAttempted = true;
                return true;
            }
            rangeInput.click();
            const panel = await waitForElement(() => document.querySelector('.p-datepicker-panel'), 1500);
            if (!panel) return false;
            if (!await navigateCalendarTo(panel, range.start.getFullYear(), range.start.getMonth())) return false;
            const startDayEl = panel.querySelector(`span.p-datepicker-day:not(.p-disabled)[data-date="${range.startAttr}"]`);
            if (!startDayEl) return false;
            startDayEl.click();
            await sleep(120);
            if (!await navigateCalendarTo(panel, range.end.getFullYear(), range.end.getMonth())) return false;
            const endDayEl = panel.querySelector(`span.p-datepicker-day:not(.p-disabled)[data-date="${range.endAttr}"]`);
            if (!endDayEl) return false;
            endDayEl.click();
            await sleep(150);
            if (document.querySelector('.p-datepicker-panel')) document.body.click();
            autoDateAttempted = true;
            return true;
        } catch (_) {
            return false;
        } finally {
            autoDateRunning = false;
        }
    }

    function findAutoRefreshSelect() {
        const isRefreshLabel = (txt) => {
            const norm = normalizeText(txt);
            return norm.includes('nao atualizar') || /^\d+\s*(min|seg)/.test(norm);
        };
        const byId = document.getElementById('pn_id_155');
        if (byId) {
            const container = byId.closest('p-select, p-dropdown, .p-select, .p-dropdown') || byId;
            const rect = container.getBoundingClientRect();
            const labelEl = container.querySelector('.p-select-label, .p-dropdown-label, [role="combobox"]');
            if (rect.width > 0 && rect.height > 0 && isRefreshLabel(labelEl?.textContent || container.textContent || '')) {
                return container;
            }
        }
        for (const el of document.querySelectorAll('p-select, p-dropdown, .p-select, .p-dropdown, [role="combobox"]')) {
            const container = el.closest('p-select, p-dropdown, .p-select, .p-dropdown') || el;
            const rect = container.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) continue;
            const labelEl = container.querySelector('.p-select-label, .p-dropdown-label') || el;
            if (isRefreshLabel(labelEl?.textContent || '')) return container;
        }
        return null;
    }

    async function applyAutoRefresh1Min(force = false) {
        if (autoRefreshRunning || autoDateRunning) return false;
        if (!force && autoRefreshAttempted) return false;
        const refreshSelect = findAutoRefreshSelect();
        if (!refreshSelect) return false;

        autoRefreshRunning = true;
        try {
            const labelEl = refreshSelect.querySelector('.p-select-label, .p-dropdown-label, [role="combobox"]') || refreshSelect;
            if (/\b1\s*min/.test(normalizeText(labelEl.textContent || ''))) {
                autoRefreshAttempted = true;
                return true;
            }
            (refreshSelect.querySelector('.p-select-dropdown, .p-dropdown-trigger, [role="combobox"]') || refreshSelect).click();
            const opt1Min = await waitForElement(() => {
                const opts = document.querySelectorAll('li.p-select-option, li.p-dropdown-item, [role="option"]');
                return Array.from(opts).find(o => /\b1\s*min/.test(normalizeText(o.textContent || '')));
            }, 1500);
            if (!opt1Min) {
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                return false;
            }
            opt1Min.click();
            await sleep(150);
            autoRefreshAttempted = true;
            return true;
        } catch (_) {
            return false;
        } finally {
            autoRefreshRunning = false;
        }
    }

    // =========================================================================
    // PROCESSAMENTO DIRETO DO JSON DO TIMELINE (COM FILTRO ESTRITO SJ / LF)
    // =========================================================================

    function parseStartOfJourneyTime(raw) {
        if (!raw) return '';
        const str = String(raw).trim();
        if (/(Z|[+-]\d{2}:?\d{2})$/i.test(str)) {
            const dt = new Date(str);
            if (!isNaN(dt.getTime())) {
                return `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
            }
        }
        const isoLocal = str.match(/T(\d{2}:\d{2})/);
        if (isoLocal) return isoLocal[1];
        const hhmm = str.match(/^(\d{2}:\d{2})/);
        return hhmm ? hhmm[1] : '';
    }

    function extractTeamStartTime(group) {
        const d = group?.data || {};
        const candidates = [
            d.startOfJourney, d.startDate, d.loginDate, d.workStartDate, d.shiftStart,
            d.startTime, d.createdOn, d.checkinDate, group?.start
        ];
        for (const raw of candidates) {
            const parsed = parseStartOfJourneyTime(raw);
            if (parsed) return parsed;
        }
        return '';
    }

    function processTimelineJSON(json, reqMeta = null) {
        if (!json || !Array.isArray(json.groups) || !Array.isArray(json.items)) return;

        // 1. Descobre quais polos (SJ / LF) o despachante selecionou no filtro da tela
        const hasExplicitOrgFilter = Boolean(reqMeta && Array.isArray(reqMeta.organizationIdList) && reqMeta.organizationIdList.length > 0);
        let detectedPolos = [];
        if (hasExplicitOrgFilter) {
            detectedPolos = [...new Set(
                reqMeta.organizationIdList.map(id => ORG_ID_TO_POLO[Number(id)]).filter(Boolean)
            )];
        }
        timelineIsSubFiltered = Boolean(
            (reqMeta?.workUnitIdList && reqMeta.workUnitIdList.length > 0) ||
            (reqMeta?.vehicleIdList && reqMeta.vehicleIdList.length > 0)
        );

        const teamToParentName = new Map();
        const teamToParentOrgId = new Map();
        json.groups.forEach(g => {
            if (g.treeLevel !== 2 && Array.isArray(g.nestedGroups)) {
                const pName = g.name || g.content || g.data?.name || '';
                const pOrgId = g.data?.organizationId ?? g.organizationId ?? null;
                g.nestedGroups.forEach(childId => {
                    const cid = String(childId);
                    teamToParentName.set(cid, pName);
                    if (pOrgId !== null) teamToParentOrgId.set(cid, pOrgId);
                });
            }
        });

        const groupMap = new Map();
        const groupFullNameMap = new Map();
        const groupRegionalMap = new Map();
        const groupElecMap = new Map();
        const teamsMap = new Map();
        const inferredPolos = new Set();

        json.groups.forEach(g => {
            if (g.treeLevel === 2 && g.id) {
                const gid = String(g.id);
                const fullName = g.name || g.data?.name || 'Equipe desconhecida';
                const parentName = teamToParentName.get(gid) || '';
                const orgId = g.data?.organizationId ?? g.organizationId ?? teamToParentOrgId.get(gid) ?? null;
                const frota = extractTeamNumber(g.data?.vehicleNumber, fullName);
                const polo = extractRegionalLabel(parentName, fullName, orgId);
                const css = String(g.data?.cssClass || '').toLowerCase();
                const isOnline = !css.includes('_off') && !css.includes('offline');

                groupFullNameMap.set(gid, fullName);
                groupMap.set(gid, frota);
                groupRegionalMap.set(gid, polo);
                groupElecMap.set(gid, css === 'iconmoon-agent_on' ? 1 : 2);

                // Apenas equipes de SJ e LF entram na gestão/nuvem
                if (ALLOWED_POLOS.has(polo) && frota && frota !== 'Equipe desconhecida') {
                    inferredPolos.add(polo);
                    const cachedHora = teamJourneyCache.get(gid) || '';
                    const horaInicio = (cachedHora && cachedHora !== '-') ? cachedHora : extractTeamStartTime(g);
                    teamsMap.set(frota, {
                        workUnitId: gid,
                        frota,
                        polo,
                        horarioInicio: horaInicio,
                        online: isOnline
                    });
                }
            }
        });

        activeTimelinePolos = hasExplicitOrgFilter ? detectedPolos : [...inferredPolos];

        const resultado = { falha: [], autodespacho: [], reprovada: [] };
        const finalizadas = [];
        const allOrders = [];

        json.items.forEach(item => {
            if (item.eventType !== 'ORDER' || !item.orderCode) return;

            const osNum = String(item.orderCode).trim();
            const gid = String(item.group);
            const equipe = groupMap.get(gid) || 'Equipe desconhecida';
            const equipeNome = groupFullNameMap.get(gid) || equipe;
            const regional = groupRegionalMap.get(gid) || 'OUTROS';
            const eletricistas = groupElecMap.get(gid) || 2;
            const cls = String(item.className || '');
            const isInconsistencia =
                cls.includes('inconsisten') ||
                item.inconsistency === true ||
                item.orderSubStatus === 'INCONSISTENCY';
            const status = isInconsistencia ? 'Inconsistência' : (STATUS_MAP[cls] || 'Outro');
            const tipo = orderTypeCache.get(osNum) || '';
            const produtiva = item.productivity !== 'UNPRODUCTIVE';

            // Bloqueio estrito: ignora completamente OSs de outros polos da Cemig (não baixa nem grava)
            if (!ALLOWED_POLOS.has(regional)) return;

            allOrders.push({ os: osNum, tipo, equipe, equipeNome, regional, status, produtiva });

            const isDoneInField = cls === 'order-finalized' || cls === 'order-concluded' || isInconsistencia;
            if (isDoneInField) {
                const statusOS = cls === 'order-finalized'
                    ? 'FINALIZADA'
                    : (isInconsistencia ? 'INCONSISTENCIA' : 'CONCLUIDA');
                finalizadas.push({ os: osNum, tipo, equipe, equipeNome, regional, eletricistas, produtiva, statusOS });
            }

            if (item.orderSubStatus === 'NOT_DELIVERED' || item.orderSubStatus === 'FAILED' || item.orderSubStatus === 'ERROR') {
                resultado.falha.push({ os: osNum, tipo, equipe, equipeNome, regional, status, tag: 'falha' });
            }
            if (item.allocatedByAutomaticDispatchJob === true) {
                resultado.autodespacho.push({ os: osNum, tipo, equipe, equipeNome, regional, status, tag: 'autodespacho' });
            }
            if (!produtiva) {
                const reason = item.productivityReason ? ` (${item.productivityReason.trim()})` : '';
                resultado.reprovada.push({ os: osNum, tipo, equipe, equipeNome, regional, status: `${status}${reason}`, tag: 'reprovada' });
            }
        });

        hasTimelineJson = true;
        dadosAtuais = resultado;
        finalizadasAtuais = finalizadas;
        allGanttOrders = allOrders;
        allGanttTeams = [...teamsMap.values()];
        renderBar();
        updateGanttTeamUSBages();
        pushLiveGanttToCloud(false);

        if (!initialBgScanScheduled && (finalizadas.length > 0 || allGanttTeams.length > 0)) {
            initialBgScanScheduled = true;
            setTimeout(() => runBackgroundScan(false), 4000);
        }
    }

    // =========================================================================
    // CAPTURA DE TIPOS E HEADERS
    // =========================================================================

    function registerOrderType(osNum, typeCode) {
        if (!osNum || !typeCode) return;
        const cleanOs = String(osNum).trim();
        const cleanType = String(typeCode).trim().toUpperCase();
        if (/^\d{6,12}$/.test(cleanOs) && /^[A-Z]{2,4}[A-Z0-9]{0,2}$/.test(cleanType)) {
            if (orderTypeCache.get(cleanOs) !== cleanType) {
                orderTypeCache.set(cleanOs, cleanType);
                persistCaches();
                document.querySelectorAll(`.dt-os-link[data-os="${cleanOs}"]`).forEach(el => {
                    el.textContent = `${cleanType} ${cleanOs}`;
                });
            }
        }
    }

    function harvestTypesFromJSON(data, fallbackOs = null) {
        if (!data || typeof data !== 'object') return;
        const stack = [data];
        let visited = 0;

        while (stack.length && visited < 20000) {
            const node = stack.pop();
            visited++;
            if (!node || typeof node !== 'object') continue;
            if (Array.isArray(node)) { for (let i = 0; i < node.length; i++) stack.push(node[i]); continue; }

            for (const txt of [node.code, node.orderCode, node.externalCode, node.number, node.title, node.tooltip, node.label]) {
                if (typeof txt === 'string') {
                    const match = txt.match(/\b([A-Z]{2,4}[A-Z0-9]{0,2})\s+(\d{6,12})\b/i);
                    if (match) registerOrderType(match[2], match[1]);
                }
            }

            const rawCode = node.code || node.orderCode || node.externalCode || node.number || fallbackOs;
            if (rawCode && /^\d{6,12}$/.test(String(rawCode).trim())) {
                const tipo = node.orderType?.code || node.orderType?.acronym || node.type?.code ||
                    node.activityType?.code || node.serviceType?.code || node.orderTypeCode ||
                    node.typeCode || node.serviceType || node.prefix;
                if (tipo) registerOrderType(rawCode, tipo);
            }

            for (const key in node) {
                const val = node[key];
                if (val && typeof val === 'object') stack.push(val);
            }
        }
    }

    function getAuthHeaders() {
        const headers = { 'Accept': 'application/json', 'Accept-Language': 'pt-BR', ...capturedHeaders };
        if (!Object.keys(headers).some(k => k.toLowerCase() === 'authorization')) {
            for (const storage of [localStorage, sessionStorage]) {
                try {
                    for (let i = 0; i < storage.length; i++) {
                        const val = storage.getItem(storage.key(i)) || '';
                        const jwtMatch = val.match(/eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
                        if (jwtMatch) { headers['authorization'] = `Bearer ${jwtMatch[0]}`; return headers; }
                    }
                } catch (_) {}
            }
        }
        return headers;
    }

    function hookNetwork() {
        const XHR = pageWin.XMLHttpRequest;
        const origOpen = XHR.prototype.open;
        const origSetHeader = XHR.prototype.setRequestHeader;
        const origSend = XHR.prototype.send;
        const origResponseTextDesc = Object.getOwnPropertyDescriptor(XHR.prototype, 'responseText');
        const origResponseDesc = Object.getOwnPropertyDescriptor(XHR.prototype, 'response');
        const headersToCapture = new Set(['authorization', 'digiteamappsession', 'digiteamrequestchannel', 'x-client-id']);

        function getFilteredTimeline(xhr, asJson) {
            if (xhr.readyState !== 4 || xhr.status !== 200) {
                return asJson ? origResponseDesc.get.call(xhr) : origResponseTextDesc.get.call(xhr);
            }
            if (!xhr._dtProcessed) {
                xhr._dtProcessed = true;
                try {
                    const raw = xhr.responseType === 'json'
                        ? origResponseDesc.get.call(xhr)
                        : JSON.parse(origResponseTextDesc.get.call(xhr));
                    if (raw && Array.isArray(raw.groups) && Array.isArray(raw.items)) {
                        const filtered = filterTimelinePayload(raw);
                        xhr._dtFilteredObj = filtered;
                        xhr._dtFilteredText = JSON.stringify(filtered);
                        const reqMeta = xhr._dtTimelineReq || null;
                        setTimeout(() => processTimelineJSON(filtered, reqMeta), 0);
                    }
                } catch (_) {}
            }
            if (xhr._dtFilteredObj) {
                return (asJson && xhr.responseType === 'json') ? xhr._dtFilteredObj : xhr._dtFilteredText;
            }
            return asJson ? origResponseDesc.get.call(xhr) : origResponseTextDesc.get.call(xhr);
        }

        XHR.prototype.open = function (method, url) {
            this._dtUrl = String(url || '');
            this._dtProcessed = false;
            this._dtFilteredObj = null;
            this._dtFilteredText = null;
            this._dtTimelineReq = null;

            if (this._dtUrl.includes('/timeline') && origResponseTextDesc && origResponseDesc) {
                Object.defineProperty(this, 'responseText', { configurable: true, get: () => getFilteredTimeline(this, false) });
                Object.defineProperty(this, 'response', { configurable: true, get: () => getFilteredTimeline(this, true) });
            }
            return origOpen.apply(this, arguments);
        };

        XHR.prototype.setRequestHeader = function (header, value) {
            const h = String(header).toLowerCase();
            if (headersToCapture.has(h)) capturedHeaders[h] = value;
            return origSetHeader.apply(this, arguments);
        };

        XHR.prototype.send = function (body) {
            if (this._dtUrl && this._dtUrl.includes('/timeline') && typeof body === 'string') {
                try { this._dtTimelineReq = JSON.parse(body); } catch (_) {}
            }

            this.addEventListener('load', function () {
                try {
                    const ct = this.getResponseHeader('content-type') || '';
                    if (this.status === 200 && ct.includes('application/json')) {
                        if (this._dtUrl.includes('/timeline')) {
                            getFilteredTimeline(this, true);
                        } else if (this.responseText) {
                            const json = JSON.parse(this.responseText);
                            if (this._dtUrl.includes('/fsm/analytics/summary/') && json.workUnitId && json.startOfJourney) {
                                const hhmm = parseStartOfJourneyTime(json.startOfJourney);
                                if (hhmm) {
                                    teamJourneyCache.set(String(json.workUnitId), hhmm);
                                    persistCaches();
                                }
                            } else if (Array.isArray(json.groups) && Array.isArray(json.items)) {
                                const reqMeta = this._dtTimelineReq || null;
                                setTimeout(() => processTimelineJSON(filterTimelinePayload(json), reqMeta), 0);
                            } else {
                                setTimeout(() => harvestTypesFromJSON(json, null), 0);
                            }
                        }
                    }
                } catch (_) {}
            });
            return origSend.apply(this, arguments);
        };
    }

    hookNetwork();

    async function fetchMissingTypes(osList) {
        if (rateLimited) return;
        const missing = [...new Set(osList)].filter(os => !orderTypeCache.has(os) && !fetchingSet.has(os));
        for (const os of missing) {
            if (rateLimited) break;
            if (orderTypeCache.has(os)) continue;
            fetchingSet.add(os);
            try {
                const res = await fetchJsonWithRetry(`${ORDER_API_BASE}${os}`);
                if (res.ok && res.data) {
                    harvestTypesFromJSON(res.data, os);
                    const mae = extractManobraMae(res.data);
                    if (mae) { manobraMaeCache.set(os, mae); manobraMaeMissCache.delete(os); persistCaches(); }
                }
            } finally {
                fetchingSet.delete(os);
            }
            await humanDelay();
        }
    }

    // =========================================================================
    // EXTRAÇÃO DE FORMULÁRIO, RAMAL E US
    // =========================================================================

    function extractConclusionFormIds(orderJson) {
        const tier1 = [];
        const tier2 = [];
        const tier3 = [];

        if (Array.isArray(orderJson?.historicItems)) {
            for (const h of orderJson.historicItems) {
                const fId = h?.formId || h?.formInstanceId;
                if (!fId || !/^\d{5,12}$/.test(String(fId))) continue;
                const title = normalizeText(h?.title || '');
                if (title.includes('conclu') || title.includes('fechamento')) tier1.push(String(fId));
                else if (!title.includes('execucao') && !title.includes('cancel')) tier3.push(String(fId));
            }
        }

        if (Array.isArray(orderJson?.tasks)) {
            for (const t of orderJson.tasks) {
                const fId = t?.formUserId || t?.formId || t?.formInstanceId;
                if (!fId || !/^\d{5,12}$/.test(String(fId))) continue;
                const tName = normalizeText(t?.name || t?.description || '');
                if (tName.includes('controle de riscos') || tName.includes('analise de risco') || tName === 'apr') continue;
                if (tName.includes('fechamento') || tName.includes('conclu') || tName.includes('inspec')) tier2.push(String(fId));
                else tier3.push(String(fId));
            }
        }

        return [...new Set([...tier1, ...tier2, ...tier3])].slice(0, 5);
    }

    function parseRamalFromForm(formJson) {
        const codesFound = [];
        const allCodes = [];
        const materialsFound = [];
        const allMaterials = [];
        let croquiMeters = 0;

        const allFields = [];
        (formJson?.pages || []).forEach(page => {
            (page.items || []).forEach(item => {
                allFields.push(item);
                if (Array.isArray(item.fields)) item.fields.forEach(f => allFields.push(f));
            });
        });

        allFields.forEach(field => {
            const isCodigosField =
                field.name === 'CODIGOS' ||
                field.behavior?.type === 'CONCLUSAO_FECHAMENTO_GERAL' ||
                normalizeText(field.label || '').includes('codigos de conclusao');

            if (isCodigosField && Array.isArray(field.value)) {
                field.value.forEach(raw => {
                    try {
                        const arr = typeof raw === 'string' ? JSON.parse(raw) : raw;
                        if (Array.isArray(arr)) {
                            arr.forEach(c => {
                                const code = normalizeClosingCode(c.code);
                                if (!code) return;
                                allCodes.push({ code, amount: Number(c.amount) || 1 });
                                if (RAMAL_CLOSING_CODES.has(code)) codesFound.push(code);
                            });
                        }
                    } catch (_) {}
                });
            }

            if (field.name === 'MATERIAL' && Array.isArray(field.value)) {
                field.value.forEach(raw => {
                    try {
                        const row = typeof raw === 'string' ? JSON.parse(raw) : raw;
                        let matName = '';
                        let qty = 0;
                        (row?.items || []).forEach(sub => {
                            if (sub.name === 'MATERIAL_UTILIZADO') matName = String(sub.displayValue || '').trim();
                            if (sub.name === 'QUANTIDADE' || sub.name === 'QTD_MATERIAL' || sub.name === 'QUANT_MATERIAL') {
                                qty = parseFloat(sub.displayValue || (Array.isArray(sub.value) ? sub.value[0] : 0)) || 0;
                            }
                        });
                        if (matName && qty > 0) {
                            const codeMatch = matName.match(/^0*(\d+)\s*-/);
                            const matCode = codeMatch ? codeMatch[1] : '';
                            allMaterials.push({ code: matCode, name: matName, qty });
                            if (RAMAL_MATERIAL_CODES.has(matCode)) {
                                materialsFound.push({ code: matCode, name: matName, qty });
                            }
                        }
                    } catch (_) {}
                });
            }

            if (field.name === 'TAMANHO_RAMAL') {
                const val = parseFloat(field.displayValue || (Array.isArray(field.value) ? field.value[0] : 0)) || 0;
                if (val > 0) croquiMeters = val;
            }
        });

        const uniqueRamalCodes = [...new Set(codesFound)];
        const resolved = resolveRamalMeters({ materials: materialsFound, codes: uniqueRamalCodes, croquiMeters });
        const hasRamal = uniqueRamalCodes.length > 0 || materialsFound.length > 0;

        return {
            hasRamal,
            codes: uniqueRamalCodes,
            allCodes,
            materials: materialsFound,
            allMaterials,
            totalMeters: resolved.effectiveMeters,
            croquiMeters,
            alerta: resolved.warnings.join(' | ')
        };
    }

    async function fetchRamalForOrder(osNum, itemMeta = {}, force = false) {
        if (!force && !needsOrderFetch(osNum)) {
            return { info: ramalCache.get(osNum), isNew: false };
        }
        if (rateLimited) return null;

        try {
            const orderResp = await fetchJsonWithRetry(`${ORDER_API_BASE}${osNum}`);
            if (!orderResp.ok || !orderResp.data) return null;

            const orderJson = orderResp.data;
            harvestTypesFromJSON(orderJson, osNum);

            const mae = extractManobraMae(orderJson);
            if (mae) { manobraMaeCache.set(osNum, mae); manobraMaeMissCache.delete(osNum); }

            const orgName = String(orderJson.allocatedOrganization?.name || '').trim();
            const setor = /^CEMIG/i.test(orgName) ? 'COD' : 'CSI';

            let area = 'U';
            if (Array.isArray(orderJson.requestFormData)) {
                const areaField = orderJson.requestFormData.find(f => normalizeText(f.name) === 'tipo de area');
                if (areaField && String(areaField.value || '').trim().toUpperCase() === 'R') area = 'R';
            }

            let eletricistas = itemMeta.eletricistas || 2;
            if (orderJson.workUnit && Array.isArray(orderJson.workUnit.members)) {
                eletricistas = 1 + orderJson.workUnit.members.length;
            }

            const produtiva = itemMeta.produtiva !== false;
            const tipo = orderTypeCache.get(osNum) || orderJson.orderType?.code || itemMeta.tipo || '';
            const execHours = extractExecutionHours(orderJson);
            const dateConclusao = extractConclusionDate(orderJson);
            const isTransfDisp = isTransferenciaDispositivo(orderJson);
            const isGdisClosed = !isTransfDisp && isClosedByGdisWithoutForm(orderJson);

            const formIds = (isTransfDisp || isGdisClosed) ? [] : extractConclusionFormIds(orderJson);
            const combined = {
                date: dateConclusao,
                statusOS: itemMeta.statusOS || 'FINALIZADA',
                hasRamal: false,
                codes: [],
                allCodes: isTransfDisp ? [{ code: '0.06', amount: 1 }] : [],
                materials: [],
                allMaterials: [],
                totalMeters: 0,
                croquiMeters: 0,
                alerta: '',
                setor,
                area,
                eletricistas,
                produtiva,
                execHours,
                origemCod: isGdisClosed ? 'GDIS' : 'AUTO',
                diagNote: isGdisClosed ? 'Fechada direto pelo GDIS (sem formulário)' : ''
            };

            let anyFormFailed = false;
            for (const fId of formIds) {
                await sleep(150);
                const formResp = await fetchJsonWithRetry(`${FORM_API_BASE}${fId}`);
                if (!formResp.ok || !formResp.data) {
                    anyFormFailed = true;
                    if (rateLimited) break;
                    continue;
                }
                const parsed = parseRamalFromForm(formResp.data);
                combined.allCodes.push(...parsed.allCodes);
                combined.allMaterials.push(...parsed.allMaterials);
                if (parsed.hasRamal) {
                    combined.hasRamal = true;
                    combined.codes.push(...parsed.codes);
                    combined.materials.push(...parsed.materials);
                    combined.croquiMeters = Math.max(combined.croquiMeters, parsed.croquiMeters);
                }
                if (combined.allCodes.length > 0) break;
            }

            if (rateLimited || (anyFormFailed && combined.allCodes.length === 0)) return null;

            if (!isGdisClosed && combined.allCodes.length === 0) {
                const tries = (emptyCodeRetries.get(osNum) || 0) + 1;
                emptyCodeRetries.set(osNum, tries);
                combined.diagNote = formIds.length === 0
                    ? 'Sem formulário de conclusão no histórico'
                    : `Form(s) ${formIds.join(', ')} sem campo CODIGOS preenchido`;
            } else {
                emptyCodeRetries.delete(osNum);
            }

            combined.codes = [...new Set(combined.codes)];
            if (combined.hasRamal) {
                const resolved = resolveRamalMeters(combined);
                combined.totalMeters = resolved.effectiveMeters;
                combined.alerta = resolved.warnings.join(' | ');
            }

            const calc = calculateOrderUS({
                tipo,
                setor: combined.setor,
                area: combined.area,
                eletricistas: combined.eletricistas,
                produtiva: combined.produtiva,
                allCodes: combined.allCodes,
                execHours: combined.execHours,
                equipeNome: itemMeta.equipeNome || orderJson.workUnit?.name || ''
            });
            combined.us = calc.us;
            combined.usRule = calc.usRule;

            ramalCache.set(osNum, combined);
            persistCaches();
            return { info: combined, isNew: true };
        } catch (_) {
            return null;
        }
    }

    // =========================================================================
    // LOOP SILENCIOSO A CADA 1 MINUTO (SOMENTE SJ E LF)
    // =========================================================================

    async function runBackgroundScan(scanAll = false, onProgress = null, skipCloudRead = false) {
        if (bgScanRunning) return;
        bgScanRunning = true;
        rateLimited = false;

        try {
            if (!skipCloudRead && isCloudEnabled()) {
                await syncFromCloud(false, true);
            }

            const pendentes = skipCloudRead
                ? [...finalizadasAtuais]
                : finalizadasAtuais.filter(f => needsOrderFetch(f.os));

            if (pendentes.length) {
                const alvo = scanAll ? pendentes : pendentes.slice(0, AUTO_SCAN_BATCH_LIMIT);
                const total = finalizadasAtuais.length;
                let done = total - pendentes.length;
                const novosParaNuvem = [];

                for (const item of alvo) {
                    if (rateLimited) break;
                    const res = await fetchRamalForOrder(item.os, item, skipCloudRead);
                    if (res && res.isNew) {
                        novosParaNuvem.push({
                            os: item.os,
                            polo: item.regional,
                            tipo: orderTypeCache.get(item.os) || item.tipo || '',
                            equipe: item.equipe,
                            ...res.info
                        });
                    }
                    done++;
                    if (onProgress) onProgress(done, total, rateLimited);

                    if (novosParaNuvem.length >= 10 && isCloudEnabled()) {
                        pushRecordsToCloud(novosParaNuvem.splice(0, novosParaNuvem.length));
                    }

                    renderBar();
                    updateGanttTeamUSBages();
                    await humanDelay();
                }

                if (novosParaNuvem.length && isCloudEnabled()) {
                    await pushRecordsToCloud(novosParaNuvem);
                }
            }

            // Trava de irmãos de manobra (SJ/LF), sem aumentar requisições:
            // mesmo teto de MAE_FETCH_BUDGET buscas/varredura, mas mirando só
            // quem pode ser item irmão aberto de uma mãe do Painel.
            // Uma busca de detalhe traz Tipo + Mãe juntos.
            const hasOpenManobraInPanel = liveOcorrenciasCache.some(o => String(o.Tag || '').toUpperCase() === 'M');
            if (hasOpenManobraInPanel && !rateLimited && !scanAll) {
                const isOpenStatus = (st) => !['Finalizada', 'Concluída', 'Cancelada', 'Inconsistência'].includes(st);
                const tipoDe = (it) => (orderTypeCache.get(it.os) || it.tipo || '').toUpperCase();
                const maeDe = (it) => {
                    const m = manobraMaeCache.get(it.os);
                    return (m && m !== '-') ? m : '';
                };
                // Equipes que já têm item de manobra conhecido: irmão aberto
                // normalmente está com a mesma equipe.
                const equipesComManobra = new Set(
                    allGanttOrders
                        .filter(it => tipoDe(it).startsWith('MA') || maeDe(it))
                        .map(it => String(it.equipe || '').trim())
                        .filter(Boolean)
                );
                const missExpirado = (os) => {
                    const ts = manobraMaeMissCache.get(os) || 0;
                    return !ts || (Date.now() - ts) >= MAE_MISS_TTL_MS;
                };
                const prioridade = (it) => {
                    const t = tipoDe(it);
                    if (t.startsWith('MA') && !maeDe(it)) return 0; // MA aberta sem mãe
                    if (!t && equipesComManobra.has(String(it.equipe || '').trim())) return 1; // sem tipo, equipe de manobra
                    return 2;
                };
                const candidatos = allGanttOrders
                    .filter(it => isOpenStatus(it.status) && !maeDe(it) && missExpirado(it.os) && prioridade(it) < 2)
                    .sort((a, b) => prioridade(a) - prioridade(b))
                    .slice(0, MAE_FETCH_BUDGET);

                let foundAnyMae = false;
                for (const cand of candidatos) {
                    if (rateLimited) break;
                    const resp = await fetchJsonWithRetry(`${ORDER_API_BASE}${cand.os}`);
                    if (resp.ok && resp.data) {
                        harvestTypesFromJSON(resp.data, cand.os);
                        const mae = extractManobraMae(resp.data);
                        if (mae) {
                            manobraMaeCache.set(cand.os, mae);
                            manobraMaeMissCache.delete(cand.os);
                            foundAnyMae = true;
                        } else {
                            // Sem mãe nesta busca: registra miss com prazo,
                            // em vez do '-' permanente de antes.
                            manobraMaeMissCache.set(cand.os, Date.now());
                        }
                        persistCaches();
                    }
                    await humanDelay();
                }
                if (foundAnyMae) pushLiveGanttToCloud(true);
            }

            // Consulta startOfJourney (1x por dia por equipe SJ/LF)
            if (!rateLimited && allGanttTeams.length) {
                const teamsMissingJourney = allGanttTeams.filter(t =>
                    t.workUnitId && /^\d+$/.test(String(t.workUnitId)) && !teamJourneyCache.has(String(t.workUnitId))
                ).slice(0, 6);

                let foundAnyJourney = false;
                for (const team of teamsMissingJourney) {
                    if (rateLimited) break;
                    const wid = String(team.workUnitId);
                    const resp = await fetchJsonWithRetry(`${TEAM_SUMMARY_API_BASE}${wid}`);
                    if (resp.ok && resp.data) {
                        const hhmm = parseStartOfJourneyTime(resp.data.startOfJourney);
                        teamJourneyCache.set(wid, hhmm || '-');
                        if (hhmm) {
                            team.horarioInicio = hhmm;
                            if (resp.data.endOfJourney) team.online = false;
                            foundAnyJourney = true;
                        }
                        persistCaches();
                    }
                    await humanDelay();
                }
                if (foundAnyJourney) pushLiveGanttToCloud(true);
            }

            pushLiveGanttToCloud(false);
        } finally {
            bgScanRunning = false;
            renderBar();
            updateGanttTeamUSBages();
        }
    }

    function harvestTypesFromTable() {
        document.querySelectorAll('app-order-scroll td.cell-order-code-field').forEach(td => {
            const match = td.textContent.trim().match(/^([A-Z]{2,4}[A-Z0-9]{0,2})\s+(\d{6,12})$/i);
            if (match) registerOrderType(match[2], match[1]);
        });
    }

    // =========================================================================
    // CLIQUE NA OS
    // =========================================================================

    function findGanttItemByOs(osNum) {
        for (const sp of document.querySelectorAll('.vis-center .vis-foreground .vis-item.vis-range .vis-item-content span')) {
            if (sp.textContent.trim() === osNum) return sp.closest('.vis-item');
        }
        return null;
    }

    function triggerGanttItemClick(element) {
        if (!element || !document.body.contains(element)) return false;
        const rect = element.getBoundingClientRect();
        const opts = { bubbles: true, cancelable: true, composed: true, view: pageWin, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2, button: 0, buttons: 1 };
        element.dispatchEvent(new PointerEvent('pointerdown', { ...opts, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
        element.dispatchEvent(new MouseEvent('mousedown', opts));
        element.dispatchEvent(new PointerEvent('pointerup', { ...opts, buttons: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
        element.dispatchEvent(new MouseEvent('mouseup', { ...opts, buttons: 0 }));
        element.dispatchEvent(new MouseEvent('click', { ...opts, buttons: 0 }));
        return true;
    }

    function openOrderDetails(osNum) {
        const el = findGanttItemByOs(osNum);
        if (el) { triggerGanttItemClick(el); return; }
        const ganttSearch = document.querySelector('app-gantt-filter input');
        if (ganttSearch) {
            ganttSearch.value = osNum;
            ganttSearch.dispatchEvent(new Event('input', { bubbles: true }));
            setTimeout(() => {
                const found = findGanttItemByOs(osNum);
                if (found) triggerGanttItemClick(found);
            }, 450);
        }
    }

    // =========================================================================
    // ESTILOS E MODAIS
    // =========================================================================

    function injectStyles() {
        if (document.getElementById('dt-tags-style') || !document.head) return;
        const style = document.createElement('style');
        style.id = 'dt-tags-style';
        style.textContent = `
            #dt-tags-bar { display: inline-flex; gap: 8px; align-items: center; margin-left: 16px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
            .dt-tag-pill { display: inline-flex; align-items: center; gap: 6px; padding: 3px 9px; border-radius: 4px; font-size: 12px; font-weight: 600; cursor: pointer; border: 1px solid transparent; transition: filter 0.15s; user-select: none; }
            .dt-tag-pill:hover { filter: brightness(1.2); }
            .dt-tag-count { background: rgba(0,0,0,0.35); padding: 1px 5px; border-radius: 3px; font-size: 11px; }

            .vis-item.dt-hl-falha { box-shadow: 0 0 0 2px #ef4444 !important; z-index: 5 !important; }
            .vis-item.dt-hl-autodespacho { box-shadow: 0 0 0 2px #f59e0b !important; z-index: 5 !important; }
            .vis-item.dt-hl-reprovada { box-shadow: 0 0 0 2px #a855f7 !important; z-index: 5 !important; }
            .vis-item.dt-hl-pb-critico { box-shadow: 0 0 0 2px #ff3b30, 0 0 10px rgba(255, 59, 48, 0.85) !important; z-index: 6 !important; }
            .vis-item.dt-hl-pb-medio { box-shadow: 0 0 0 2px #f97316 !important; z-index: 5 !important; }

            .dt-overlay { display: none; position: fixed; inset: 0; background: rgba(0,0,0,0.7); backdrop-filter: blur(2px); z-index: 99999; align-items: center; justify-content: center; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
            .dt-modal { background: #18181b; border: 1px solid #3f3f46; border-radius: 8px; width: 760px; max-width: 94vw; max-height: 84vh; display: flex; flex-direction: column; color: #e4e4e7; box-shadow: 0 20px 25px -5px rgba(0,0,0,0.6); }
            .dt-modal-header { padding: 14px 18px; border-bottom: 1px solid #27272a; display: flex; justify-content: space-between; align-items: center; gap: 12px; }
            #dt-tags-tabs { display: flex; gap: 8px; flex-wrap: wrap; }
            .dt-tab-btn { background: #27272a; color: #a1a1aa; border: 1px solid #3f3f46; border-radius: 6px; padding: 5px 12px; font-size: 12px; font-weight: 600; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
            .dt-tab-btn.active { color: #fff; border-color: #14b8a6; background: #1e293b; }
            .dt-close-btn { background: transparent; border: none; color: #a1a1aa; font-size: 20px; cursor: pointer; }
            .dt-close-btn:hover { color: #fff; }
            .dt-modal-body { overflow-y: auto; padding: 12px 18px; flex-grow: 1; }
            .dt-tags-table { width: 100%; border-collapse: collapse; font-size: 13px; }
            .dt-tags-table th { text-align: left; padding: 8px; border-bottom: 1px solid #3f3f46; color: #a1a1aa; font-weight: 600; font-size: 12px; }
            .dt-tags-table td { padding: 8px; border-bottom: 1px solid #27272a; }
            .dt-tags-table tr:hover td { background: #27272a; }
            .dt-os-cell { display: flex; align-items: center; gap: 8px; }
            .dt-os-link { color: #38bdf8; font-weight: 700; cursor: pointer; text-decoration: underline; }
            .dt-os-link:hover { color: #7dd3fc; }
            .dt-os-filter-btn { background: transparent; border: none; color: #71717a; cursor: pointer; padding: 2px 4px; border-radius: 4px; font-size: 12px; }
            .dt-os-filter-btn:hover { color: #e4e4e7; background: #3f3f46; }
            .dt-empty { text-align: center; padding: 24px; color: #71717a; }
            .dt-modal-footer { padding: 12px 18px; border-top: 1px solid #27272a; background: #121215; border-bottom-left-radius: 8px; border-bottom-right-radius: 8px; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
            #dt-batch-input { flex-grow: 1; background: #1e1e22; color: #d4d4d8; border: 1px solid #3f3f46; border-radius: 6px; padding: 6px 10px; font-size: 12px; font-family: monospace; outline: none; }
            .dt-action-btn { background: #14b8a6; color: #042f2e; border: none; border-radius: 6px; padding: 6px 14px; font-size: 12px; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
            .dt-action-btn:hover { filter: brightness(1.1); }
            .dt-action-btn.secondary { background: #27272a; color: #e4e4e7; border: 1px solid #3f3f46; }
            .dt-ramal-team-card { border: 1px solid #27272a; border-radius: 6px; margin-bottom: 12px; overflow: hidden; }
            .dt-ramal-team-head { background: #27272a; padding: 8px 12px; display: flex; justify-content: space-between; align-items: center; font-weight: 700; font-size: 13px; color: #f4f4f5; }
            .dt-ramal-badge { background: rgba(20, 184, 166, 0.2); color: #2dd4bf; border: 1px solid #14b8a6; padding: 2px 8px; border-radius: 4px; font-size: 12px; }
            .dt-code-chip { background: #3f3f46; color: #e4e4e7; padding: 1px 6px; border-radius: 4px; font-size: 11px; font-weight: 600; margin-right: 4px; }
            .dt-ramal-warn { display: inline-block; margin-top: 3px; margin-right: 4px; padding: 1px 6px; border-radius: 4px; font-size: 10px; font-weight: 700; background: rgba(245, 158, 11, 0.16); color: #fbbf24; border: 1px solid rgba(245, 158, 11, 0.45); }
            #dt-ramal-progress { padding: 8px 18px; background: #1e293b; color: #38bdf8; font-size: 12px; border-bottom: 1px solid #27272a; display: none; }
            .dt-ex-input-row { display: flex; gap: 8px; margin-bottom: 12px; }
            .dt-ex-input { flex-grow: 1; background: #1e1e22; color: #f4f4f5; border: 1px solid #3f3f46; border-radius: 6px; padding: 7px 10px; font-size: 13px; outline: none; }
            .dt-ex-input:focus { border-color: #14b8a6; }
            .dt-chip-list { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 14px; }
            .dt-ex-chip { display: inline-flex; align-items: center; gap: 6px; background: rgba(239, 68, 68, 0.15); color: #fca5a5; border: 1px solid #ef4444; border-radius: 4px; padding: 3px 9px; font-size: 12px; font-weight: 600; }
            .dt-ex-chip button { background: transparent; border: none; color: #fca5a5; cursor: pointer; font-size: 14px; line-height: 1; padding: 0; }
            .dt-ex-section-title { font-size: 12px; font-weight: 600; color: #a1a1aa; margin: 10px 0 6px; text-transform: uppercase; }
            .dt-ex-team-btn { border: 1px solid #3f3f46; border-radius: 4px; padding: 3px 8px; font-size: 11px; font-weight: 600; cursor: pointer; background: #27272a; color: #d4d4d8; }
            .dt-ex-team-btn.is-hidden { background: rgba(239, 68, 68, 0.2); border-color: #ef4444; color: #fca5a5; }
            .dt-toggle-pill { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; font-size: 12px; font-weight: 600; padding: 4px 10px; border-radius: 4px; border: 1px solid #3f3f46; background: #27272a; color: #e4e4e7; }
            .dt-toggle-pill.active { background: rgba(20, 184, 166, 0.2); border-color: #14b8a6; color: #2dd4bf; }
            .dt-team-us-badge { display: inline-block; margin-left: 6px; padding: 1px 5px; border-radius: 3px; font-size: 10px; font-weight: 700; background: rgba(34, 197, 94, 0.18); color: #4ade80; border: 1px solid rgba(34, 197, 94, 0.45); vertical-align: middle; }
            .dt-setor-chip { padding: 1px 5px; border-radius: 3px; font-size: 10px; font-weight: 700; }
            .dt-setor-cod { background: rgba(245, 158, 11, 0.2); color: #fbbf24; }
            .dt-setor-csi { background: rgba(56, 189, 248, 0.2); color: #38bdf8; }
            .dt-gdis-edit-btn { display: inline-flex; align-items: center; gap: 4px; padding: 1px 7px; border-radius: 4px; color: #fbbf24; font-size: 11px; font-weight: 700; background: rgba(245, 158, 11, 0.15); border: 1px solid rgba(245, 158, 11, 0.45); cursor: pointer; }
            .dt-gdis-edit-btn:hover { background: rgba(245, 158, 11, 0.3); }
            .dt-manual-chip { display: inline-flex; align-items: center; gap: 3px; padding: 0 5px; margin-left: 4px; border-radius: 3px; font-size: 10px; font-weight: 700; background: rgba(56, 189, 248, 0.18); color: #38bdf8; border: 1px solid rgba(56, 189, 248, 0.4); cursor: pointer; }
            .dt-status-mini { font-size: 10px; padding: 1px 4px; border-radius: 3px; margin-left: 4px; background: rgba(168, 85, 247, 0.2); color: #d8b4fe; }
            div[data-pc-name="blockui"].p-blockui-mask { display: none !important; pointer-events: none !important; }
        `;
        document.head.appendChild(style);
    }

    function ensureModals() {
        if (!document.getElementById('dt-tags-overlay')) {
            const overlay = document.createElement('div');
            overlay.id = 'dt-tags-overlay';
            overlay.className = 'dt-overlay';
            overlay.innerHTML = `
                <div class="dt-modal">
                    <div class="dt-modal-header">
                        <div id="dt-tags-tabs"></div>
                        <button class="dt-close-btn" id="dt-tags-close" title="Fechar">&times;</button>
                    </div>
                    <div class="dt-modal-body" id="dt-tags-body"></div>
                    <div class="dt-modal-footer" id="dt-tags-footer" style="display: none;">
                        <input id="dt-batch-input" type="text" readonly title="Clique para selecionar tudo" />
                        <button class="dt-action-btn secondary" id="dt-batch-copy-grouped"><i class="pi pi-users"></i> Copiar p/ Equipe</button>
                        <button class="dt-action-btn" id="dt-batch-copy"><i class="pi pi-copy"></i> Copiar OSs</button>
                    </div>
                </div>
            `;
            document.body.appendChild(overlay);
            overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.style.display = 'none'; });
            document.getElementById('dt-tags-close').addEventListener('click', () => { overlay.style.display = 'none'; });
            const batchInput = document.getElementById('dt-batch-input');
            const batchBtn = document.getElementById('dt-batch-copy');
            batchInput.addEventListener('click', () => batchInput.select());
            batchBtn.addEventListener('click', () => {
                navigator.clipboard?.writeText(batchInput.value);
                batchBtn.innerHTML = `<i class="pi pi-check"></i> Copiado!`;
                setTimeout(() => { batchBtn.innerHTML = `<i class="pi pi-copy"></i> Copiar OSs`; }, 1500);
            });
        }

        if (!document.getElementById('dt-ramal-overlay')) {
            const overlay = document.createElement('div');
            overlay.id = 'dt-ramal-overlay';
            overlay.className = 'dt-overlay';
            overlay.innerHTML = `
                <div class="dt-modal">
                    <div class="dt-modal-header">
                        <div style="display:flex; align-items:center; gap:10px;">
                            <i class="pi pi-sliders-h" style="color:#14b8a6; font-size:16px;"></i>
                            <strong style="font-size:15px;">Consumo de Ramal (Concluídas / Finalizadas)</strong>
                            <span id="dt-ramal-total-badge" class="dt-ramal-badge">0 m</span>
                        </div>
                        <button class="dt-close-btn" id="dt-ramal-close" title="Fechar">&times;</button>
                    </div>
                    <div id="dt-ramal-progress"></div>
                    <div class="dt-modal-body" id="dt-ramal-body"></div>
                    <div class="dt-modal-footer">
                        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                            <button class="dt-action-btn secondary" id="dt-ramal-refresh"><i class="pi pi-refresh"></i> Reconsultar</button>
                            <span id="dt-ramal-cache-info" style="font-size:11px; color:#a1a1aa;"></span>
                        </div>
                        <button class="dt-action-btn" id="dt-ramal-copy"><i class="pi pi-copy"></i> Copiar Resumo</button>
                    </div>
                </div>
            `;
            document.body.appendChild(overlay);
            overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.style.display = 'none'; });
            document.getElementById('dt-ramal-close').addEventListener('click', () => { overlay.style.display = 'none'; });
            document.getElementById('dt-ramal-refresh').addEventListener('click', () => openRamalModal(true));
        }

        if (!document.getElementById('dt-exclude-overlay')) {
            const overlay = document.createElement('div');
            overlay.id = 'dt-exclude-overlay';
            overlay.className = 'dt-overlay';
            overlay.innerHTML = `
                <div class="dt-modal">
                    <div class="dt-modal-header">
                        <div style="display:flex; align-items:center; gap:10px;">
                            <i class="pi pi-eye-slash" style="color:#f43f5e; font-size:16px;"></i>
                            <strong style="font-size:15px;">Ocultar Equipes do Gantt</strong>
                            <button id="dt-ex-toggle" class="dt-toggle-pill"></button>
                        </div>
                        <button class="dt-close-btn" id="dt-ex-close" title="Fechar">&times;</button>
                    </div>
                    <div class="dt-modal-body">
                        <div class="dt-ex-input-row">
                            <input id="dt-ex-input" class="dt-ex-input" type="text" placeholder="Digite nº da viatura, código ou nome..." />
                            <button class="dt-action-btn" id="dt-ex-add"><i class="pi pi-plus"></i> Adicionar</button>
                        </div>
                        <div class="dt-ex-section-title">Termos / Equipes na Lista de Exclusão</div>
                        <div id="dt-ex-chips" class="dt-chip-list"></div>
                        <div class="dt-ex-section-title">Equipes Carregadas no Gantt</div>
                        <div id="dt-ex-teams-list"></div>
                    </div>
                    <div class="dt-modal-footer">
                        <button class="dt-action-btn secondary" id="dt-ex-clear"><i class="pi pi-trash"></i> Limpar Lista</button>
                        <button class="dt-action-btn" id="dt-ex-apply"><i class="pi pi-check"></i> Aplicar e Atualizar Gantt</button>
                    </div>
                </div>
            `;
            document.body.appendChild(overlay);
            overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.style.display = 'none'; });
            document.getElementById('dt-ex-close').addEventListener('click', () => { overlay.style.display = 'none'; });

            const inputEl = document.getElementById('dt-ex-input');
            const addTerms = () => {
                const parts = inputEl.value.trim().split(/[,;\n]+/).map(s => s.trim()).filter(Boolean);
                let changed = false;
                parts.forEach(p => {
                    if (!excludeConfig.terms.some(t => normalizeText(t) === normalizeText(p))) {
                        excludeConfig.terms.push(p);
                        changed = true;
                    }
                });
                if (changed) { saveExcludeConfig(); renderExcludeModalContent(); renderBar(); }
                inputEl.value = '';
                inputEl.focus();
            };
            document.getElementById('dt-ex-add').addEventListener('click', addTerms);
            inputEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') addTerms(); });
            document.getElementById('dt-ex-toggle').addEventListener('click', () => {
                excludeConfig.enabled = !excludeConfig.enabled;
                saveExcludeConfig(); renderExcludeModalContent(); renderBar();
            });
            document.getElementById('dt-ex-clear').addEventListener('click', () => {
                excludeConfig.terms = [];
                saveExcludeConfig(); renderExcludeModalContent(); renderBar();
            });
            document.getElementById('dt-ex-apply').addEventListener('click', () => {
                overlay.style.display = 'none';
                triggerNativeGanttRefresh();
            });
        }

        if (!document.getElementById('dt-us-overlay')) {
            const overlay = document.createElement('div');
            overlay.id = 'dt-us-overlay';
            overlay.className = 'dt-overlay';
            overlay.innerHTML = `
                <div class="dt-modal" style="width: 880px;">
                    <div class="dt-modal-header">
                        <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
                            <i class="pi pi-chart-bar" style="color:#4ade80; font-size:16px;"></i>
                            <strong style="font-size:15px;">Produção em Tempo Real (US)</strong>
                            <span id="dt-us-total-badge" class="dt-ramal-badge" style="color:#4ade80; border-color:#22c55e; background:rgba(34,197,94,0.18);">0,00 US</span>
                            <span id="dt-us-pending-badge" style="font-size:11px; color:#a1a1aa;"></span>
                        </div>
                        <button class="dt-close-btn" id="dt-us-close" title="Fechar">&times;</button>
                    </div>
                    <div id="dt-us-progress" style="padding:8px 18px; background:#1e293b; color:#38bdf8; font-size:12px; border-bottom:1px solid #27272a; display:none;"></div>
                    <div class="dt-modal-body" id="dt-us-body"></div>
                    <div class="dt-modal-footer">
                        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                            <button class="dt-action-btn" id="dt-us-force-scan" style="background:#22c55e; color:#052e16;"><i class="pi pi-bolt"></i> Varredura Forçada</button>
                            <button class="dt-action-btn secondary" id="dt-us-rescan"><i class="pi pi-refresh"></i> Reconsultar Tudo</button>
                            <span id="dt-us-cloud-info" style="font-size:11px; color:#a1a1aa;"></span>
                        </div>
                        <div style="display:flex; align-items:center; gap:6px;">
                            <button class="dt-action-btn secondary" id="dt-us-copy-totals"><i class="pi pi-list"></i> Copiar Totais</button>
                            <button class="dt-action-btn" id="dt-us-copy"><i class="pi pi-copy"></i> Copiar Resumo</button>
                        </div>
                    </div>
                </div>
            `;
            document.body.appendChild(overlay);
            overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.style.display = 'none'; });
            document.getElementById('dt-us-close').addEventListener('click', () => { overlay.style.display = 'none'; });
            document.getElementById('dt-us-force-scan').addEventListener('click', () => openUSModal(true, false));
            document.getElementById('dt-us-rescan').addEventListener('click', () => openUSModal(true, true));
        }

        if (!document.getElementById('dt-manual-overlay')) {
            const overlay = document.createElement('div');
            overlay.id = 'dt-manual-overlay';
            overlay.className = 'dt-overlay';
            overlay.style.zIndex = '100005';
            overlay.innerHTML = `
                <div class="dt-modal" style="width: 480px;">
                    <div class="dt-modal-header">
                        <div style="display:flex; align-items:center; gap:8px;">
                            <i class="pi pi-pencil" style="color:#fbbf24; font-size:15px;"></i>
                            <strong id="dt-manual-title" style="font-size:14px;">Informar Códigos Manualmente</strong>
                        </div>
                        <button class="dt-close-btn" id="dt-manual-close" title="Fechar">&times;</button>
                    </div>
                    <div class="dt-modal-body">
                        <div id="dt-manual-subtitle" style="font-size:12px; color:#a1a1aa; margin-bottom:10px;"></div>
                        <input id="dt-manual-input" class="dt-ex-input" style="width:100%; box-sizing:border-box;" type="text"
                            placeholder="Ex: 4.01 ou 5.01, 5.71 (2)" />
                        <div style="font-size:11px; color:#71717a; margin-top:8px;">
                            Separe múltiplos códigos por vírgula. Para quantidade &gt; 1 use parênteses, ex: <b>5.71 (2)</b>.
                        </div>
                    </div>
                    <div class="dt-modal-footer">
                        <button class="dt-action-btn secondary" id="dt-manual-reconsult"><i class="pi pi-refresh"></i> Reconsultar Digiteam</button>
                        <div style="display:flex; gap:6px;">
                            <button class="dt-action-btn secondary" id="dt-manual-cancel">Cancelar</button>
                            <button class="dt-action-btn" id="dt-manual-save"><i class="pi pi-check"></i> Salvar & Recalcular</button>
                        </div>
                    </div>
                </div>
            `;
            document.body.appendChild(overlay);
            overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.style.display = 'none'; });
            document.getElementById('dt-manual-close').addEventListener('click', () => { overlay.style.display = 'none'; });
            document.getElementById('dt-manual-cancel').addEventListener('click', () => { overlay.style.display = 'none'; });

            const saveManual = async () => {
                if (!manualEditTargetOs) return;
                const os = manualEditTargetOs;
                const item = finalizadasAtuais.find(f => f.os === os);
                const cur = ramalCache.get(os);
                if (!item || !cur) { overlay.style.display = 'none'; return; }

                const rawText = document.getElementById('dt-manual-input').value.trim();
                const parsedCodes = parseManualCodesInput(rawText);
                const tipo = orderTypeCache.get(os) || item.tipo || '';
                const isProd = item.produtiva !== false && cur.produtiva !== false;
                const calc = calculateOrderUS({
                    tipo,
                    setor: cur.setor,
                    area: cur.area,
                    eletricistas: cur.eletricistas || item.eletricistas || 2,
                    produtiva: isProd,
                    allCodes: parsedCodes,
                    execHours: cur.execHours || 0,
                    equipeNome: item.equipeNome || ''
                });

                const updated = {
                    ...cur,
                    allCodes: parsedCodes,
                    us: calc.us,
                    usRule: calc.usRule,
                    origemCod: 'MANUAL',
                    diagNote: ''
                };
                ramalCache.set(os, updated);
                persistCaches();
                overlay.style.display = 'none';

                if (isCloudEnabled()) {
                    await pushRecordsToCloud([{
                        os,
                        polo: item.regional,
                        tipo,
                        equipe: item.equipe,
                        ...updated
                    }]);
                }
                renderBar();
                updateGanttTeamUSBages();
                openUSModal(false, false);
            };

            document.getElementById('dt-manual-save').addEventListener('click', saveManual);
            document.getElementById('dt-manual-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') saveManual(); });

            document.getElementById('dt-manual-reconsult').addEventListener('click', async () => {
                if (!manualEditTargetOs) return;
                const os = manualEditTargetOs;
                const item = finalizadasAtuais.find(f => f.os === os);
                overlay.style.display = 'none';
                if (!item) return;

                rateLimited = false;
                emptyCodeRetries.delete(os);
                const res = await fetchRamalForOrder(os, item, true);
                if (res && res.isNew && isCloudEnabled()) {
                    await pushRecordsToCloud([{
                        os,
                        polo: item.regional,
                        tipo: orderTypeCache.get(os) || item.tipo || '',
                        equipe: item.equipe,
                        ...res.info
                    }]);
                }
                renderBar();
                updateGanttTeamUSBages();
                openUSModal(false, false);
            });
        }

        if (!document.getElementById('dt-pb-overlay')) {
            const overlay = document.createElement('div');
            overlay.id = 'dt-pb-overlay';
            overlay.className = 'dt-overlay';
            overlay.innerHTML = `
                <div class="dt-modal" style="width: 860px;">
                    <div class="dt-modal-header">
                        <div style="display:flex; align-items:center; gap:10px;">
                            <i class="pi pi-exclamation-triangle" style="color:#f87171; font-size:16px;"></i>
                            <strong style="font-size:15px;">Ocorrências Críticas / Médias no Gantt (Painel de Bordo ++)</strong>
                        </div>
                        <button class="dt-close-btn" id="dt-pb-close" title="Fechar">&times;</button>
                    </div>
                    <div class="dt-modal-body" id="dt-pb-body"></div>
                </div>
            `;
            document.body.appendChild(overlay);
            overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.style.display = 'none'; });
            document.getElementById('dt-pb-close').addEventListener('click', () => { overlay.style.display = 'none'; });
        }
    }

    function handleManualCodeEdit(osNum) {
        ensureModals();
        const item = finalizadasAtuais.find(f => f.os === osNum);
        const info = ramalCache.get(osNum);
        if (!item || !info) return;

        manualEditTargetOs = osNum;
        const tipo = orderTypeCache.get(osNum) || item.tipo || '';
        const labelOs = tipo ? `${tipo} ${osNum}` : osNum;
        const currentStr = Array.isArray(info.allCodes)
            ? info.allCodes.map(c => c.amount > 1 ? `${c.code} (${c.amount})` : c.code).join(', ')
            : '';

        document.getElementById('dt-manual-title').textContent = `Códigos Manuais — ${labelOs}`;
        document.getElementById('dt-manual-subtitle').textContent =
            `${formatTeamLabel(item.equipe)} • ${info.setor} • ${info.area === 'R' ? 'Rural' : 'Urb.'} • ${info.eletricistas || 2}E${info.diagNote ? ' • ' + info.diagNote : ''}`;
        const inp = document.getElementById('dt-manual-input');
        inp.value = currentStr;
        document.getElementById('dt-manual-overlay').style.display = 'flex';
        setTimeout(() => { inp.focus(); inp.select(); }, 50);
    }

    function openPainelCriticasModal() {
        ensureModals();
        const overlay = document.getElementById('dt-pb-overlay');
        const bodyEl = document.getElementById('dt-pb-body');
        const lista = getCriticalGanttOrders();

        if (!lista.length) {
            bodyEl.innerHTML = `<div class="dt-empty">Nenhuma OS crítica ou média do Painel de Bordo está no Gantt atual (ou aguardando envio do Painel de Bordo).</div>`;
        } else {
            const rows = lista.map(it => {
                const tipo = orderTypeCache.get(it.os) || it.tipo || '';
                const labelOs = tipo ? `${tipo} ${it.os}` : it.os;
                const isCrit = it.nivel === 'CRITICO';
                const badgeStyle = isCrit
                    ? 'background:rgba(239,68,68,0.2); color:#fca5a5; border:1px solid #ef4444;'
                    : 'background:rgba(249,115,22,0.2); color:#fdba74; border:1px solid #f97316;';
                const compFmt = (Number(it.pb.Comp_Financ) || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                return `
                    <tr>
                        <td><span class="dt-os-link dt-pb-os" data-os="${it.os}">${labelOs}</span></td>
                        <td><span style="padding:2px 6px; border-radius:4px; font-size:11px; font-weight:700; ${badgeStyle}">${it.nivel}</span></td>
                        <td style="font-weight:700;">${it.equipe}</td>
                        <td>${it.status}</td>
                        <td style="font-weight:700; color:#f87171;">${it.pb.Clientes || 0} cli</td>
                        <td>R$ ${compFmt}</td>
                        <td>${it.pb.Conjunto || '-'} (${it.pb.PCADEC_Label || '0%'})</td>
                        <td style="font-weight:700; color:#38bdf8;">${it.pb.Score_SAD || 0} pts</td>
                    </tr>
                `;
            }).join('');

            bodyEl.innerHTML = `
                <table class="dt-tags-table">
                    <thead><tr><th>OS</th><th>Nível</th><th>Equipe</th><th>Status</th><th>Clientes</th><th>Comp. R$</th><th>PCADEC</th><th>Score</th></tr></thead>
                    <tbody>${rows}</tbody>
                </table>
            `;

            bodyEl.querySelectorAll('.dt-pb-os').forEach(el => {
                el.addEventListener('click', () => {
                    navigator.clipboard?.writeText(el.dataset.os);
                    overlay.style.display = 'none';
                    setTimeout(() => openOrderDetails(el.dataset.os), 50);
                });
            });
        }
        overlay.style.display = 'flex';
    }

    // =========================================================================
    // SELO DE US NO GANTT, BARRA SUPERIOR E MODAIS DE TAGS / OCULTAS
    // =========================================================================

    function updateGanttTeamUSBages() {
        if (!finalizadasAtuais.length) return;
        const usPorEquipeNum = new Map();
        const usPorEquipeNome = new Map();
        finalizadasAtuais.forEach(item => {
            const info = ramalCache.get(item.os);
            if (!info || !info.setor) return;
            const val = getOrderUS(item, info);
            usPorEquipeNum.set(item.equipe, (usPorEquipeNum.get(item.equipe) || 0) + val);
            if (item.equipeNome) {
                usPorEquipeNome.set(item.equipeNome, (usPorEquipeNome.get(item.equipeNome) || 0) + val);
            }
        });

        document.querySelectorAll('.vis-left .vis-label.vis-group-level-2').forEach(labelEl => {
            const nameEl = labelEl.querySelector('span[style*="font-weight: bold"]');
            if (!nameEl) return;
            const eqNome = nameEl.textContent.trim();
            const vtrMatch = labelEl.textContent.match(/Vtr\.:\s*(\d{3,6})\b/i);
            const val = (vtrMatch && usPorEquipeNum.has(vtrMatch[1]))
                ? usPorEquipeNum.get(vtrMatch[1])
                : (usPorEquipeNome.has(eqNome) ? usPorEquipeNome.get(eqNome) : usPorEquipeNum.get(eqNome));
            let badge = labelEl.querySelector('.dt-team-us-badge');

            if (val === undefined) {
                if (badge) badge.remove();
                return;
            }
            const text = `${formatUS(val)} US`;
            if (!badge) {
                badge = document.createElement('span');
                badge.className = 'dt-team-us-badge';
                badge.title = 'Produção estimada em US (OSs concluídas/finalizadas)';
                const infoDiv = nameEl.parentElement;
                if (infoDiv) infoDiv.appendChild(badge);
            }
            if (badge.textContent !== text) badge.textContent = text;
        });
    }

    function renderBar() {
        const summary = document.getElementById('totalSummaryLabel');
        if (!summary) return;

        let bar = document.getElementById('dt-tags-bar');
        if (!bar) {
            bar = document.createElement('div');
            bar.id = 'dt-tags-bar';

            for (const [key, cfg] of Object.entries(TAGS_CONFIG)) {
                const pill = document.createElement('span');
                pill.className = 'dt-tag-pill';
                pill.dataset.dtKey = key;
                pill.style.color = cfg.color;
                pill.style.background = cfg.bg;
                pill.style.borderColor = cfg.color;
                pill.title = `Clique para ver as OSs (${cfg.label})`;
                pill.innerHTML = `<i class="pi ${cfg.iconClass}"></i> ${cfg.label} <span class="dt-tag-count">0</span>`;
                pill.addEventListener('click', () => openModal(key));
                bar.appendChild(pill);
            }

            const ramalPill = document.createElement('span');
            ramalPill.className = 'dt-tag-pill';
            ramalPill.dataset.dtKey = 'ramal';
            ramalPill.style.color = '#2dd4bf';
            ramalPill.style.background = 'rgba(20, 184, 166, 0.15)';
            ramalPill.style.borderColor = '#14b8a6';
            ramalPill.title = 'Analisar consumo de Ramal nas OSs Concluídas/Finalizadas (SJ/LF)';
            ramalPill.innerHTML = `<i class="pi pi-sliders-h"></i> Ramal <span class="dt-tag-count">0 fin.</span>`;
            ramalPill.addEventListener('click', () => openRamalModal(false));
            bar.appendChild(ramalPill);

            const usPill = document.createElement('span');
            usPill.className = 'dt-tag-pill';
            usPill.dataset.dtKey = 'us';
            usPill.style.color = '#4ade80';
            usPill.style.background = 'rgba(34, 197, 94, 0.15)';
            usPill.style.borderColor = '#22c55e';
            usPill.title = 'Produção em US das OSs Concluídas/Finalizadas (SJ/LF)';
            usPill.innerHTML = `<i class="pi pi-chart-bar"></i> US <span class="dt-tag-count">0,00</span>`;
            usPill.addEventListener('click', () => openUSModal(false, false));
            bar.appendChild(usPill);

            const pbPill = document.createElement('span');
            pbPill.className = 'dt-tag-pill';
            pbPill.dataset.dtKey = 'pbCriticas';
            pbPill.style.color = '#fca5a5';
            pbPill.style.background = 'rgba(239, 68, 68, 0.18)';
            pbPill.style.borderColor = '#ef4444';
            pbPill.title = 'Ocorrências Críticas e Médias vindas do Painel de Bordo ++';
            pbPill.innerHTML = `<i class="pi pi-exclamation-triangle"></i> Críticas <span class="dt-tag-count">0</span>`;
            pbPill.addEventListener('click', openPainelCriticasModal);
            bar.appendChild(pbPill);

            const exPill = document.createElement('span');
            exPill.className = 'dt-tag-pill';
            exPill.dataset.dtKey = 'ocultas';
            exPill.title = 'Configurar equipes ocultas no Gantt';
            exPill.innerHTML = `<i class="pi pi-eye-slash"></i> Ocultas <span class="dt-tag-count">0</span>`;
            exPill.addEventListener('click', openExcludeModal);
            bar.appendChild(exPill);

            const rangePill = document.createElement('span');
            rangePill.className = 'dt-tag-pill';
            rangePill.dataset.dtKey = 'range6m';
            rangePill.style.color = '#60a5fa';
            rangePill.style.background = 'rgba(59, 130, 246, 0.15)';
            rangePill.style.borderColor = '#3b82f6';
            rangePill.title = `Aplicar intervalo automático de 6 meses (${getSixMonthRange().expectedText})`;
            rangePill.innerHTML = `<i class="pi pi-calendar"></i> 6 Meses`;
            rangePill.addEventListener('click', () => applySixMonthDateFilter(true));
            bar.appendChild(rangePill);

            summary.parentNode.appendChild(bar);
        }

        const updateCount = (key, text) => {
            const el = bar.querySelector(`[data-dt-key="${key}"] .dt-tag-count`);
            if (el && el.textContent !== String(text)) el.textContent = String(text);
        };

        for (const key of Object.keys(TAGS_CONFIG)) {
            updateCount(key, dadosAtuais[key].length);
        }
        updateCount('ramal', `${finalizadasAtuais.length} fin.`);

        let totalUS = 0;
        let lidas = 0;
        finalizadasAtuais.forEach(item => {
            const info = ramalCache.get(item.os);
            if (info && info.setor) {
                lidas++;
                totalUS += getOrderUS(item, info);
            }
        });
        const pendingCount = finalizadasAtuais.length - lidas;
        updateCount('us', pendingCount > 0 ? `${formatUS(totalUS)} (${lidas}/${finalizadasAtuais.length})` : formatUS(totalUS));
        updateCount('pbCriticas', getCriticalGanttOrders().length);

        const exPillEl = bar.querySelector('[data-dt-key="ocultas"]');
        if (exPillEl) {
            const isExActive = excludeConfig.enabled && excludeConfig.terms.length > 0;
            exPillEl.style.color = isExActive ? '#fb7185' : '#a1a1aa';
            exPillEl.style.background = isExActive ? 'rgba(244, 63, 94, 0.15)' : 'rgba(113, 113, 122, 0.15)';
            exPillEl.style.borderColor = isExActive ? '#f43f5e' : '#52525b';
            updateCount('ocultas', excludeConfig.enabled ? hiddenTeamsCount : 'OFF');
        }
    }

    function renderExcludeModalContent() {
        const toggleBtn = document.getElementById('dt-ex-toggle');
        const chipsEl = document.getElementById('dt-ex-chips');
        const listEl = document.getElementById('dt-ex-teams-list');

        toggleBtn.className = `dt-toggle-pill ${excludeConfig.enabled ? 'active' : ''}`;
        toggleBtn.innerHTML = excludeConfig.enabled
            ? `<i class="pi pi-check-circle"></i> Filtro Ativo`
            : `<i class="pi pi-pause-circle"></i> Filtro Pausado`;

        if (!excludeConfig.terms.length) {
            chipsEl.innerHTML = `<span style="font-size:12px; color:#71717a;">Nenhum termo cadastrado. Digite acima ou clique em "Ocultar" em uma equipe abaixo.</span>`;
        } else {
            chipsEl.innerHTML = excludeConfig.terms.map((term, idx) => `
                <span class="dt-ex-chip">
                    ${term}
                    <button data-idx="${idx}" title="Remover">&times;</button>
                </span>
            `).join('');

            chipsEl.querySelectorAll('button').forEach(btn => {
                btn.addEventListener('click', () => {
                    excludeConfig.terms.splice(Number(btn.dataset.idx), 1);
                    saveExcludeConfig();
                    renderExcludeModalContent();
                    renderBar();
                });
            });
        }

        if (!allTimelineTeams.length) {
            listEl.innerHTML = `<div class="dt-empty">Atualize o Gantt para listar as equipes disponíveis.</div>`;
        } else {
            const rows = allTimelineTeams.map(t => {
                const matched = isTeamExcluded({ id: t.id, name: t.name, data: { vehicleNumber: t.vehicle } });
                return `
                    <tr>
                        <td style="font-weight:600; ${matched ? 'color:#71717a; text-decoration:line-through;' : ''}">${t.name}</td>
                        <td style="font-size:12px; color:#a1a1aa;">${t.vehicle || '-'}</td>
                        <td style="text-align:right;">
                            <button class="dt-ex-team-btn ${matched ? 'is-hidden' : ''}" data-name="${t.name.replace(/"/g, '&quot;')}" data-vehicle="${t.vehicle.replace(/"/g, '&quot;')}">
                                ${matched ? '<i class="pi pi-eye-slash"></i> Oculta' : '<i class="pi pi-eye"></i> Visível'}
                            </button>
                        </td>
                    </tr>
                `;
            }).join('');

            listEl.innerHTML = `
                <table class="dt-tags-table">
                    <thead><tr><th>Equipe</th><th>Viatura</th><th style="text-align:right;">Status</th></tr></thead>
                    <tbody>${rows}</tbody>
                </table>
            `;

            listEl.querySelectorAll('.dt-ex-team-btn').forEach(btn => {
                btn.addEventListener('click', () => {
                    const teamName = btn.dataset.name;
                    const vehicle = btn.dataset.vehicle;
                    const fakeGroup = { id: '', name: teamName, data: { vehicleNumber: vehicle } };

                    if (isTeamExcluded(fakeGroup)) {
                        const haystack = normalizeText(`${teamName} ${vehicle}`);
                        excludeConfig.terms = excludeConfig.terms.filter(term => !haystack.includes(normalizeText(term)));
                    } else {
                        const vtrNum = vehicle.match(/^\d{3,6}/)?.[0];
                        excludeConfig.terms.push(vtrNum || teamName);
                        excludeConfig.enabled = true;
                    }
                    saveExcludeConfig();
                    renderExcludeModalContent();
                    renderBar();
                });
            });
        }
    }

    function openExcludeModal() {
        ensureModals();
        renderExcludeModalContent();
        document.getElementById('dt-exclude-overlay').style.display = 'flex';
        setTimeout(() => document.getElementById('dt-ex-input')?.focus(), 50);
    }

    function formatGroupedTagsCopy(lista) {
        const byRegional = new Map();
        lista.forEach(item => {
            const reg = item.regional || 'OUTROS';
            const eq = item.equipe || 'Sem equipe';
            if (!byRegional.has(reg)) byRegional.set(reg, new Map());
            const eqMap = byRegional.get(reg);
            if (!eqMap.has(eq)) eqMap.set(eq, new Set());
            eqMap.get(eq).add(item.os);
        });

        const blocks = [];
        [...byRegional.keys()].sort().forEach(reg => {
            const lines = [`${reg}:`, ''];
            const eqMap = byRegional.get(reg);
            [...eqMap.keys()].sort().forEach(eq => {
                const eqPrefix = /^\d+$/.test(eq) ? `EQ ${eq}` : eq;
                lines.push(`- ${eqPrefix} - ${[...eqMap.get(eq)].join(', ')}`);
            });
            blocks.push(lines.join('\n'));
        });
        return blocks.join('\n\n');
    }

    function openModal(activeKey) {
        ensureModals();
        harvestTypesFromTable();

        const overlay = document.getElementById('dt-tags-overlay');
        const tabsEl = document.getElementById('dt-tags-tabs');
        const bodyEl = document.getElementById('dt-tags-body');
        const footerEl = document.getElementById('dt-tags-footer');
        const batchInput = document.getElementById('dt-batch-input');
        const groupedBtn = document.getElementById('dt-batch-copy-grouped');

        tabsEl.innerHTML = '';
        for (const [key, cfg] of Object.entries(TAGS_CONFIG)) {
            const btn = document.createElement('button');
            btn.className = `dt-tab-btn ${key === activeKey ? 'active' : ''}`;
            btn.innerHTML = `<i class="pi ${cfg.iconClass}" style="color:${cfg.color}"></i> ${cfg.label} (${dadosAtuais[key].length})`;
            btn.addEventListener('click', () => openModal(key));
            tabsEl.appendChild(btn);
        }

        const lista = dadosAtuais[activeKey];
        if (!lista.length) {
            bodyEl.innerHTML = `<div class="dt-empty">Nenhuma OS encontrada com esta tag no Gantt atual (SJ/LF).</div>`;
            footerEl.style.display = 'none';
        } else {
            const rows = lista.map((item) => {
                const tipoAtual = orderTypeCache.get(item.os) || item.tipo || '';
                const labelOs = tipoAtual ? `${tipoAtual} ${item.os}` : item.os;
                const eqTitle = item.equipeNome ? item.equipeNome.replace(/"/g, '&quot;') : '';
                return `
                    <tr>
                        <td>
                            <div class="dt-os-cell">
                                <span class="dt-os-link" data-os="${item.os}" title="Abrir detalhes da OS">${labelOs}</span>
                                <button class="dt-os-filter-btn" data-os="${item.os}" title="Filtrar no Gantt">
                                    <i class="pi pi-search"></i>
                                </button>
                            </div>
                        </td>
                        <td title="${eqTitle}">${item.equipe}</td>
                        <td>${item.status}</td>
                    </tr>
                `;
            }).join('');

            bodyEl.innerHTML = `
                <table class="dt-tags-table">
                    <thead><tr><th>Tipo / Nº da OS</th><th>Equipe</th><th>Status</th></tr></thead>
                    <tbody>${rows}</tbody>
                </table>
            `;

            const osUnicas = [...new Set(lista.map(i => i.os))];
            batchInput.value = osUnicas.join(', ');
            footerEl.style.display = 'flex';

            if (groupedBtn) {
                groupedBtn.onclick = () => {
                    navigator.clipboard?.writeText(formatGroupedTagsCopy(lista));
                    groupedBtn.innerHTML = `<i class="pi pi-check"></i> Copiado!`;
                    setTimeout(() => { groupedBtn.innerHTML = `<i class="pi pi-users"></i> Copiar p/ Equipe`; }, 1500);
                };
            }

            bodyEl.querySelectorAll('.dt-os-link').forEach(el => {
                el.addEventListener('click', () => {
                    const os = el.dataset.os;
                    navigator.clipboard?.writeText(os);
                    overlay.style.display = 'none';
                    setTimeout(() => openOrderDetails(os), 50);
                });
            });

            bodyEl.querySelectorAll('.dt-os-filter-btn').forEach(btn => {
                btn.addEventListener('click', () => {
                    const os = btn.dataset.os;
                    navigator.clipboard?.writeText(os);
                    const ganttSearch = document.querySelector('app-gantt-filter input');
                    if (ganttSearch) {
                        ganttSearch.value = os;
                        ganttSearch.dispatchEvent(new Event('input', { bubbles: true }));
                    }
                    overlay.style.display = 'none';
                });
            });

            fetchMissingTypes(osUnicas);
        }

        overlay.style.display = 'flex';
    }

    // =========================================================================
    // MODAIS DE PRODUÇÃO (US) E RAMAL
    // =========================================================================

    async function openUSModal(forceScan = false, clearTodayCache = false) {
        ensureModals();
        const overlay = document.getElementById('dt-us-overlay');
        const progressEl = document.getElementById('dt-us-progress');
        const bodyEl = document.getElementById('dt-us-body');
        const totalBadge = document.getElementById('dt-us-total-badge');
        const pendingBadge = document.getElementById('dt-us-pending-badge');
        const cloudInfoEl = document.getElementById('dt-us-cloud-info');
        const copyBtn = document.getElementById('dt-us-copy');
        const copyTotalsBtn = document.getElementById('dt-us-copy-totals');

        overlay.style.display = 'flex';

        if (!finalizadasAtuais.length) {
            progressEl.style.display = 'none';
            totalBadge.textContent = '0,00 US';
            pendingBadge.textContent = '';
            bodyEl.innerHTML = `<div class="dt-empty">Nenhuma OS Finalizada / Concluída / Inconsistência (SJ/LF) no Gantt atual.</div>`;
            return;
        }

        if (clearTodayCache) {
            finalizadasAtuais.forEach(f => {
                const cur = ramalCache.get(f.os);
                if (cur && cur.origemCod === 'MANUAL') return;
                ramalCache.delete(f.os);
                emptyCodeRetries.delete(f.os);
            });
            persistCaches();
        }

        if (forceScan) {
            progressEl.style.display = 'block';
            progressEl.textContent = clearTodayCache
                ? 'Reconsultando OSs direto no Digiteam...'
                : 'Sincronizando nuvem e varrendo OSs pendentes...';
            await runBackgroundScan(true, (done, total, limited) => {
                progressEl.textContent = limited
                    ? `⚠️ Limite atingido. Parcial (${done}/${total}).`
                    : `Varrendo OSs... (${done}/${total})`;
            }, clearTodayCache);
            if (!rateLimited) progressEl.style.display = 'none';
        } else {
            progressEl.style.display = 'none';
        }

        cloudInfoEl.textContent = `Polos: ${activeTimelinePolos.join('/') || '-'} • Cache (3d): ${ramalCache.size} OSs • ${cloudStatus}`;

        const porEquipe = new Map();
        let totalGeralUS = 0;
        let lidas = 0;

        finalizadasAtuais.forEach(item => {
            const info = ramalCache.get(item.os);
            if (!info || !info.setor) return;
            lidas++;
            const usVal = getOrderUS(item, info);

            if (!porEquipe.has(item.equipe)) {
                porEquipe.set(item.equipe, { itens: [], totalUS: 0, produtivas: 0, improdutivas: 0 });
            }
            const grupo = porEquipe.get(item.equipe);
            const isProd = item.produtiva !== false && info.produtiva !== false;
            grupo.itens.push({ ...item, info, usVal, isProd });
            grupo.totalUS += usVal;
            if (isProd) grupo.produtivas++; else grupo.improdutivas++;
            totalGeralUS += usVal;
        });

        totalBadge.textContent = `${formatUS(totalGeralUS)} US`;
        const faltam = finalizadasAtuais.length - lidas;
        pendingBadge.textContent = faltam > 0
            ? `(${lidas}/${finalizadasAtuais.length} lidas • ${faltam} na fila de 1 min)`
            : `(${lidas}/${finalizadasAtuais.length} lidas)`;

        if (!porEquipe.size) {
            bodyEl.innerHTML = `<div class="dt-empty">Nenhuma OS foi varrida ainda. Aguarde o ciclo de 1 min ou clique em <b>Varredura Forçada</b>.</div>`;
            return;
        }

        const equipesOrdenadas = [...porEquipe.entries()].sort((a, b) => b[1].totalUS - a[1].totalUS);
        const totalProd = equipesOrdenadas.reduce((acc, [, g]) => acc + g.produtivas, 0);
        const totalImprod = equipesOrdenadas.reduce((acc, [, g]) => acc + g.improdutivas, 0);
        const horaAtual = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
        const dataBR = formatDateBR(TODAY);

        let html = '';
        const resumoLinhas = [
            `📊 *PRODUÇÃO EM TEMPO REAL (US)*`,
            `📅 ${dataBR} às ${horaAtual}`,
            `🏆 *TOTAL GERAL: ${formatUS(totalGeralUS)} US* (${totalProd} prod. | ${totalImprod} improd.)`,
            `────────────────────`
        ];
        const totaisLinhas = [
            `📊 *RANKING DE PRODUÇÃO (US) — ${dataBR} (${horaAtual})*`,
            `────────────────────`
        ];

        equipesOrdenadas.forEach(([equipe, grupo], idx) => {
            const equipeLabel = formatTeamLabel(equipe);
            const equipeNomeOriginal = grupo.itens[0]?.equipeNome || '';
            resumoLinhas.push(``, `👷 *${idx + 1}. ${equipeLabel}*`, `💰 *${formatUS(grupo.totalUS)} US* (${grupo.produtivas} prod. / ${grupo.improdutivas} improd.)`);
            totaisLinhas.push(`${idx + 1}. *${equipeLabel}* → *${formatUS(grupo.totalUS)} US* (${grupo.produtivas}P / ${grupo.improdutivas}I)`);

            const rows = grupo.itens.map(it => {
                const tipo = orderTypeCache.get(it.os) || it.tipo || '';
                const labelOs = tipo ? `${tipo} ${it.os}` : it.os;
                const statusMini = it.statusOS && it.statusOS !== 'FINALIZADA'
                    ? `<span class="dt-status-mini">${it.statusOS === 'INCONSISTENCIA' ? 'Incons.' : 'Concl.'}</span>`
                    : '';
                const setorCls = it.info.setor === 'COD' ? 'dt-setor-cod' : 'dt-setor-csi';
                const areaLabel = it.info.area === 'R' ? 'Rural' : 'Urb.';
                const eletrLabel = `${it.info.eletricistas || 2}E`;
                const hasCodes = Array.isArray(it.info.allCodes) && it.info.allCodes.length > 0;
                const isHourly = hasCodes && it.info.allCodes.some(c => HOURLY_US_CODES.has(normalizeClosingCode(c.code)));
                const hoursTag = isHourly ? ` • ${formatHours(it.info.execHours)}` : '';
                const codigosText = hasCodes
                    ? it.info.allCodes.map(c => c.amount > 1 ? `${c.code}(${c.amount})` : c.code).join(', ')
                    : (it.info.origemCod === 'GDIS' ? 'GDIS' : '-');

                let codigosHtml = '';
                if (hasCodes) {
                    const manualBadge = it.info.origemCod === 'MANUAL'
                        ? `<span class="dt-manual-chip dt-manual-edit" data-os="${it.os}" title="Editado manualmente — clique para alterar">✎</span>`
                        : '';
                    codigosHtml = `${codigosText}${isHourly ? ` <span class="dt-code-chip" style="color:#38bdf8;">${formatHours(it.info.execHours)}</span>` : ''}${manualBadge}`;
                } else {
                    const btnLabel = it.info.origemCod === 'GDIS' ? 'GDIS ✎' : '- ✎';
                    const titleTip = `${it.info.diagNote || 'Sem códigos'} — Clique para informar códigos manualmente`.replace(/"/g, '&quot;');
                    codigosHtml = `<span class="dt-gdis-edit-btn dt-manual-edit" data-os="${it.os}" title="${titleTip}">${btnLabel}</span>`;
                }

                let usHtml = '';
                let statusIcon = '✅';
                let valorTxt = `*${formatUS(it.usVal)} US*`;

                if (it.isProd) {
                    usHtml = `<span style="font-weight:700; color:#4ade80;">${formatUS(it.usVal)}</span>`;
                } else if (it.usVal > 0) {
                    usHtml = `<span style="font-weight:700; color:#fbbf24;">${formatUS(it.usVal)} <small>(Imp.)</small></span>`;
                    statusIcon = '⚠️';
                    valorTxt = `*${formatUS(it.usVal)} US* _(Imp.)_`;
                } else {
                    usHtml = `<span style="color:#f87171; font-size:11px;">0,00 (Improd.)</span>`;
                    statusIcon = '❌';
                    valorTxt = `0,00 US _(Improd.)_`;
                }

                resumoLinhas.push(`  ${statusIcon} ${labelOs} | ${it.info.setor} • ${areaLabel} • ${eletrLabel} | Cód: ${codigosText}${hoursTag} → ${valorTxt}`);

                return `
                    <tr>
                        <td><span class="dt-os-link dt-us-os" data-os="${it.os}">${labelOs}</span>${statusMini}</td>
                        <td><span class="dt-setor-chip ${setorCls}">${it.info.setor}</span></td>
                        <td style="font-size:12px;">${areaLabel} • ${eletrLabel}</td>
                        <td style="font-size:12px; color:#d4d4d8;">${codigosHtml}</td>
                        <td style="white-space:nowrap;">${usHtml}</td>
                    </tr>
                `;
            }).join('');

            html += `
                <div class="dt-ramal-team-card">
                    <div class="dt-ramal-team-head">
                        <span title="${equipeNomeOriginal.replace(/"/g, '&quot;')}">${equipeLabel}</span>
                        <span class="dt-ramal-badge" style="color:#4ade80; border-color:#22c55e; background:rgba(34,197,94,0.18);">
                            ${grupo.itens.length} OS(s) • ${formatUS(grupo.totalUS)} US
                        </span>
                    </div>
                    <table class="dt-tags-table">
                        <thead><tr><th>OS</th><th>Setor</th><th>Área / Eq.</th><th>Códigos</th><th>US</th></tr></thead>
                        <tbody>${rows}</tbody>
                    </table>
                </div>
            `;
        });

        totaisLinhas.push(`────────────────────`, `🏆 *TOTAL GERAL: ${formatUS(totalGeralUS)} US* (${totalProd} prod. | ${totalImprod} improd.)`);
        bodyEl.innerHTML = html;

        bodyEl.querySelectorAll('.dt-us-os').forEach(el => {
            el.addEventListener('click', () => {
                navigator.clipboard?.writeText(el.dataset.os);
                overlay.style.display = 'none';
                setTimeout(() => openOrderDetails(el.dataset.os), 50);
            });
        });

        bodyEl.querySelectorAll('.dt-manual-edit').forEach(btn => {
            btn.addEventListener('click', () => handleManualCodeEdit(btn.dataset.os));
        });

        copyBtn.onclick = () => {
            navigator.clipboard?.writeText(resumoLinhas.join('\n'));
            copyBtn.innerHTML = `<i class="pi pi-check"></i> Copiado!`;
            setTimeout(() => { copyBtn.innerHTML = `<i class="pi pi-copy"></i> Copiar Resumo`; }, 1500);
        };

        if (copyTotalsBtn) {
            copyTotalsBtn.onclick = () => {
                navigator.clipboard?.writeText(totaisLinhas.join('\n'));
                copyTotalsBtn.innerHTML = `<i class="pi pi-check"></i> Copiado!`;
                setTimeout(() => { copyTotalsBtn.innerHTML = `<i class="pi pi-list"></i> Copiar Totais`; }, 1500);
            };
        }
    }

    async function openRamalModal(forceRefresh = false) {
        ensureModals();
        const overlay = document.getElementById('dt-ramal-overlay');
        const progressEl = document.getElementById('dt-ramal-progress');
        const bodyEl = document.getElementById('dt-ramal-body');
        const totalBadge = document.getElementById('dt-ramal-total-badge');
        const cacheInfoEl = document.getElementById('dt-ramal-cache-info');
        const copyBtn = document.getElementById('dt-ramal-copy');

        overlay.style.display = 'flex';

        if (!finalizadasAtuais.length) {
            progressEl.style.display = 'none';
            totalBadge.textContent = '0 m';
            bodyEl.innerHTML = `<div class="dt-empty">Nenhuma OS Finalizada / Concluída (SJ/LF) no Gantt atual.</div>`;
            return;
        }

        if (forceRefresh) {
            finalizadasAtuais.forEach(f => {
                const cur = ramalCache.get(f.os);
                if (cur && cur.origemCod === 'MANUAL') return;
                ramalCache.delete(f.os);
                emptyCodeRetries.delete(f.os);
            });
            persistCaches();
        }

        const pendentes = forceRefresh ? finalizadasAtuais : finalizadasAtuais.filter(f => needsOrderFetch(f.os));
        if (pendentes.length) {
            progressEl.style.display = 'block';
            progressEl.textContent = 'Consultando formulários de conclusão...';
            await runBackgroundScan(true, (done, total, limited) => {
                progressEl.textContent = limited ? `⚠️ Limite atingido (${done}/${total}).` : `Consultando... (${done}/${total})`;
            }, forceRefresh);
            if (!rateLimited) progressEl.style.display = 'none';
        } else {
            progressEl.style.display = 'none';
        }

        cacheInfoEl.textContent = `Polos: ${activeTimelinePolos.join('/') || '-'} • Cache (3d): ${ramalCache.size} OSs • ${cloudStatus}`;

        const porEquipe = new Map();
        let totalGeral = 0;
        let totalOSsRamal = 0;

        finalizadasAtuais.forEach(item => {
            const info = ramalCache.get(item.os);
            if (!info || !info.hasRamal) return;
            const resolved = resolveRamalMeters(info);
            if (!porEquipe.has(item.equipe)) porEquipe.set(item.equipe, { itens: [], totalEquipe: 0 });
            const grupo = porEquipe.get(item.equipe);
            grupo.itens.push({ ...item, info, resolved });
            grupo.totalEquipe += resolved.effectiveMeters;
            totalGeral += resolved.effectiveMeters;
            totalOSsRamal++;
        });

        totalBadge.textContent = `${totalGeral} m`;
        if (!porEquipe.size) {
            bodyEl.innerHTML = `<div class="dt-empty">Nenhuma OS registrou uso de Ramal.</div>`;
            return;
        }

        const equipesOrdenadas = [...porEquipe.entries()].sort((a, b) => b[1].totalEquipe - a[1].totalEquipe);
        const horaAtual = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
        const dataBR = formatDateBR(TODAY);

        let html = '';
        const resumoLinhas = [
            `🔌 *CONSUMO DE RAMAL — ${dataBR} (${horaAtual})*`,
            `📏 *TOTAL GERAL: ${totalGeral} m* (${equipesOrdenadas.length} equipe(s) | ${totalOSsRamal} OS(s))`,
            `────────────────────`
        ];

        equipesOrdenadas.forEach(([equipe, grupo]) => {
            const equipeLabel = formatTeamLabel(equipe);
            const equipeNomeOriginal = grupo.itens[0]?.equipeNome || '';
            resumoLinhas.push(``, `👷 *${equipeLabel}* — *${grupo.totalEquipe} m* (${grupo.itens.length} OS)`);

            const rows = grupo.itens.map(it => {
                const tipo = orderTypeCache.get(it.os) || it.tipo || '';
                const labelOs = tipo ? `${tipo} ${it.os}` : it.os;
                const codes = Array.isArray(it.info.codes) ? it.info.codes : [];
                const { effectiveMeters, warnings } = it.resolved;
                const matBaseDesc = it.info.materials?.length
                    ? it.info.materials.map(m => `${m.name} (${m.qty}m)`).join('<br>')
                    : (it.info.croquiMeters ? `<em>Croqui: ${it.info.croquiMeters}m</em>` : '<em>Sem material lançado</em>');
                const warnHtml = warnings.length ? `<div>${warnings.map(w => `<span class="dt-ramal-warn">⚠️ ${w}</span>`).join('')}</div>` : '';
                const matResumoTxt = it.info.materials?.length
                    ? ` _(${it.info.materials.map(m => m.name.replace(/^0*\d+\s*-\s*/, '')).join(', ')})_`
                    : (it.info.croquiMeters ? ` _(Croqui)_` : '');
                const warnResumoTxt = warnings.length ? ` [⚠️ ${warnings.join(' | ')}]` : '';
                resumoLinhas.push(`  • ${labelOs} [${codes.join(', ') || 'Mat.'}] → *${effectiveMeters} m*${matResumoTxt}${warnResumoTxt}`);

                return `
                    <tr>
                        <td><span class="dt-os-link dt-ramal-os" data-os="${it.os}">${labelOs}</span></td>
                        <td>${codes.map(c => `<span class="dt-code-chip">${c}</span>`).join('') || '-'}</td>
                        <td style="font-size:12px;">${matBaseDesc}${warnHtml}</td>
                        <td style="font-weight:700; color:${warnings.length ? '#fbbf24' : '#2dd4bf'}; white-space:nowrap;">${effectiveMeters} m</td>
                    </tr>
                `;
            }).join('');

            html += `
                <div class="dt-ramal-team-card">
                    <div class="dt-ramal-team-head">
                        <span title="${equipeNomeOriginal.replace(/"/g, '&quot;')}">${equipeLabel}</span>
                        <span class="dt-ramal-badge">${grupo.itens.length} OS(s) • ${grupo.totalEquipe} m</span>
                    </div>
                    <table class="dt-tags-table">
                        <thead><tr><th>OS</th><th>Cód.</th><th>Material / Cabo</th><th>Qtd.</th></tr></thead>
                        <tbody>${rows}</tbody>
                    </table>
                </div>
            `;
        });

        bodyEl.innerHTML = html;
        bodyEl.querySelectorAll('.dt-ramal-os').forEach(el => {
            el.addEventListener('click', () => {
                navigator.clipboard?.writeText(el.dataset.os);
                overlay.style.display = 'none';
                setTimeout(() => openOrderDetails(el.dataset.os), 50);
            });
        });
        copyBtn.onclick = () => {
            navigator.clipboard?.writeText(resumoLinhas.join('\n'));
            copyBtn.innerHTML = `<i class="pi pi-check"></i> Copiado!`;
            setTimeout(() => { copyBtn.innerHTML = `<i class="pi pi-copy"></i> Copiar Resumo`; }, 1500);
        };
    }

    // =========================================================================
    // VARREDURA DOM & INICIALIZAÇÃO
    // =========================================================================

    function scanGanttDOM() {
        harvestTypesFromTable();
        document.querySelectorAll('.vis-center .vis-foreground .vis-item.vis-range:not(.order-displacement):not(.blank)').forEach(item => {
            for (const [key, cfg] of Object.entries(TAGS_CONFIG)) {
                item.classList.toggle(`dt-hl-${key}`, Boolean(item.querySelector(`i.${cfg.iconClass}`)));
            }
            const osSpan = item.querySelector('.vis-item-content span');
            const osNum = osSpan ? osSpan.textContent.trim() : '';
            const pb = osNum ? getPainelInfoForOrder(osNum) : null;
            const nivel = pb ? String(pb.Nivel || '').toUpperCase() : '';
            item.classList.toggle('dt-hl-pb-critico', nivel === 'CRITICO');
            item.classList.toggle('dt-hl-pb-medio', nivel === 'MEDIO');
        });
        if (hasTimelineJson) {
            renderBar();
            updateGanttTeamUSBages();
        }
    }

    function scheduleScan() {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(async () => {
            scanGanttDOM();
            if (!autoRefreshAttempted && !autoRefreshRunning && !autoDateRunning) await applyAutoRefresh1Min(false);
            if (!autoDateAttempted && !autoDateRunning && !autoRefreshRunning) await applySixMonthDateFilter(false);
        }, 350);
    }

    function initUI() {
        injectStyles();
        if (isCloudEnabled()) syncFromCloud(true, true);
        const observer = new MutationObserver((mutations) => {
            const relevante = mutations.some(m => {
                const el = m.target.nodeType === 1 ? m.target : m.target.parentElement;
                return el && !el.closest('#dt-tags-bar, .dt-overlay, .dt-team-us-badge');
            });
            if (relevante) scheduleScan();
        });
        observer.observe(document.body, { childList: true, subtree: true });
        scheduleScan();

        let refreshTries = 0;
        const refreshBootTimer = setInterval(() => {
            refreshTries++;
            if (autoRefreshAttempted || refreshTries >= 12) { clearInterval(refreshBootTimer); return; }
            applyAutoRefresh1Min(false);
        }, 1500);

        clearInterval(bgScanTimer);
        bgScanTimer = setInterval(() => runBackgroundScan(false), 60000);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initUI);
    else initUI();
})();
