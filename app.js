'use strict';
/* App de dieta — PWA. Estado local (localStorage) + sincronização com Google Sheets via Apps Script. */

const LS_ESTADO = 'dieta.estado';
const LS_CONFIG = 'dieta.config';
const LS_PENDENTE = 'dieta.pendente';
const NUTRI = ['kcal', 'carb', 'prot', 'gord', 'fibra', 'acucar', 'sodio'];
const ROTULO = { kcal: 'Kcal', carb: 'Carb (g)', prot: 'Prot (g)', gord: 'Gord (g)', fibra: 'Fibra (g)', acucar: 'Açúcares (g)', sodio: 'Sódio (mg)' };

let estado = null;          // dados do usuário
let config = JSON.parse(localStorage.getItem(LS_CONFIG) || '{}'); // { url, token }
let taco = [];              // [{id,nome,cat,kcal,carb,prot,gord,fibra,sodio}]
let abaAtual = 'dieta';
let listaCalc = [];         // itens temporários da calculadora

const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const r1 = n => (n == null || isNaN(n)) ? '–' : (Math.round(n * 10) / 10).toLocaleString('pt-BR');
const r0 = n => (n == null || isNaN(n)) ? '–' : Math.round(n).toLocaleString('pt-BR');
const norm = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const hoje = () => new Date().toISOString().slice(0, 10);
const uid = () => Math.random().toString(36).slice(2, 9);

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('on'), 2200);
}

/* ---------- Estado padrão (vazio). Os dados reais vêm da planilha. ---------- */
function estadoVazio() {
  return {
    versao: 1, atualizadoEm: new Date(0).toISOString(),
    perfil: { peso: 65 },
    referencias: {
      carbMin: 3, carbMax: 5, protMin: 1.8, protMax: 2, gordMin: 0.8, gordMax: 1,
      gordPctMin: 15, gordPctMax: 20, kcalRef: '2.743 ou 3.053', superavit: 'Superávit 5-7% (~200 kcal)',
      fibraPor1000: 14, ganho: '200-350 g por mês', obs: ''
    },
    alimentos: [], dieta: { nome: 'Dieta', refeicoes: [] }, historico: [], extras: []
  };
}

/* ---------- Alimentos ---------- */
function acharAlimento(ref) {
  if (!ref) return null;
  if (ref.startsWith('t:')) {
    const id = +ref.slice(2); const f = taco.find(a => a.id === id);
    return f ? { ...f, ref, base: 'g', fonte: 'TACO' } : null;
  }
  const f = estado.alimentos.find(a => 'u:' + a.id === ref);
  return f ? { ...f, ref } : null;
}
const plural = (u, q) => (q != 1 && !/s$/.test(u) && u !== 'un') ? u + 's' : u;
function unidadeTxt(f) { return f.base === 'un' ? (f.unidadeNome || 'un') : f.base; }
// calcula nutrientes para uma quantidade (g/ml => valores por 100; un => valores por unidade)
function calcular(f, qtd) {
  const fator = f.base === 'un' ? qtd : qtd / 100;
  const o = {};
  for (const k of NUTRI) o[k] = (f[k] == null || f[k] === '') ? null : f[k] * fator;
  return o;
}
function somar(lista) {
  const t = Object.fromEntries(NUTRI.map(k => [k, 0]));
  for (const n of lista) for (const k of NUTRI) t[k] += n[k] || 0;
  return t;
}
function buscar(termo, limite = 40) {
  const q = norm(termo).split(/\s+/).filter(Boolean);
  if (!q.length) return [];
  const casa = nome => { const n = norm(nome); return q.every(p => n.includes(p)); };
  const meus = estado.alimentos.filter(a => casa(a.nome)).map(a => acharAlimento('u:' + a.id));
  const tc = taco.filter(a => a.kcal != null && casa(a.nome)).map(a => acharAlimento('t:' + a.id));
  return [...meus, ...tc].slice(0, limite);
}
// confere se kcal bate com 4/4/9 (avisa erro de rótulo)
function checarAtwater(f) {
  if (!f.kcal || f.carb == null || f.prot == null || f.gord == null) return null;
  const est = f.carb * 4 + f.prot * 4 + f.gord * 9;
  const dif = (f.kcal - est) / est;
  return Math.abs(dif) > 0.15 ? { est, dif } : null;
}

/* ---------- Persistência e sync ---------- */
function salvarLocal(marcarPendente = true) {
  estado.atualizadoEm = new Date().toISOString();
  localStorage.setItem(LS_ESTADO, JSON.stringify(estado));
  if (marcarPendente) { localStorage.setItem(LS_PENDENTE, '1'); agendarSync(); }
  pintarSync();
}
function pintarSync(erro) {
  const el = $('#sync');
  if (!config.url) { el.className = 'sync'; el.title = 'Sem planilha configurada'; el.textContent = '○ local'; return; }
  if (erro) { el.className = 'sync erro'; el.title = erro; el.textContent = '● erro'; return; }
  const pend = localStorage.getItem(LS_PENDENTE);
  el.className = 'sync ' + (pend ? 'pendente' : 'ok');
  el.textContent = pend ? '● salvando' : '● salvo';
  el.title = pend ? 'Alterações ainda não enviadas à planilha' : 'Sincronizado com a planilha';
}
let syncTimer;
function agendarSync() { clearTimeout(syncTimer); syncTimer = setTimeout(enviar, 1500); }

