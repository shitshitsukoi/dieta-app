/**
 * Backend do app de dieta: guarda os dados nesta planilha e faz backup no Drive.
 *
 * Instalação (uma vez):
 *  1. Na planilha: Extensões > Apps Script. Apague o conteúdo e cole este arquivo. Salve.
 *  2. Selecione a função "configurar" e clique em Executar. Autorize o acesso.
 *     O código de acesso aparece no "Registro de execução" e na aba "Config".
 *  3. Implantar > Nova implantação > tipo "App da Web".
 *     Executar como: Eu. Quem pode acessar: Qualquer pessoa. Implantar.
 *  4. Copie a URL (termina em /exec) e cole no app, em Mais > Planilha Google, junto com o código.
 */

const ABA_DADOS = '_app';
const ABA_VERSOES = '_versoes';
const PASTA_BACKUP = 'Dieta App - Backups';
const MAX_VERSOES = 30;
const MAX_BACKUPS = 12;
const PEDACO = 45000; // limite seguro de caracteres por célula

function doGet() {
  return ContentService.createTextOutput('App de dieta: backend ativo.');
}

function doPost(e) {
  try {
    const req = JSON.parse(e.postData.contents);
    const token = PropertiesService.getScriptProperties().getProperty('APP_TOKEN');
    if (!token || req.token !== token) return resposta({ ok: false, erro: 'Código de acesso inválido' });
    if (req.acao === 'ler') return resposta({ ok: true, estado: lerEstado() });
    if (req.acao === 'salvar') {
      const lock = LockService.getScriptLock(); lock.waitLock(20000);
      try {
        guardarVersaoAnterior();
        gravarEstado(req.estado);
        if (req.visao) desenharVisao(req.visao);
      } finally { lock.releaseLock(); }
      return resposta({ ok: true });
    }
    return resposta({ ok: false, erro: 'Ação desconhecida' });
  } catch (err) {
    return resposta({ ok: false, erro: String(err) });
  }
}

function resposta(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

/* ---------- Estado em JSON ---------- */
function aba(nome, oculta) {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(nome);
  if (!sh) { sh = ss.insertSheet(nome); if (oculta) sh.hideSheet(); }
  return sh;
}
function lerEstado() {
  const sh = aba(ABA_DADOS, true);
  const n = sh.getLastRow();
  if (!n) return null;
  const txt = sh.getRange(1, 1, n, 1).getValues().map(r => r[0]).join('');
  return txt ? JSON.parse(txt) : null;
}
function gravarEstado(estado) {
  const sh = aba(ABA_DADOS, true);
  const txt = JSON.stringify(estado);
  const partes = [];
  for (let i = 0; i < txt.length; i += PEDACO) partes.push([txt.slice(i, i + PEDACO)]);
  sh.clearContents();
  sh.getRange(1, 1, partes.length, 1).setNumberFormat('@').setValues(partes);
}
function guardarVersaoAnterior() {
  const atual = lerEstado(); if (!atual) return;
  const sh = aba(ABA_VERSOES, true);
  const txt = JSON.stringify(atual);
  if (txt.length > 49000) return; // grande demais para uma célula; o backup semanal cobre
  sh.appendRow([new Date(), txt]);
  const excesso = sh.getLastRow() - MAX_VERSOES;
  if (excesso > 0) sh.deleteRows(1, excesso);
}

/* ---------- Abas legíveis (montadas pelo app) ---------- */
// visao = { abas: [{ nome, linhas: [[...]], tipos: ['cab'|'ref'|'item'|'total'|'param'|''], larguras: [..] }] }
function desenharVisao(visao) {
  const ss = SpreadsheetApp.getActive();
  visao.abas.forEach((v, idx) => {
    const sh = aba(v.nome);
    sh.clear();
    if (!v.linhas.length) return;
    const cols = Math.max.apply(null, v.linhas.map(l => l.length));
    const linhas = v.linhas.map(l => l.concat(Array(cols - l.length).fill('')));
    sh.getRange(1, 1, linhas.length, cols).setValues(linhas);
    (v.tipos || []).forEach((t, i) => {
      const r = sh.getRange(i + 1, 1, 1, cols);
      if (t === 'cab') r.setFontWeight('bold').setBackground('#e5e7eb');
      if (t === 'ref') r.setFontWeight('bold').setBackground('#dcfce7');
      if (t === 'total') r.setFontWeight('bold').setBackground('#fde68a');
      if (t === 'param') r.setFontStyle('italic');
    });
    if (v.numeros) sh.getRange(1, v.numeros[0], linhas.length, v.numeros[1]).setNumberFormat('0.0');
    (v.larguras || []).forEach((w, i) => w && sh.setColumnWidth(i + 1, w));
    sh.setFrozenRows(v.congelar || 0);
    ss.setActiveSheet(sh); ss.moveActiveSheet(idx + 1);
  });
}

/* ---------- Instalação e backup ---------- */
function configurar() {
  const props = PropertiesService.getScriptProperties();
  let token = props.getProperty('APP_TOKEN');
  if (!token) { token = Utilities.getUuid().replace(/-/g, '').slice(0, 16); props.setProperty('APP_TOKEN', token); }
  aba(ABA_DADOS, true); aba(ABA_VERSOES, true);
  const cfg = aba('Config');
  cfg.clear();
  cfg.getRange(1, 1, 3, 2).setValues([
    ['Código de acesso do app', token],
    ['Backup semanal', 'Pasta "' + PASTA_BACKUP + '" no seu Google Drive (domingo, ~3h)'],
    ['Aviso', 'Não compartilhe esta planilha com quem não deve acessar sua dieta.']
  ]);
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'backupSemanal').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('backupSemanal').timeBased().onWeekDay(ScriptApp.WeekDay.SUNDAY).atHour(3).create();
  backupSemanal();
  Logger.log('Código de acesso: ' + token);
}

function backupSemanal() {
  const ss = SpreadsheetApp.getActive();
  const it = DriveApp.getFoldersByName(PASTA_BACKUP);
  const pasta = it.hasNext() ? it.next() : DriveApp.createFolder(PASTA_BACKUP);
  const nome = ss.getName() + ' - backup ' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  DriveApp.getFileById(ss.getId()).makeCopy(nome, pasta);
  const arquivos = [];
  const fs = pasta.getFiles();
  while (fs.hasNext()) arquivos.push(fs.next());
  arquivos.sort((a, b) => b.getDateCreated() - a.getDateCreated());
  arquivos.slice(MAX_BACKUPS).forEach(f => f.setTrashed(true));
}