async function api(acao, dados) {
  if (!config.url) throw new Error('Planilha não configurada');
  const r = await fetch(config.url, {
    method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ acao, token: config.token, ...dados })
  });
  const j = await r.json();
  if (!j.ok) throw new Error(j.erro || 'Falha na planilha');
  return j;
}
// Monta as abas legíveis da planilha (formato da planilha original)
function montarVisao() {
  const fmtQ = (f, q) => f ? (f.base === 'un' ? `${r1(q)} ${plural(f.unidadeNome || 'un', q)}` : `${q}${f.base}`) : q;
  const num = v => (v == null || isNaN(v)) ? '' : Math.round(v * 100) / 100;
  const vals = n => [num(n.carb), num(n.prot), num(n.gord), num(n.kcal), num(n.fibra), num(n.acucar), num(n.sodio)];
  const CAB = ['Carboidrato(g)', 'Proteína(g)', 'Gordura(g)', 'Caloria(Kcal)', 'Fibra', 'Açúcares', 'Sódio'];

  // Dieta atual
  const { porRef, total } = totaisDieta();
  const L = [[estado.dieta.nome, '', 'Atualizado em ' + new Date().toLocaleString('pt-BR')], [], ['', '', 'Quantidade', ...CAB]];
  const T = ['total', '', 'cab'];
  estado.dieta.refeicoes.forEach((r, k) => {
    L.push([r.nome, '', '', ...vals(porRef[k])]); T.push('ref');
    r.itens.forEach(it => { const { f, n } = nutriItem(it); L.push([f ? f.nome : '?', '', fmtQ(f, it.qtd), ...vals(n)]); T.push('item'); });
  });
  L.push(['Total', '', '', ...vals(total)]); T.push('total');
  const R = estado.referencias, p = estado.perfil.peso, m = metas();
  L.push([], [], ['', '', `Peso ${p} kg`, 'Carboidrato', 'Proteína', 'Gordura', 'Caloria', 'Fibra', 'Ganho']); T.push('', '', 'cab');
  L.push(['', '', 'Parâmetros', `${R.carbMin}-${R.carbMax}g/kg`, `${R.protMin}-${R.protMax}g/kg`, `${R.gordMin}-${R.gordMax}g/kg | ${R.gordPctMin}-${R.gordPctMax}%`, R.kcalRef, `${R.fibraPor1000}g/1000kcal`, R.ganho]); T.push('param');
  L.push(['', '', 'Meta (g)', `${r0(m.carb[0])}-${r0(m.carb[1])}`, `${r0(m.prot[0])}-${r0(m.prot[1])}`, `${r0(m.gord[0])}-${r0(m.gord[1])}`, R.superavit, r1(R.fibraPor1000 * total.kcal / 1000), '']); T.push('param');
  if (R.obs) { L.push([], ['Observações', '', R.obs]); T.push('', 'param'); }
  const dieta = { nome: 'Dieta atual', linhas: L, tipos: T, numeros: [4, 7], larguras: [230, 20, 110], congelar: 3 };

  // Meus alimentos
  const A = [['Alimento', 'Valores por', 'Kcal', 'Carb (g)', 'Prot (g)', 'Gord (g)', 'Fibra (g)', 'Açúcares (g)', 'Sódio (mg)', 'Fonte']];
  estado.alimentos.forEach(a => A.push([a.nome, a.base === 'un' ? '1 ' + (a.unidadeNome || 'un') : '100 ' + a.base, num(a.kcal), num(a.carb), num(a.prot), num(a.gord), num(a.fibra), num(a.acucar), num(a.sodio), a.fonte || '']));
  const alim = { nome: 'Meus alimentos', linhas: A, tipos: ['cab'], larguras: [260, 100], congelar: 1 };

  // Extras
  const E = [['Data', 'Alimento', 'Quantidade', ...CAB]];
  [...estado.extras].sort((a, b) => b.data.localeCompare(a.data)).forEach(e => E.push([e.data.split('-').reverse().join('/'), e.nome, `${e.qtd} ${e.unidade}`, ...vals(e)]));
  const extras = { nome: 'Extras', linhas: E, tipos: ['cab'], larguras: [90, 260], congelar: 1 };

  // Histórico
  const H = [['Versão', 'Data', 'Refeição', 'Alimento', 'Quantidade', 'Kcal', 'Carb (g)', 'Prot (g)', 'Gord (g)']], HT = ['cab'];
  [...estado.historico].reverse().forEach(v => {
    const tv = totaisDieta(v.dieta);
    H.push([v.dieta.nome, new Date(v.data).toLocaleDateString('pt-BR'), 'TOTAL', '', '', num(tv.total.kcal), num(tv.total.carb), num(tv.total.prot), num(tv.total.gord)]); HT.push('ref');
    v.dieta.refeicoes.forEach(r => r.itens.forEach(it => { const { f, n } = nutriItem(it); H.push(['', '', r.nome, f ? f.nome : '?', fmtQ(f, it.qtd), num(n.kcal), num(n.carb), num(n.prot), num(n.gord)]); HT.push('item'); }));
  });
  const hist = { nome: 'Histórico', linhas: H, tipos: HT, larguras: [160, 90, 120, 240], congelar: 1 };

  return { abas: [dieta, alim, extras, hist] };
}

async function enviar() {
  if (!config.url || !localStorage.getItem(LS_PENDENTE)) return;
  try {
    await api('salvar', { estado, visao: montarVisao() });
    localStorage.removeItem(LS_PENDENTE); pintarSync();
  } catch (e) { pintarSync(e.message); }
}
async function baixar() {
  if (!config.url) return false;
  try {
    const j = await api('ler', {});
    if (!j.estado) { pintarSync(); return true; } // planilha nova: o app envia os dados locais
    const pend = localStorage.getItem(LS_PENDENTE);
    if (!pend || new Date(j.estado.atualizadoEm) > new Date(estado.atualizadoEm)) {
      estado = Object.assign(estadoVazio(), j.estado);
      localStorage.setItem(LS_ESTADO, JSON.stringify(estado));
      localStorage.removeItem(LS_PENDENTE);
    } else { await enviar(); }
    pintarSync(); return true;
  } catch (e) { pintarSync(e.message); return false; }
}
window.addEventListener('online', enviar);

/* ---------- Cálculos da dieta ---------- */
function nutriItem(it) {
  const f = acharAlimento(it.ref);
  if (!f) return { f: null, n: Object.fromEntries(NUTRI.map(k => [k, 0])) };
  return { f, n: calcular(f, +it.qtd || 0) };
}
function totaisDieta(d = estado.dieta) {
  const porRef = d.refeicoes.map(r => somar(r.itens.map(it => nutriItem(it).n)));
  return { porRef, total: somar(porRef) };
}
function metas() {
  const p = +estado.perfil.peso || 0, R = estado.referencias;
  return {
    carb: [R.carbMin * p, R.carbMax * p], prot: [R.protMin * p, R.protMax * p], gord: [R.gordMin * p, R.gordMax * p]
  };
}
function status(v, [a, b]) { return v < a * 0.98 ? 'baixo' : v > b * 1.02 ? 'alto' : 'ok'; }

/* ---------- Telas ---------- */
const telas = {};

telas.dieta = () => {
  const d = estado.dieta;
  const { porRef, total } = totaisDieta();
  const m = metas(), p = +estado.perfil.peso || 1;
  const kpi = (k, cls, nome) => {
    const st = status(total[k], m[k]);
    const pct = Math.min(100, total[k] / m[k][1] * 100);
    return `<div class="kpi ${cls}"><b>${r0(total[k])}g</b><span>${nome} · ${r1(total[k] / p)} g/kg</span>
      <div class="barra"><i style="width:${pct}%"></i></div>
      <div class="faixa st-${st}">meta ${r0(m[k][0])}–${r0(m[k][1])}g ${st === 'ok' ? '✓' : st === 'baixo' ? '↓' : '↑'}</div></div>`;
  };
  const fibraMeta = estado.referencias.fibraPor1000 * total.kcal / 1000;
  const pctG = total.kcal ? total.gord * 9 / total.kcal * 100 : 0;
  let h = `<div class="card">
    <h2><span>${esc(d.nome)} <button class="x" data-acao="renomear-dieta" title="Renomear dieta">✎</button></span><small>${r0(total.kcal)} kcal</small></h2>
    <div class="resumo">
      <div class="kpi"><b>${r0(total.kcal)}</b><span>kcal</span><div class="faixa">ref. ${esc(estado.referencias.kcalRef)}</div></div>
      ${kpi('carb', 'c', 'Carb')}${kpi('prot', 'p', 'Prot')}${kpi('gord', 'g', 'Gord')}
    </div>
    <div class="faixa" style="margin-top:8px">Fibra ${r1(total.fibra)} g (meta ${r1(fibraMeta)} g) · Gordura ${r1(pctG)}% das kcal · Sódio ${r0(total.sodio)} mg</div>
  </div>`;
  d.refeicoes.forEach((ref, ri) => {
    const t = porRef[ri];
    h += `<div class="card"><h2><span>${esc(ref.nome)}</span><small>${r0(t.kcal)} kcal · C ${r0(t.carb)} · P ${r0(t.prot)} · G ${r0(t.gord)}
      <button class="x" data-acao="menu-ref" data-ri="${ri}" title="Opções">⋯</button></small></h2>`;
    ref.itens.forEach((it, ii) => {
      const { f, n } = nutriItem(it);
      h += `<div class="item">
        <div><div class="nome">${esc(f ? f.nome : '(alimento removido)')}</div>
        <div class="macros">${r0(n.kcal)} kcal · C ${r1(n.carb)} · P ${r1(n.prot)} · G ${r1(n.gord)}</div></div>
        <div class="qtd"><input type="number" inputmode="decimal" min="0" step="any" value="${it.qtd}" data-ri="${ri}" data-ii="${ii}" data-acao="qtd"><small>${f ? esc(unidadeTxt(f)) : ''}</small></div>
        <button class="x" data-acao="rm-item" data-ri="${ri}" data-ii="${ii}" title="Remover">✕</button></div>`;
    });
    h += `<div class="linha-botoes"><button class="b" data-acao="add-item" data-ri="${ri}">+ alimento</button></div></div>`;
  });
  h += `<div class="linha-botoes">
    <button class="b" data-acao="add-ref">+ refeição</button>
    <button class="b" data-acao="arquivar">Salvar cópia no histórico</button>
    <button class="b pri" data-acao="nova-dieta">Nova dieta</button></div>`;
  return h;
};

telas.calc = () => {
  const itens = listaCalc.map(it => ({ it, ...nutriItem(it) }));
  const t = somar(itens.map(x => x.n));
  let h = `<div class="card"><h2>Comeu fora da dieta? <small>calcule e registre</small></h2>
    <div class="faixa" style="margin-bottom:6px">1. Busque cada alimento e informe a quantidade · 2. Toque em "Registrar como extra".</div>
    <input id="busca-calc" placeholder="Buscar alimento (ex.: banana prata, arroz cozido)" autocomplete="off">
    <div id="res-calc" class="lista-busca"></div></div>`;
  h += `<div class="card"><h2>Lista <small>${r0(t.kcal)} kcal · C ${r1(t.carb)} · P ${r1(t.prot)} · G ${r1(t.gord)}</small></h2>`;
  if (!itens.length) h += `<div class="vazio">Busque um alimento acima e informe a quantidade.</div>`;
  itens.forEach(({ it, f, n }, i) => {
    h += `<div class="item"><div><div class="nome">${esc(f?.nome)}</div>
      <div class="macros">${r0(n.kcal)} kcal · C ${r1(n.carb)} · P ${r1(n.prot)} · G ${r1(n.gord)} · Fibra ${r1(n.fibra)}</div></div>
      <div class="qtd"><input type="number" inputmode="decimal" step="any" value="${it.qtd}" data-i="${i}" data-acao="qtd-calc"><small>${esc(unidadeTxt(f))}</small></div>
      <button class="x" data-acao="rm-calc" data-i="${i}">✕</button></div>`;
  });
  if (itens.length) h += `<div class="linha-botoes"><button class="b" data-acao="limpar-calc">Limpar</button>
    <button class="b pri" data-acao="registrar-extra">Registrar como extra de hoje</button></div>`;
  h += `</div>`;
  // extras registrados
  const ex = [...estado.extras].sort((a, b) => b.data.localeCompare(a.data)).slice(0, 60);
  h += `<div class="card"><h2>Extras registrados <small>fora da dieta</small></h2>`;
  if (!ex.length) h += `<div class="vazio">Nada registrado.</div>`;
  else {
    const porDia = {};
    ex.forEach(e => (porDia[e.data] ||= []).push(e));
    for (const [dia, lista] of Object.entries(porDia)) {
      const td = somar(lista);
      h += `<table><tr><th>${dia.split('-').reverse().join('/')}</th><th class="n">${r0(td.kcal)} kcal</th><th class="n">C ${r0(td.carb)}</th><th class="n">P ${r0(td.prot)}</th><th class="n">G ${r0(td.gord)}</th><th></th></tr>`;
      lista.forEach(e => h += `<tr><td>${esc(e.nome)} <small>${r1(e.qtd)} ${esc(e.unidade)}</small></td><td class="n">${r0(e.kcal)}</td><td class="n">${r1(e.carb)}</td><td class="n">${r1(e.prot)}</td><td class="n">${r1(e.gord)}</td>
        <td><button class="x" data-acao="rm-extra" data-id="${e.id}">✕</button></td></tr>`);
      h += `</table>`;
    }
  }
  return h + `</div>`;
};

telas.alimentos = () => {
  let h = `<div class="card"><h2>Meus alimentos <small>rótulos e valores próprios</small></h2>
    <div class="faixa">Estes valores têm prioridade sobre a TACO na busca.</div>
    <div class="linha-botoes"><button class="b pri" data-acao="novo-alim">+ novo alimento</button></div>`;
  const lista = [...estado.alimentos].sort((a, b) => a.nome.localeCompare(b.nome));
  lista.forEach(a => {
    const aw = checarAtwater(a);
    h += `<div class="res" data-acao="edit-alim" data-id="${a.id}"><b>${esc(a.nome)}</b>${aw ? ' <span class="tag" style="color:var(--alerta)">conferir kcal</span>' : ''}
      <small>por ${a.base === 'un' ? '1 ' + esc(a.unidadeNome || 'un') : '100 ' + a.base}: ${r0(a.kcal)} kcal · C ${r1(a.carb)} · P ${r1(a.prot)} · G ${r1(a.gord)} · ${esc(a.fonte || '')}</small></div>`;
  });
  h += `</div><div class="card"><h2>Buscar na TACO</h2>
    <input id="busca-taco" placeholder="Ver valores de qualquer alimento da TACO" autocomplete="off">
    <div id="res-taco" class="lista-busca"></div>
    <div class="faixa" style="margin-top:6px">TACO 4ª ed. (NEPA/UNICAMP). Valores por 100 g. ${taco.length} alimentos.</div></div>`;
  return h;
};

telas.refs = () => {
  const R = estado.referencias, p = +estado.perfil.peso || 0, m = metas();
  const { total } = totaisDieta();
  const linha = (nome, k, faixa, unid) => {
    const st = status(total[k], m[k]);
    return `<tr><td>${nome}</td><td>${faixa}</td><td class="n">${r0(m[k][0])}–${r0(m[k][1])} ${unid}</td><td class="n st-${st}">${r0(total[k])} ${unid}</td></tr>`;
  };
  return `<div class="card"><h2>Referências <small>para ${p} kg</small></h2>
    <table><tr><th></th><th>Parâmetro</th><th class="n">Meta</th><th class="n">Dieta atual</th></tr>
    ${linha('Carboidrato', 'carb', `${R.carbMin}–${R.carbMax} g/kg`, 'g')}
    ${linha('Proteína', 'prot', `${R.protMin}–${R.protMax} g/kg`, 'g')}
    ${linha('Gordura', 'gord', `${R.gordMin}–${R.gordMax} g/kg · ${R.gordPctMin}–${R.gordPctMax}% kcal`, 'g')}
    <tr><td>Calorias</td><td>${esc(R.kcalRef)}</td><td class="n">${esc(R.superavit)}</td><td class="n">${r0(total.kcal)} kcal</td></tr>
    <tr><td>Fibra</td><td>${R.fibraPor1000} g / 1000 kcal</td><td class="n">${r1(R.fibraPor1000 * total.kcal / 1000)} g</td><td class="n">${r1(total.fibra)} g</td></tr>
    <tr><td>Ganho</td><td colspan="3">${esc(R.ganho)}</td></tr>
    </table>
    <div class="faixa" style="margin-top:6px">Conversão: carboidrato e proteína 4 kcal/g · gordura 9 kcal/g.</div></div>
  <div class="card"><h2>Editar</h2>
    <div class="grid3">
      <label>Peso (kg)<input type="number" step="any" data-ref="peso" value="${p}"></label>
      <label>Carb mín g/kg<input type="number" step="any" data-ref="carbMin" value="${R.carbMin}"></label>
      <label>Carb máx g/kg<input type="number" step="any" data-ref="carbMax" value="${R.carbMax}"></label>
      <label>Prot mín g/kg<input type="number" step="any" data-ref="protMin" value="${R.protMin}"></label>
      <label>Prot máx g/kg<input type="number" step="any" data-ref="protMax" value="${R.protMax}"></label>
      <label>Fibra g/1000kcal<input type="number" step="any" data-ref="fibraPor1000" value="${R.fibraPor1000}"></label>
      <label>Gord mín g/kg<input type="number" step="any" data-ref="gordMin" value="${R.gordMin}"></label>
      <label>Gord máx g/kg<input type="number" step="any" data-ref="gordMax" value="${R.gordMax}"></label>
      <label>Gord % mín–máx<input data-ref="gordPct" value="${R.gordPctMin}-${R.gordPctMax}"></label>
    </div>
    <div class="grid2" style="margin-top:8px">
      <label>Calorias de referência<input data-ref="kcalRef" value="${esc(R.kcalRef)}"></label>
      <label>Superávit<input data-ref="superavit" value="${esc(R.superavit)}"></label>
      <label>Ganho esperado<input data-ref="ganho" value="${esc(R.ganho)}"></label>
    </div>
    <label style="margin-top:8px">Observações<textarea rows="4" data-ref="obs">${esc(R.obs)}</textarea></label>
  </div>`;
};

telas.mais = () => {
  const hist = [...estado.historico].reverse();
  let h = `<div class="card"><h2>Histórico de dietas</h2>`;
  if (!hist.length) h += `<div class="vazio">Nenhuma versão salva ainda. Use "Salvar versão no histórico" na aba Dieta.</div>`;
  hist.forEach(v => {
    const t = totaisDieta(v.dieta).total;
    h += `<div class="res" data-acao="ver-hist" data-id="${v.id}"><b>${esc(v.dieta.nome)}</b>
      <small>${new Date(v.data).toLocaleDateString('pt-BR')} · ${r0(t.kcal)} kcal · C ${r0(t.carb)} · P ${r0(t.prot)} · G ${r0(t.gord)}</small></div>`;
  });
  h += `</div><div class="card"><h2>Planilha Google</h2>
    <label>URL do Apps Script (termina em /exec)<input id="cfg-url" value="${esc(config.url || '')}" placeholder="https://script.google.com/macros/s/.../exec"></label>
    <label style="margin-top:8px">Código de acesso<input id="cfg-token" value="${esc(config.token || '')}" type="password"></label>
    <div class="linha-botoes"><button class="b pri" data-acao="salvar-cfg">Conectar</button>
    <button class="b" data-acao="sync-agora">Sincronizar agora</button></div></div>
  <div class="card"><h2>Backup</h2>
    <div class="faixa">A planilha guarda tudo e faz cópia semanal no seu Drive. Aqui você também pode baixar/restaurar um arquivo.</div>
    <div class="linha-botoes"><button class="b" data-acao="exportar">Baixar backup (.json)</button>
    <label class="b" style="text-align:center;color:var(--txt);font-size:15px">Restaurar backup<input type="file" accept=".json,application/json" id="importar" hidden></label></div></div>
  <div class="faixa" style="text-align:center">Fontes: TACO 4ª ed. (UNICAMP) · rótulos dos produtos · IBGE POF (preparações)</div>`;
  return h;
};

/* ---------- Render ---------- */
function render() {
  $('#view').innerHTML = telas[abaAtual]();
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('ativo', b.dataset.tab === abaAtual));
  if (abaAtual === 'calc') ligarBusca('#busca-calc', '#res-calc', f => pedirQtd(f, qtd => { listaCalc.push({ ref: f.ref, qtd }); render(); }));
  if (abaAtual === 'alimentos') ligarBusca('#busca-taco', '#res-taco', null, true);
}
function ligarBusca(inp, out, aoEscolher, soTaco) {
  const i = $(inp), o = $(out);
  i.addEventListener('input', () => {
    let rs = buscar(i.value);
    if (soTaco) rs = rs.filter(f => f.ref.startsWith('t:'));
    o.innerHTML = rs.map((f, k) => `<div class="res" data-k="${k}"><b>${esc(f.nome)}</b>
      <span class="tag ${f.ref.startsWith('t:') ? 'taco' : ''}">${f.ref.startsWith('t:') ? 'TACO' : 'meu'}</span>
      <small>${f.base === 'un' ? '1 ' + esc(f.unidadeNome) : '100 ' + f.base}: ${r0(f.kcal)} kcal · C ${r1(f.carb)} · P ${r1(f.prot)} · G ${r1(f.gord)} · Fibra ${r1(f.fibra)}</small></div>`).join('')
      || (i.value ? '<div class="vazio">Nada encontrado. Cadastre em "Meus alimentos".</div>' : '');
    o.onclick = e => { const el = e.target.closest('.res'); if (el && aoEscolher) aoEscolher(rs[+el.dataset.k]); };
  });
}

/* ---------- Modais ---------- */
function modal(html, ligar) {
  const d = $('#modal'); $('#modal-conteudo').innerHTML = html; d.showModal();
  d.onclick = e => { if (e.target === d) d.close(); };
  ligar && ligar(d);
}
function pedirQtd(f, ok, inicial) {
  const u = unidadeTxt(f);
  modal(`<h3 style="margin-top:0">${esc(f.nome)}</h3>
    <label>Quantidade (${esc(u)})<input id="m-qtd" type="number" inputmode="decimal" step="any" value="${inicial ?? (f.base === 'un' ? 1 : 100)}"></label>
    <div id="m-prev" class="aviso"></div>
    <div class="linha-botoes"><button class="b" id="m-cancel">Cancelar</button><button class="b pri" id="m-ok">OK</button></div>`, d => {
    const inp = $('#m-qtd'), prev = $('#m-prev');
    const at = () => { const n = calcular(f, +inp.value || 0); prev.textContent = `${r0(n.kcal)} kcal · C ${r1(n.carb)} g · P ${r1(n.prot)} g · G ${r1(n.gord)} g · Fibra ${r1(n.fibra)} g`; };
    inp.oninput = at; at(); inp.select();
    $('#m-cancel').onclick = () => d.close();
    $('#m-ok').onclick = () => { d.close(); ok(+inp.value || 0); };
    inp.onkeydown = e => { if (e.key === 'Enter') $('#m-ok').click(); };
  });
}
function escolherAlimento(ok) {
  modal(`<h3 style="margin-top:0">Adicionar alimento</h3><input id="m-busca" placeholder="Buscar" autocomplete="off"><div id="m-res" class="lista-busca"></div>
    <div class="linha-botoes"><button class="b" id="m-cancel">Cancelar</button></div>`, d => {
    $('#m-cancel').onclick = () => d.close();
    ligarBusca('#m-busca', '#m-res', f => { d.close(); pedirQtd(f, q => ok(f, q)); });
    $('#m-busca').focus();
  });
}
function editarAlimento(a) {
  const novo = !a;
  a = a || { id: uid(), nome: '', base: 'g', unidadeNome: '', fonte: 'rótulo' };
  const campo = k => `<label>${ROTULO[k]}<input type="number" step="any" data-k="${k}" value="${a[k] ?? ''}"></label>`;
  modal(`<h3 style="margin-top:0">${novo ? 'Novo alimento' : 'Editar alimento'}</h3>
    <label>Nome<input id="a-nome" value="${esc(a.nome)}"></label>
    <div class="grid3" style="margin-top:8px">
      <label>Valores por<select id="a-base"><option value="g">100 g</option><option value="ml">100 ml</option><option value="un">1 unidade</option></select></label>
      <label>Nome da unidade<input id="a-un" value="${esc(a.unidadeNome || '')}" placeholder="fatia, ovo…"></label>
      <label>Fonte<input id="a-fonte" value="${esc(a.fonte || '')}"></label>
    </div>
    <div class="grid3" style="margin-top:8px">${NUTRI.map(campo).join('')}</div>
    <div id="a-aw"></div>
    <div class="linha-botoes">${novo ? '' : '<button class="b perigo" id="a-del">Excluir</button>'}<button class="b" id="m-cancel">Cancelar</button><button class="b pri" id="a-ok">Salvar</button></div>`, d => {
    $('#a-base').value = a.base;
    const ler = () => {
      const o = { ...a, nome: $('#a-nome').value.trim(), base: $('#a-base').value, unidadeNome: $('#a-un').value.trim(), fonte: $('#a-fonte').value.trim() };
      d.querySelectorAll('[data-k]').forEach(i => o[i.dataset.k] = i.value === '' ? null : +i.value);
      return o;
    };
    const aw = () => { const c = checarAtwater(ler()); $('#a-aw').innerHTML = c ? `<div class="aviso alerta">As kcal não fecham com os macros: 4/4/9 dá ${r0(c.est)} kcal (${c.dif > 0 ? '+' : ''}${r0(c.dif * 100)}%). Confira o rótulo.</div>` : ''; };
    d.querySelectorAll('input').forEach(i => i.addEventListener('input', aw)); aw();
    $('#m-cancel').onclick = () => d.close();
    $('#a-ok').onclick = () => {
      const o = ler(); if (!o.nome) return toast('Dê um nome');
      const i = estado.alimentos.findIndex(x => x.id === o.id);
      if (i >= 0) estado.alimentos[i] = o; else estado.alimentos.push(o);
      salvarLocal(); d.close(); render(); toast('Alimento salvo');
    };
    if (!novo) $('#a-del').onclick = () => {
      const usado = estado.dieta.refeicoes.some(r => r.itens.some(it => it.ref === 'u:' + a.id));
      if (usado) return toast('Está na dieta atual — remova de lá antes');
      estado.alimentos = estado.alimentos.filter(x => x.id !== a.id); salvarLocal(); d.close(); render();
    };
  });
}

/* ---------- Ações ---------- */
document.addEventListener('click', e => {
  const tab = e.target.closest('.tabs button');
  if (tab) { abaAtual = tab.dataset.tab; render(); scrollTo(0, 0); return; }
  const b = e.target.closest('[data-acao]'); if (!b) return;
  const { acao, ri, ii, i, id } = b.dataset;
  const D = estado.dieta;
  switch (acao) {
    case 'rm-item': D.refeicoes[ri].itens.splice(ii, 1); salvarLocal(); render(); break;
    case 'add-item': escolherAlimento((f, qtd) => { D.refeicoes[ri].itens.push({ ref: f.ref, qtd }); salvarLocal(); render(); }); break;
    case 'add-ref': {
      const nome = prompt('Nome da refeição (ex.: Ceia)'); if (!nome) break;
      D.refeicoes.push({ nome, itens: [] }); salvarLocal(); render(); break;
    }
    case 'menu-ref': modal(`<h3 style="margin-top:0">${esc(D.refeicoes[ri].nome)}</h3>
      <div class="linha-botoes"><button class="b" id="r-ren">Renomear</button><button class="b" id="r-up">Mover para cima</button><button class="b perigo" id="r-del">Excluir refeição</button></div>`, d => {
        $('#r-ren').onclick = () => { const n = prompt('Novo nome', D.refeicoes[ri].nome); if (n) { D.refeicoes[ri].nome = n; salvarLocal(); } d.close(); render(); };
        $('#r-up').onclick = () => { if (ri > 0) { const [x] = D.refeicoes.splice(ri, 1); D.refeicoes.splice(ri - 1, 0, x); salvarLocal(); } d.close(); render(); };
        $('#r-del').onclick = () => { if (confirm('Excluir a refeição inteira?')) { D.refeicoes.splice(ri, 1); salvarLocal(); } d.close(); render(); };
      }); break;
    case 'renomear-dieta': { const n = prompt('Nome da dieta', D.nome); if (n) { D.nome = n; salvarLocal(); render(); } break; }
    case 'nova-dieta': modal(`<h3 style="margin-top:0">Nova dieta</h3>
      <div class="faixa">A dieta atual ("${esc(D.nome)}") vai para o histórico e continua acessível em Mais.</div>
      <label style="margin-top:8px">Nome da nova dieta<input id="n-nome" placeholder="ex.: Ganho de massa"></label>
      <label style="margin-top:8px">Começar<select id="n-modo"><option value="copia">copiando a atual (para ajustar)</option><option value="vazia">vazia (só as refeições)</option></select></label>
      <div class="linha-botoes"><button class="b" id="m-cancel">Cancelar</button><button class="b pri" id="n-ok">Criar</button></div>`, d => {
        $('#m-cancel').onclick = () => d.close();
        $('#n-ok').onclick = () => {
          const nome = $('#n-nome').value.trim(); if (!nome) return toast('Dê um nome');
          estado.historico.push({ id: uid(), data: new Date().toISOString(), dieta: JSON.parse(JSON.stringify(D)) });
          const nova = JSON.parse(JSON.stringify(D)); nova.nome = nome;
          if ($('#n-modo').value === 'vazia') nova.refeicoes.forEach(r => r.itens = []);
          estado.dieta = nova; salvarLocal(); d.close(); render(); toast(`"${D.nome}" foi para o histórico`);
        };
      }); break;
    case 'arquivar': {
      const nome = prompt('Salvar uma cópia da dieta atual no histórico (ela continua sendo a atual). Nome da cópia:', D.nome); if (nome == null) break;
      estado.historico.push({ id: uid(), data: new Date().toISOString(), dieta: JSON.parse(JSON.stringify({ ...D, nome: nome || D.nome })) });
      salvarLocal(); toast('Versão salva no histórico'); break;
    }
    case 'ver-hist': {
      const v = estado.historico.find(x => x.id === id);
      const { porRef, total } = totaisDieta(v.dieta);
      let t = `<h3 style="margin-top:0">${esc(v.dieta.nome)} <small>${new Date(v.data).toLocaleDateString('pt-BR')}</small></h3><table>`;
      v.dieta.refeicoes.forEach((r, k) => {
        t += `<tr><th>${esc(r.nome)}</th><th class="n">${r0(porRef[k].kcal)} kcal</th></tr>`;
        r.itens.forEach(it => { const { f, n } = nutriItem(it); t += `<tr><td>${esc(f?.nome)} — ${r1(it.qtd)} ${f ? esc(unidadeTxt(f)) : ''}</td><td class="n">${r0(n.kcal)}</td></tr>`; });
      });
      t += `<tr><th>Total</th><th class="n">${r0(total.kcal)} kcal · C ${r0(total.carb)} · P ${r0(total.prot)} · G ${r0(total.gord)}</th></tr></table>
        <div class="linha-botoes"><button class="b perigo" id="h-del">Excluir</button><button class="b" id="m-cancel">Fechar</button><button class="b pri" id="h-rest">Usar como dieta atual</button></div>`;
      modal(t, d => {
        $('#m-cancel').onclick = () => d.close();
        $('#h-del').onclick = () => { if (confirm('Excluir esta versão do histórico?')) { estado.historico = estado.historico.filter(x => x !== v); salvarLocal(); d.close(); render(); } };
        $('#h-rest').onclick = () => {
          if (!confirm('A dieta atual vai para o histórico e esta versão passa a ser a atual. Continuar?')) return;
          estado.historico.push({ id: uid(), data: new Date().toISOString(), dieta: JSON.parse(JSON.stringify(D)) });
          estado.dieta = JSON.parse(JSON.stringify(v.dieta)); salvarLocal(); d.close(); abaAtual = 'dieta'; render();
        };
      }); break;
    }
    case 'rm-calc': listaCalc.splice(i, 1); render(); break;
    case 'limpar-calc': listaCalc = []; render(); break;
    case 'registrar-extra': {
      const data = prompt('Data (AAAA-MM-DD)', hoje()); if (!data) break;
      listaCalc.forEach(it => {
        const { f, n } = nutriItem(it);
        estado.extras.push({ id: uid(), data, nome: f.nome, ref: it.ref, qtd: it.qtd, unidade: unidadeTxt(f), ...n });
      });
      listaCalc = []; salvarLocal(); render(); toast('Registrado'); break;
    }
    case 'rm-extra': estado.extras = estado.extras.filter(x => x.id !== id); salvarLocal(); render(); break;
    case 'novo-alim': editarAlimento(); break;
    case 'edit-alim': editarAlimento(estado.alimentos.find(x => x.id === id)); break;
    case 'salvar-cfg':
      config = { url: $('#cfg-url').value.trim(), token: $('#cfg-token').value.trim() };
      localStorage.setItem(LS_CONFIG, JSON.stringify(config));
      toast('Conectando…');
      baixar().then(async ok => {
        if (ok) { localStorage.setItem(LS_PENDENTE, '1'); await enviar(); } // redesenha as abas da planilha
        toast(ok ? 'Conectado à planilha' : 'Não consegui ler a planilha — confira URL e código'); render();
      });
      break;
    case 'sync-agora': baixar().then(() => { render(); toast('Sincronizado'); }); break;
    case 'exportar': {
      const blob = new Blob([JSON.stringify(estado, null, 1)], { type: 'application/json' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `dieta-backup-${hoje()}.json`; a.click();
      break;
    }
  }
});
document.addEventListener('change', e => {
  const el = e.target;
  if (el.dataset.acao === 'qtd') { estado.dieta.refeicoes[el.dataset.ri].itens[el.dataset.ii].qtd = +el.value || 0; salvarLocal(); render(); }
  if (el.dataset.acao === 'qtd-calc') { listaCalc[el.dataset.i].qtd = +el.value || 0; render(); }
  if (el.dataset.ref) {
    const k = el.dataset.ref, R = estado.referencias;
    if (k === 'peso') estado.perfil.peso = +el.value || 0;
    else if (k === 'gordPct') { const [a, b] = el.value.split('-').map(Number); R.gordPctMin = a || 0; R.gordPctMax = b || a || 0; }
    else if (['kcalRef', 'superavit', 'ganho', 'obs'].includes(k)) R[k] = el.value;
    else R[k] = +el.value || 0;
    salvarLocal(); render();
  }
  if (el.id === 'importar' && el.files[0]) {
    el.files[0].text().then(t => {
      const s = JSON.parse(t);
      if (!s.dieta || !s.alimentos) return toast('Arquivo inválido');
      if (!confirm('Substituir todos os dados pelo backup?')) return;
      estado = Object.assign(estadoVazio(), s); salvarLocal(); render(); toast('Backup restaurado');
    }).catch(() => toast('Arquivo inválido'));
  }
});

/* ---------- Início ---------- */
async function iniciar() {
  estado = Object.assign(estadoVazio(), JSON.parse(localStorage.getItem(LS_ESTADO) || 'null') || {});
  const t = await fetch('data/taco.json').then(r => r.json());
  taco = t.alimentos.map(([id, nome, cat, kcal, carb, prot, gord, fibra, sodio]) => ({ id, nome, cat, kcal, carb, prot, gord, fibra, sodio }));
  pintarSync(); render();
  if (config.url) { await baixar(); render(); }
  else if (!estado.dieta.refeicoes.length) { abaAtual = 'mais'; render(); toast('Conecte sua planilha para carregar a dieta'); }
}
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
iniciar();
