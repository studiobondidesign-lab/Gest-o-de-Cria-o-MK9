// MK9 360, fase 3: ligação com o Google Drive e com as planilhas que a equipe já usa.
// Mão única: o sistema é a fonte. A conta Google da empresa é conectada uma vez por um administrador.
// - Cada demanda ganha a pasta Ano > Mês do pedido > Cliente > UF > "NN - Título (código)" com as subpastas padrão,
//   e todo arquivo anexado na ficha sobe para a subpasta do tipo dele.
// - O aceite do cliente vira um PDF guardado na pasta de orçamento da demanda.
// - As planilhas existentes recebem as linhas automaticamente (CONTROLE 360°: Cronograma; PRODUÇÃO 360º: demandas em
//   andamento, orçamentos e a aba de faturamento). As colunas são achadas pelo nome do cabeçalho, nunca pela posição,
//   e nenhuma célula com fórmula é sobrescrita.
// - Tudo passa por uma fila guardada no banco: se o Google falhar, tenta de novo com espera crescente, e o que ficou
//   pendente aparece para o administrador.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || '';
const AUTH_URL = process.env.GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const REVOKE_URL = process.env.GOOGLE_REVOKE_URL || 'https://oauth2.googleapis.com/revoke';
const DRIVE = process.env.GDRIVE_API_URL || 'https://www.googleapis.com/drive/v3';
const UPLOAD = process.env.GDRIVE_UPLOAD_URL || 'https://www.googleapis.com/upload/drive/v3';
const SHEETS = process.env.GSHEETS_API_URL || 'https://sheets.googleapis.com/v4';
const SCOPES = ['openid', 'email', 'https://www.googleapis.com/auth/drive', 'https://www.googleapis.com/auth/spreadsheets'].join(' ');
const TICK = Number(process.env.GSYNC_TICK_MS || 20_000);
const FOLDER = 'application/vnd.google-apps.folder';
const MONTHS = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
export const DEFAULT_SUBFOLDERS = ['01 Orçamento', '02 Material de produção', '03 Mobiliário', '04 Pagamentos', '05 Evidências'];
// Tipo do arquivo na ficha -> posição da subpasta (null = raiz da pasta da demanda)
const KIND_SUB = { mockup: 0, briefing: 0, visita: 0, cotacao: 0, arte: 1, pagamento: 3, comprovante: 3, evidencia: 4, logistica: null, outro: null };

const SCHEMA = `
CREATE TABLE IF NOT EXISTS gsync_account (
  id INTEGER PRIMARY KEY CHECK (id = 1), email TEXT, refresh_token TEXT NOT NULL, access_token TEXT, expires_at INTEGER,
  connected_by TEXT, connected_at TEXT NOT NULL, last_error TEXT
);
CREATE TABLE IF NOT EXISTS gsync_folders (path TEXT PRIMARY KEY, folder_id TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS gsync_demand (demand_id TEXT PRIMARY KEY, root TEXT NOT NULL, folder_id TEXT NOT NULL, subs TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS gsync_files (ref TEXT PRIMARY KEY, demand_id TEXT NOT NULL, drive_id TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS gsync_rows (
  demand_id TEXT NOT NULL, target TEXT NOT NULL, sheet TEXT NOT NULL, tab TEXT NOT NULL, row INTEGER NOT NULL, PRIMARY KEY (demand_id, target)
);
CREATE TABLE IF NOT EXISTS gsync_jobs (
  id TEXT PRIMARY KEY, demand_id TEXT NOT NULL, kind TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL,
  last_error TEXT, created_at TEXT NOT NULL, gen INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_gsync_jobs ON gsync_jobs(demand_id, kind);
`;

// Evento da esteira -> o que precisa ser refeito no Google
const EVENT_JOBS = {
  created: ['folder', 'controle', 'andamento'],
  fields: ['controle', 'andamento', 'producao'], deadline: ['controle'], moved: ['controle', 'andamento'],
  rejected: ['controle', 'andamento', 'orcamento'], reopened: ['controle', 'andamento', 'orcamento'], done: ['controle', 'andamento'],
  quote_sent: ['orcamento', 'controle', 'andamento'], quote_unsent: ['orcamento'], quote_returned: ['orcamento'],
  quote_accepted: ['orcamento', 'producao', 'proof', 'files', 'controle', 'andamento'],
  file: ['files'], evidence: ['files'], payment_requested: ['files'], payment_paid: ['files'],
};
const ORDER = ['folder', 'files', 'proof', 'controle', 'andamento', 'orcamento', 'producao'];

const norm = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w%]+/g, ' ').trim().toUpperCase();
const colLetter = (i) => { let s = ''; for (i += 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
const q1 = (tab) => `'${String(tab).replace(/'/g, "''")}'`;
const br = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const brl = (n) => 'R$ ' + Number(n || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qty = (n) => Number(n || 0).toLocaleString('pt-BR', { maximumFractionDigits: 3 });
const safeName = (s) => String(s || '').replace(/[\\/]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Sem nome';
// Aceita link ou id puro de pasta, planilha ou arquivo do Google
export const googleId = (v) => {
  const s = String(v || '').trim();
  const m = s.match(/\/(?:folders|d)\/([-\w]{15,})/) || s.match(/[?&]id=([-\w]{15,})/) || s.match(/^([-\w]{15,})$/);
  return m ? m[1] : '';
};

class Gone extends Error {}
class GErr extends Error { constructor(status, msg) { super(msg); this.status = status; } }

export function setupGsync({ db, route, core, now, uid, HttpError, readJson, publicUrl, uploadDir }) {
  db.exec(SCHEMA);
  const { setting, setSetting, getDemand, stageName, isAdmin, str } = core;
  const configured = !!(CLIENT_ID && CLIENT_SECRET);
  let base = (process.env.PUBLIC_URL || '').replace(/\/$/, '');
  const states = new Map();
  const bad = (m) => { throw new HttpError(400, m); };
  const adminOnly = (u) => { if (!isAdmin(u)) throw new HttpError(403, 'Só administradores mexem na ligação com o Google'); };
  const account = () => db.prepare('SELECT * FROM gsync_account WHERE id = 1').get();
  const cfg = () => ({
    on: setting('gsync_on', '0') === '1',
    root: setting('gsync_root', ''), controle: setting('gsync_controle', ''), producao: setting('gsync_producao', ''),
    tab_cronograma: setting('gsync_tab_cronograma', 'Cronograma'),
    tab_andamento: setting('gsync_tab_andamento', 'DEMANDAS EM ANDAMENTO {ano}'),
    tab_orcamentos: setting('gsync_tab_orcamentos', 'ORÇAMENTOS '),
    tab_producao: setting('gsync_tab_producao', '💰PRODUÇÃO💰'),
    tab_acoes_ambev: setting('gsync_tab_acoes_ambev', '💰AÇÕES AMBEV💰'),
    tab_acoes: setting('gsync_tab_acoes', '💰AÇÕES DIVERSAS💰'),
    subfolders: (() => { try { const v = JSON.parse(setting('gsync_subfolders', '')); return Array.isArray(v) && v.length ? v : DEFAULT_SUBFOLDERS; } catch { return DEFAULT_SUBFOLDERS; } })(),
  });

  // ---------- chamadas ao Google ----------
  async function form(url, params) {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) });
    let data = {}; try { data = await r.json(); } catch {}
    return { ok: r.ok, status: r.status, data };
  }
  async function token(force = false) {
    const acc = account();
    if (!acc) throw new Gone('Conta Google da empresa não conectada');
    if (!force && acc.access_token && acc.expires_at > Date.now() + 60_000) return acc.access_token;
    const r = await form(TOKEN_URL, { client_id: CLIENT_ID, client_secret: CLIENT_SECRET, refresh_token: acc.refresh_token, grant_type: 'refresh_token' });
    if (!r.ok) {
      if (r.data?.error === 'invalid_grant') {
        db.prepare('UPDATE gsync_account SET last_error = ?, access_token = NULL WHERE id = 1').run('O Google recusou o acesso (senha trocada ou acesso removido). Conecte a conta de novo.');
        throw new Gone('acesso revogado');
      }
      throw new Error(`token ${r.status} ${r.data?.error || ''}`);
    }
    db.prepare('UPDATE gsync_account SET access_token = ?, expires_at = ?, last_error = NULL WHERE id = 1').run(r.data.access_token, Date.now() + (r.data.expires_in || 3600) * 1000);
    return r.data.access_token;
  }
  // Uma chamada autenticada. raw=true devolve a resposta sem ler o corpo.
  async function g(method, url, { query, body, headers, raw } = {}) {
    const u = new URL(url);
    for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null) u.searchParams.set(k, v);
    for (let attempt = 0; ; attempt++) {
      const t = await token(attempt > 0);
      const isJson = body !== undefined && !(body instanceof Buffer) && typeof body !== 'string';
      const r = await fetch(u, { method, headers: { Authorization: `Bearer ${t}`, ...(isJson ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: isJson ? JSON.stringify(body) : body });
      if (r.status === 401 && attempt === 0) continue;
      if (raw) { if (!r.ok) throw new GErr(r.status, `${method} ${u.pathname} ${r.status} ${(await r.text()).slice(0, 200)}`); return r; }
      let data = null; if (r.status !== 204) { const txt = await r.text(); try { data = txt ? JSON.parse(txt) : null; } catch { data = txt; } }
      if (!r.ok) throw new GErr(r.status, `${method} ${u.pathname} ${r.status} ${data?.error?.message || (typeof data === 'string' ? data.slice(0, 200) : '')}`);
      return data;
    }
  }
  const driveQ = (s) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const ALL = { supportsAllDrives: 'true' };

  // ---------- Drive ----------
  async function folderIn(parent, name) {
    name = safeName(name);
    const key = parent + '/' + name;
    const hit = db.prepare('SELECT folder_id FROM gsync_folders WHERE path = ?').get(key);
    if (hit) return hit.folder_id;
    const found = await g('GET', `${DRIVE}/files`, { query: { ...ALL, includeItemsFromAllDrives: 'true', pageSize: '5', fields: 'files(id,name)',
      q: `name = '${driveQ(name)}' and '${driveQ(parent)}' in parents and mimeType = '${FOLDER}' and trashed = false` } });
    const id = found?.files?.[0]?.id || (await g('POST', `${DRIVE}/files`, { query: { ...ALL, fields: 'id' }, body: { name, mimeType: FOLDER, parents: [parent] } })).id;
    db.prepare('INSERT OR REPLACE INTO gsync_folders (path, folder_id) VALUES (?, ?)').run(key, id);
    return id;
  }
  const folderUrl = (id) => `https://drive.google.com/drive/folders/${id}`;
  const fileUrl = (id) => `https://drive.google.com/file/d/${id}/view`;
  const demandFolder = (id) => db.prepare('SELECT * FROM gsync_demand WHERE demand_id = ?').get(id);

  async function ensureFolder(d) {
    const c = cfg();
    if (!c.root) throw new Error('Escolha a pasta raiz do Drive na ligação com o Google');
    const have = demandFolder(d.id);
    if (have && have.root === c.root) return { ...have, subs: JSON.parse(have.subs) };
    try { return await createFolders(d, c); }
    catch (e) { if (e.status === 404) { db.exec('DELETE FROM gsync_folders'); db.prepare('DELETE FROM gsync_demand WHERE demand_id = ?').run(d.id); } throw e; }
  }
  async function createFolders(d, c) {
    const [y, m] = d.requested_at.slice(0, 7).split('-');
    let parent = c.root;
    for (const part of [y, `${m} - ${MONTHS[Number(m) - 1]}`, d.client_name || 'Sem cliente', d.uf || 'Sem UF']) parent = await folderIn(parent, part);
    // Numeração por chegada dentro do mês, cliente e UF (como a equipe faz hoje)
    const nn = db.prepare("SELECT COUNT(*) n FROM demands WHERE client_id = ? AND uf = ? AND substr(requested_at, 1, 7) = ? AND (created_at < ? OR (created_at = ? AND code <= ?))")
      .get(d.client_id, d.uf, d.requested_at.slice(0, 7), d.created_at, d.created_at, d.code).n;
    const folderId = await folderIn(parent, `${String(nn).padStart(2, '0')} - ${safeName(d.title).slice(0, 80)} (${d.code})`);
    const subs = [];
    for (const name of c.subfolders) subs.push(await folderIn(folderId, name));
    db.prepare('INSERT OR REPLACE INTO gsync_demand (demand_id, root, folder_id, subs, created_at) VALUES (?, ?, ?, ?, ?)').run(d.id, c.root, folderId, JSON.stringify(subs), now());
    enqueue(d.id, ['controle', 'producao']); // o link da pasta vai para as planilhas
    return { demand_id: d.id, root: c.root, folder_id: folderId, subs };
  }
  // Pasta apagada no Drive: esquece o cache para recriar na próxima tentativa
  function forgetFolders(d) {
    const f = demandFolder(d.id);
    db.prepare('DELETE FROM gsync_demand WHERE demand_id = ?').run(d.id);
    if (f) db.exec('DELETE FROM gsync_folders');
  }

  async function upload(parent, name, mime, buf, convertTo) {
    const meta = { name, parents: [parent], ...(convertTo ? { mimeType: convertTo } : {}) };
    const init = await g('POST', `${UPLOAD}/files`, { query: { ...ALL, uploadType: 'resumable', fields: 'id' }, body: meta, raw: true,
      headers: { 'X-Upload-Content-Type': mime, 'X-Upload-Content-Length': String(buf.length) } });
    const loc = init.headers.get('location');
    if (!loc) throw new Error('O Google não devolveu o endereço de envio');
    const r = await fetch(loc, { method: 'PUT', headers: { 'Content-Type': mime, 'Content-Length': String(buf.length) }, body: buf });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new GErr(r.status, `upload ${r.status} ${data?.error?.message || ''}`);
    return data.id;
  }

  async function syncFiles(d) {
    const f = await ensureFolder(d);
    const files = db.prepare('SELECT * FROM demand_files WHERE demand_id = ? AND id NOT IN (SELECT substr(ref, 6) FROM gsync_files WHERE ref LIKE ?) ORDER BY created_at').all(d.id, 'file:%');
    for (const file of files) {
      const p = path.join(uploadDir, 'd_' + file.id);
      if (!fs.existsSync(p)) continue;
      const sub = KIND_SUB[file.kind];
      const parent = sub === null || sub === undefined ? f.folder_id : (f.subs[sub] || f.folder_id);
      let id;
      try { id = await upload(parent, file.filename, file.mime || 'application/octet-stream', fs.readFileSync(p)); }
      catch (e) { if (e.status === 404) forgetFolders(d); throw e; }
      db.prepare('INSERT OR REPLACE INTO gsync_files (ref, demand_id, drive_id, created_at) VALUES (?, ?, ?, ?)').run('file:' + file.id, d.id, id, now());
    }
  }

  // ---------- comprovante do aceite (PDF) ----------
  function proofHtml(q) {
    const s = JSON.parse(q.snapshot).client, a = JSON.parse(q.acceptance);
    const hashOk = crypto.createHash('sha256').update(JSON.stringify(s)).digest('hex') === q.hash;
    const row = (l) => `<tr><td>${esc(l.description || l.label)}</td><td style="text-align:right">${l.quantity !== undefined ? qty(l.quantity) : ''}</td><td style="text-align:right">${l.unit_price !== undefined ? brl(l.unit_price) : ''}</td><td style="text-align:right">${brl(l.total)}</td></tr>`;
    return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Aceite ${esc(s.code)} v${q.version}</title></head>
<body style="font-family:Arial,sans-serif;font-size:11pt;color:#111">
<p style="color:#066caa;font-weight:bold;font-size:14pt;margin:0">MK9 Trade</p>
<h1 style="font-size:18pt;margin:4pt 0">Comprovante de aceite de orçamento</h1>
<p style="color:#555">Orçamento ${esc(s.code)}, versão ${q.version} · ${esc(s.client)}</p>
<h2 style="font-size:13pt">${esc(s.title)}</h2><p style="color:#555">${[s.place, s.city, s.uf].filter(Boolean).map(esc).join(' · ')}</p>
<table style="width:100%;border-collapse:collapse" border="1" cellpadding="5"><tr><th>Item</th><th>Qtd</th><th>Unitário</th><th>Total</th></tr>
${(s.lines || []).map(row).join('')}${(s.extras || []).map((e) => row({ description: `${e.label}${e.description ? ' · ' + e.description : ''}`, total: e.total })).join('')}
<tr><td><b>Total</b></td><td></td><td></td><td style="text-align:right"><b>${brl(s.total)}</b></td></tr></table>
${s.scope ? `<h2 style="font-size:13pt">Escopo</h2><p>${esc(s.scope).replace(/\n/g, '<br>')}</p>` : ''}
<h2 style="font-size:13pt">Aceite</h2>
<p><b>${esc(a.name)}</b>, ${esc(a.role)}<br>${esc(a.email)} (${a.email_verified ? 'e-mail confirmado por código' : 'e-mail informado, sem confirmação por código'})</p>
<p>Data e hora: ${esc(new Date(a.at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'long', timeStyle: 'long' }))}<br>Endereço de rede: ${esc(a.ip || '')}<br><span style="color:#555;font-size:9pt">${esc(a.user_agent || '')}</span></p>
<p>Impressão digital (SHA-256) do conteúdo aceito:<br><span style="font-family:'Courier New',monospace;font-size:9pt">${esc(q.hash)}</span><br>
${hashOk ? 'Conferida: o orçamento guardado no sistema é idêntico ao que foi aceito.' : 'ATENÇÃO: o conteúdo guardado não confere com a impressão digital.'}</p>
<p style="color:#555;font-size:9pt">Gerado automaticamente pelo sistema MK9 360 em ${esc(new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }))}.</p>
</body></html>`;
  }
  async function syncProof(d) {
    const quotes = db.prepare("SELECT * FROM quotes WHERE demand_id = ? AND status = 'accepted' ORDER BY version").all(d.id);
    if (!quotes.length) return;
    const f = await ensureFolder(d);
    for (const q of quotes) {
      const ref = 'proof:' + q.id;
      if (db.prepare('SELECT 1 FROM gsync_files WHERE ref = ?').get(ref)) continue;
      const parent = f.subs[0] || f.folder_id;
      const s = JSON.parse(q.snapshot).client;
      const name = `Aceite ${s.code || d.code} v${q.version}`;
      // O Google converte o HTML em documento, exporta em PDF e o documento temporário é apagado
      let tmp;
      try { tmp = await upload(parent, name + ' (temporário)', 'text/html', Buffer.from(proofHtml(q)), 'application/vnd.google-apps.document'); }
      catch (e) { if (e.status === 404) forgetFolders(d); throw e; }
      try {
        const pdf = Buffer.from(await (await g('GET', `${DRIVE}/files/${tmp}/export`, { query: { mimeType: 'application/pdf' }, raw: true })).arrayBuffer());
        const id = await upload(parent, name + '.pdf', 'application/pdf', pdf);
        db.prepare('INSERT OR REPLACE INTO gsync_files (ref, demand_id, drive_id, created_at) VALUES (?, ?, ?, ?)').run(ref, d.id, id, now());
      } finally {
        await g('DELETE', `${DRIVE}/files/${tmp}`, { query: ALL }).catch(() => {});
      }
    }
  }
  const proofUrl = (d) => {
    const r = db.prepare("SELECT f.drive_id FROM gsync_files f JOIN quotes q ON f.ref = 'proof:' || q.id WHERE q.demand_id = ? ORDER BY q.version DESC LIMIT 1").get(d.id);
    return r ? fileUrl(r.drive_id) : '';
  };

  // ---------- planilhas ----------
  const metaCache = new Map(); // sheet -> { at, tabs: Map(title -> {gid, rows, cols}) }
  const headCache = new Map(); // sheet|tab -> { at, heads: Map(norm -> col), raw: [] }
  const valCache = new Map(); // sheet|tab|col -> { at, list|null }
  const fresh = (x, ms) => x && Date.now() - x.at < ms;
  async function tabsOf(sheet, force = false) {
    let m = metaCache.get(sheet);
    if (force || !fresh(m, 10 * 60_000)) {
      const r = await g('GET', `${SHEETS}/spreadsheets/${sheet}`, { query: { fields: 'properties.title,sheets.properties(sheetId,title,gridProperties)' } });
      m = { at: Date.now(), title: r.properties?.title, tabs: new Map((r.sheets || []).map((s) => [s.properties.title, { gid: s.properties.sheetId, rows: s.properties.gridProperties?.rowCount || 1000, cols: s.properties.gridProperties?.columnCount || 26 }])) };
      metaCache.set(sheet, m);
    }
    return m;
  }
  async function tabInfo(sheet, tab) {
    let t = (await tabsOf(sheet)).tabs.get(tab);
    if (!t) t = (await tabsOf(sheet, true)).tabs.get(tab);
    if (!t) {
      // Aceita diferença de espaços e acentos no nome da aba
      const want = norm(tab);
      for (const [title, info] of (await tabsOf(sheet)).tabs) if (norm(title) === want) return { title, ...info };
      throw new Error(`A aba "${tab}" não existe na planilha`);
    }
    return { title: tab, ...t };
  }
  async function headers(sheet, tab, row = 1) {
    const k = `${sheet}|${tab}`;
    let h = headCache.get(k);
    if (!fresh(h, 10 * 60_000)) {
      const r = await g('GET', `${SHEETS}/spreadsheets/${sheet}/values/${encodeURIComponent(`${q1(tab)}!${row}:${row}`)}`);
      const raw = r.values?.[0] || [];
      const heads = new Map();
      raw.forEach((v, i) => { const n = norm(v); if (n && !heads.has(n)) heads.set(n, i); });
      h = { at: Date.now(), heads, raw };
      headCache.set(k, h);
    }
    return h;
  }
  const findCol = (h, names) => { for (const n of [].concat(names)) { const i = h.heads.get(norm(n)); if (i !== undefined) return i; } return undefined; };
  // Lista da validação (menu suspenso) da coluna, se houver
  async function allowedList(sheet, tab, col, row) {
    const k = `${sheet}|${tab}|${col}`;
    let v = valCache.get(k);
    if (!fresh(v, 30 * 60_000)) {
      const r = await g('GET', `${SHEETS}/spreadsheets/${sheet}`, { query: { ranges: `${q1(tab)}!${colLetter(col)}${row}`, includeGridData: 'true', fields: 'sheets.data.rowData.values.dataValidation' } });
      const cond = r.sheets?.[0]?.data?.[0]?.rowData?.[0]?.values?.[0]?.dataValidation?.condition;
      let list = null;
      if (cond?.type === 'ONE_OF_LIST') list = (cond.values || []).map((x) => x.userEnteredValue);
      else if (cond?.type === 'ONE_OF_RANGE' && cond.values?.[0]?.userEnteredValue) {
        const ref = cond.values[0].userEnteredValue.replace(/^=/, '');
        try { list = ((await g('GET', `${SHEETS}/spreadsheets/${sheet}/values/${encodeURIComponent(ref)}`)).values || []).flat().filter(Boolean); } catch { list = null; }
      }
      v = { at: Date.now(), list };
      valCache.set(k, v);
    }
    return v.list;
  }
  async function readRow(sheet, tab, row, lastCol) {
    const r = await g('GET', `${SHEETS}/spreadsheets/${sheet}/values/${encodeURIComponent(`${q1(tab)}!A${row}:${colLetter(lastCol)}${row}`)}`, { query: { valueRenderOption: 'FORMULA' } });
    return r.values?.[0] || [];
  }
  async function columnValues(sheet, tab, col, from) {
    const r = await g('GET', `${SHEETS}/spreadsheets/${sheet}/values/${encodeURIComponent(`${q1(tab)}!${colLetter(col)}${from}:${colLetter(col)}`)}`);
    return (r.values || []).map((x) => (x?.[0] ?? ''));
  }

  // Grava (ou atualiza) a linha da demanda numa aba. spec.values devolve { cabeçalho: valor | [candidatos] }.
  async function upsertRow(d, target, spec) {
    const info = await tabInfo(spec.sheet, spec.tab);
    const tab = info.title;
    const h = await headers(spec.sheet, tab);
    if (!h.heads.size) throw new Error(`A aba "${tab}" está sem cabeçalho na linha 1`);
    const keyCol = findCol(h, spec.key.header);
    if (keyCol === undefined) throw new Error(`A aba "${tab}" não tem a coluna ${[].concat(spec.key.header)[0]}`);
    const lastCol = Math.max(...h.heads.values());
    const saved = db.prepare('SELECT * FROM gsync_rows WHERE demand_id = ? AND target = ?').get(d.id, target);
    let row = null, create = false;
    if (saved && saved.sheet === spec.sheet && saved.tab === tab) {
      const cur = await readRow(spec.sheet, tab, saved.row, lastCol);
      if (spec.key.test(String(cur[keyCol] ?? ''))) row = saved.row;
    }
    if (!row) {
      const col = await columnValues(spec.sheet, tab, keyCol, 2);
      const i = col.findIndex((v) => spec.key.test(String(v)));
      if (i >= 0) row = i + 2;
    }
    if (!row && spec.updateOnly) return;
    if (!row) {
      create = true;
      // Próxima linha vazia depois da última preenchida (pela coluna-chave e pela coluna de cliente)
      const anchors = [keyCol, findCol(h, ['CLIENTE'])].filter((x) => x !== undefined);
      let last = 1;
      for (const c of anchors) { const vals = await columnValues(spec.sheet, tab, c, 2); for (let i = vals.length - 1; i >= 0; i--) if (String(vals[i]).trim()) { last = Math.max(last, i + 2); break; } }
      row = last + 1;
      if (row > info.rows) {
        await g('POST', `${SHEETS}/spreadsheets/${spec.sheet}:batchUpdate`, { body: { requests: [{ appendDimension: { sheetId: info.gid, dimension: 'ROWS', length: 50 } }] } });
        info.rows += 50; metaCache.delete(spec.sheet);
      }
      // Linha nova sem fórmulas e formato: copia da linha de cima (fórmulas só onde a de cima tem fórmula)
      if (row > 2) {
        const above = await readRow(spec.sheet, tab, row - 1, lastCol);
        const here = await readRow(spec.sheet, tab, row, lastCol);
        const range = (c0, c1, r) => ({ sheetId: info.gid, startRowIndex: r - 1, endRowIndex: r, startColumnIndex: c0, endColumnIndex: c1 });
        const reqs = [];
        if (!here.some((v) => String(v).startsWith('='))) {
          reqs.push({ copyPaste: { source: range(0, lastCol + 1, row - 1), destination: range(0, lastCol + 1, row), pasteType: 'PASTE_FORMAT' } });
          above.forEach((v, c) => { if (String(v).startsWith('=')) reqs.push({ copyPaste: { source: range(c, c + 1, row - 1), destination: range(c, c + 1, row), pasteType: 'PASTE_NORMAL' } }); });
        }
        if (reqs.length) await g('POST', `${SHEETS}/spreadsheets/${spec.sheet}:batchUpdate`, { body: { requests: reqs } });
      }
    }
    const cur = await readRow(spec.sheet, tab, row, lastCol);
    const values = await spec.values({ row, create, cur, h });
    const data = [];
    for (const [head, val] of Object.entries(values)) {
      if (val === undefined || val === null) continue;
      const col = findCol(h, head.split('|'));
      if (col === undefined) continue;
      if (!create && spec.createOnly?.includes(head)) continue;
      if (String(cur[col] ?? '').startsWith('=')) continue; // nunca sobrescreve fórmula
      let v = val;
      if (Array.isArray(val)) {
        const list = await allowedList(spec.sheet, tab, col, row);
        if (list) { const hit = val.map((x) => list.find((o) => norm(o) === norm(x))).find(Boolean); if (hit === undefined) continue; v = hit; } else v = val[0];
      }
      if (!create && String(cur[col] ?? '') === String(v)) continue;
      data.push({ range: `${q1(tab)}!${colLetter(col)}${row}`, values: [[v]] });
    }
    if (data.length) await g('POST', `${SHEETS}/spreadsheets/${spec.sheet}/values:batchUpdate`, { body: { valueInputOption: 'USER_ENTERED', data } });
    db.prepare('INSERT OR REPLACE INTO gsync_rows (demand_id, target, sheet, tab, row) VALUES (?, ?, ?, ?, ?)').run(d.id, target, spec.sheet, tab, row);
    return { row, create };
  }

  // ---------- o que vai em cada planilha ----------
  const ownerName = (d) => (d.owner_id ? db.prepare('SELECT name FROM users WHERE id = ?').get(d.owner_id)?.name || '' : '');
  const quotesOf = (d) => db.prepare('SELECT * FROM quotes WHERE demand_id = ? ORDER BY version DESC').all(d.id);
  const situation = (d) => {
    const qs = quotesOf(d);
    if (d.status === 'rejected') return 'rejected';
    if (d.status === 'done') return 'done';
    if (qs.some((q) => q.status === 'accepted')) return 'accepted';
    if (qs.some((q) => q.status === 'sent')) return 'sent';
    return 'pre';
  };
  const folderLink = async (d) => { try { return folderUrl((await ensureFolder(d)).folder_id); } catch { return undefined; } };

  async function syncControle(d) {
    const c = cfg();
    if (!c.controle) return;
    const st = situation(d), stage = stageName(d, d.stage);
    const fase = { rejected: ['Reprovado', 'Não Aprovado', 'Cancelado'], done: ['Concluído', 'Concluída', 'Entregue', 'Finalizado', 'Aprovado'],
      accepted: [stage, 'Aprovado'], sent: ['Orçamento Enviado', stage], pre: [stage, 'Aguardando ORC'] }[st];
    const status = st === 'done' ? ['Concluída', 'Concluído'] : st === 'rejected' ? ['Cancelada', 'Cancelado', 'Não Aprovada', 'Pausado'] : ['Em Andamento'];
    const link = await folderLink(d);
    await upsertRow(d, 'controle', { sheet: c.controle, tab: c.tab_cronograma, key: { header: ['ID Tarefa'], test: (v) => v.trim() === d.code },
      createOnly: ['Observações'],
      values: async () => ({ 'ID Tarefa': d.code, Cliente: d.client_name, Tarefa: d.title, 'Data do Pedido': br(d.requested_at), Solicitante: d.requester || undefined,
        Fase: fase, UF: d.uf, 'Responsável': ownerName(d) || undefined, 'Status da Demanda': status, 'Data Início': br(d.requested_at),
        'Data Término': br(d.client_deadline), 'Observações': 'Criado pelo MK9 360', 'Link Documento': link }) });
  }
  async function syncAndamento(d) {
    const c = cfg();
    if (!c.producao) return;
    const st = situation(d), stage = stageName(d, d.stage);
    const status = { rejected: ['REPROVADO', 'NÃO APROVADO', 'CANCELADO'], done: ['CONCLUÍDO', 'FINALIZADO', 'ENTREGUE', 'APROVADO'], accepted: ['APROVADO'],
      sent: ['ORÇAMENTO ENVIADO', 'EM ANDAMENTO'], pre: ['EM ANDAMENTO', 'AGUARDANDO ORÇAMENTO'] }[st];
    await upsertRow(d, 'andamento', { sheet: c.producao, tab: c.tab_andamento.replace('{ano}', d.requested_at.slice(0, 4)),
      key: { header: ['OBSERVAÇÕES'], test: (v) => v.includes(d.code) },
      values: async () => ({ 'DATA|Coluna 1': br(d.requested_at), CLIENTE: d.client_name, SOLICITANTE: d.requester || undefined, ATENDIMENTO: ownerName(d) || undefined,
        'DESCRIÇÃO': d.title, UF: d.uf, STATUS: status, 'OBSERVAÇÕES': `MK9 360 ${d.code} · ${stage}` }) });
  }
  async function syncOrcamento(d) {
    const c = cfg();
    if (!c.producao) return;
    const qs = quotesOf(d).filter((q) => q.sent_at);
    if (!qs.length) return;
    const q = qs[0];
    const status = d.status === 'rejected' || q.status === 'refused' ? ['REPROVADO', 'NÃO APROVADO', 'CANCELADO'] : q.status === 'accepted' ? ['APROVADO'] : ['EM ANDAMENTO', 'ENVIADO'];
    await upsertRow(d, 'orcamento', { sheet: c.producao, tab: c.tab_orcamentos, key: { header: ['OBSERVAÇÕES'], test: (v) => v.includes(d.code) },
      values: async () => ({ 'DATA|Coluna 1': br(q.sent_at.slice(0, 10)), CLIENTE: d.client_name, SOLICITANTE: d.requester || undefined, ATENDIMENTO: ownerName(d) || undefined,
        'DESCRIÇÃO': d.title, STATUS: status, 'OBSERVAÇÕES': `MK9 360 ${d.code} · v${q.version} · ${brl(q.total)}` }) });
  }
  async function syncProducao(d) {
    const c = cfg();
    if (!c.producao) return;
    const q = quotesOf(d).find((x) => x.status === 'accepted');
    if (!q) return;
    const ambev = /ambev/i.test(d.client_name || '');
    const tab = d.sector === 'acoes' ? (ambev ? c.tab_acoes_ambev : c.tab_acoes) : c.tab_producao;
    const pasta = d.sector === 'acoes' ? (ambev ? 'acoesambev' : 'acoesdiversas') : 'producao';
    const a = JSON.parse(q.acceptance || '{}');
    const link = await folderLink(d);
    const res = await upsertRow(d, 'producao', { sheet: c.producao, tab, key: { header: ['ORÇ', 'ORC'], test: (v) => v.trim() === d.code },
      createOnly: ['F', 'CODIGO', 'FINALIZADO', 'OBSERVAÇÕES'],
      values: async ({ row, create, cur, h }) => {
        let n;
        if (create) {
          // Número da linha de faturamento = número da linha de cima + 1 (é o "NNN_producao" que a equipe usa)
          const fCol = findCol(h, ['F', 'Nº', 'N']);
          const above = fCol === undefined ? [] : await columnValues(c.producao, tab, fCol, row - 1);
          const prev = Number(String(above[0] ?? '').replace(/\D/g, ''));
          n = Number.isFinite(prev) && prev > 0 ? prev + 1 : row - 1;
          if (fCol !== undefined && String(cur[fCol] ?? '').startsWith('=')) n = undefined; // a fórmula calcula; lemos depois
        }
        return { F: n, CODIGO: n !== undefined ? `${n}_${pasta}` : undefined, ATENDIMENTO: ownerName(d) || undefined, SOLICITANTE: d.requester || undefined,
          'MÊS|MES': `01/${d.requested_at.slice(5, 7)}/${d.requested_at.slice(0, 4)}`, CLIENTE: d.client_name, PASTA: d.sector === 'acoes' ? 'AÇÕES' : 'PRODUÇÃO',
          'DESCRIÇAO|DESCRIÇÃO': d.title, UF: d.uf, 'Endereço|ENDERECO': [d.place, d.city].filter(Boolean).join(' - ') || undefined,
          DATA: br((a.at || q.answered_at || now()).slice(0, 10)), 'ORÇ|ORC': d.code, FINALIZADO: ['Em Andamento'], VALOR: q.total, TAXA: Number((q.rate / 100).toFixed(6)),
          'VALOR LIQUIDO': Math.round(q.total * (1 - q.rate / 100) * 100) / 100, 'LINK ORÇAMENTO': proofUrl(d) || undefined, DRIVE: link, 'OBSERVAÇÕES': 'MK9 360' };
      } });
    // Guarda o código de faturamento na demanda (ex.: 650_producao), como referência para a equipe e o financeiro
    if (res?.create) {
      const h = await headers(c.producao, (await tabInfo(c.producao, tab)).title);
      const col = findCol(h, ['CODIGO']), fCol = findCol(h, ['F']);
      const rowVals = (await g('GET', `${SHEETS}/spreadsheets/${c.producao}/values/${encodeURIComponent(`${q1((await tabInfo(c.producao, tab)).title)}!A${res.row}:${colLetter(Math.max(col ?? 0, fCol ?? 0))}${res.row}`)}`)).values?.[0] || [];
      let code = col !== undefined ? String(rowVals[col] ?? '') : '';
      if (!code && fCol !== undefined && rowVals[fCol]) {
        code = `${rowVals[fCol]}_${pasta}`;
        await g('POST', `${SHEETS}/spreadsheets/${c.producao}/values:batchUpdate`, { body: { valueInputOption: 'USER_ENTERED', data: [{ range: `${q1((await tabInfo(c.producao, tab)).title)}!${colLetter(col)}${res.row}`, values: [[code]] }] } });
      }
      if (code) db.prepare('UPDATE demands SET sheet_row = ? WHERE id = ?').run(code, d.id);
    }
  }

  const HANDLERS = { folder: ensureFolder, files: syncFiles, proof: syncProof, controle: syncControle, andamento: syncAndamento, orcamento: syncOrcamento, producao: syncProducao };

  // ---------- fila ----------
  function enqueue(demandId, kinds, delay = 0) {
    const t = Date.now() + delay;
    const stmt = db.prepare(`INSERT INTO gsync_jobs (id, demand_id, kind, attempts, next_at, created_at) VALUES (?, ?, ?, 0, ?, ?)
      ON CONFLICT (demand_id, kind) DO UPDATE SET attempts = 0, next_at = MIN(next_at, excluded.next_at), last_error = NULL, gen = gen + 1`);
    for (const k of kinds) stmt.run(uid(), demandId, k, t, now());
  }
  core.onLog.push((demandId, type) => { const kinds = EVENT_JOBS[type]; if (kinds) enqueue(demandId, kinds, 1500); });
  core.cleanups.push((demandId) => {
    for (const t of ['gsync_jobs', 'gsync_rows', 'gsync_files', 'gsync_demand']) db.prepare(`DELETE FROM ${t} WHERE demand_id = ?`).run(demandId);
  });

  let running = false;
  async function tick() {
    if (running || !configured) return;
    const c = cfg();
    if (!c.on || !account() || account().last_error?.startsWith('O Google recusou')) return;
    running = true;
    try {
      const jobs = db.prepare('SELECT * FROM gsync_jobs WHERE next_at <= ? ORDER BY created_at LIMIT 60').all(Date.now());
      jobs.sort((a, b) => (a.demand_id === b.demand_id ? ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) : 0));
      for (const j of jobs) {
        let d;
        try { d = getDemand(j.demand_id); } catch { db.prepare('DELETE FROM gsync_jobs WHERE id = ?').run(j.id); continue; }
        try {
          await HANDLERS[j.kind]?.(d);
          // Se chegou um evento novo enquanto rodava (gen mudou), o job fica para a próxima rodada
          db.prepare('DELETE FROM gsync_jobs WHERE id = ? AND gen = ?').run(j.id, j.gen);
        } catch (e) {
          if (e instanceof Gone) break;
          const attempts = j.attempts + 1;
          const wait = Math.min(60_000 * 2 ** Math.min(attempts, 9), 6 * 3600_000);
          db.prepare('UPDATE gsync_jobs SET attempts = ?, next_at = ?, last_error = ? WHERE id = ?').run(attempts, Date.now() + wait, String(e.message || e).slice(0, 300), j.id);
          console.warn(`[google] ${j.kind} ${d.code}: ${e.message}`);
          if (e.status === 429) break; // muitas chamadas: espera a próxima rodada
        }
      }
    } finally { running = false; }
  }
  setInterval(() => { tick().catch((e) => console.error('[google]', e)); }, TICK).unref();

  // ---------- telas e rotas ----------
  const status = () => {
    const acc = account(), c = cfg();
    const pending = db.prepare('SELECT COUNT(*) n FROM gsync_jobs').get().n;
    const errors = db.prepare(`SELECT j.kind, j.attempts, j.last_error, j.next_at, d.code, d.title FROM gsync_jobs j JOIN demands d ON d.id = j.demand_id
      WHERE j.last_error IS NOT NULL ORDER BY j.attempts DESC, j.created_at LIMIT 12`).all();
    return { configured, redirect_uri: `${base || ''}/api/gsync/callback`, connected: !!acc, email: acc?.email || null, account_error: acc?.last_error || null,
      connected_at: acc?.connected_at || null, ...c, root_url: c.root ? folderUrl(c.root) : null,
      controle_url: c.controle ? `https://docs.google.com/spreadsheets/d/${c.controle}/edit` : null,
      producao_url: c.producao ? `https://docs.google.com/spreadsheets/d/${c.producao}/edit` : null,
      pending, errors, synced: { folders: db.prepare('SELECT COUNT(*) n FROM gsync_demand').get().n, files: db.prepare('SELECT COUNT(*) n FROM gsync_files').get().n, rows: db.prepare('SELECT COUNT(*) n FROM gsync_rows').get().n } };
  };
  route('GET', '/api/gsync', ({ user, req }) => { adminOnly(user); if (!process.env.PUBLIC_URL) base = publicUrl(req); return status(); });

  route('GET', '/api/gsync/connect', ({ req, res, user }) => {
    adminOnly(user);
    if (!configured) bad('Faltam as chaves do Google no servidor (GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET)');
    if (!process.env.PUBLIC_URL) base = publicUrl(req);
    for (const [k, v] of states) if (v.exp < Date.now()) states.delete(k);
    const state = crypto.randomBytes(18).toString('base64url');
    states.set(state, { userId: user.id, exp: Date.now() + 10 * 60_000 });
    const q = new URLSearchParams({ client_id: CLIENT_ID, redirect_uri: `${base}/api/gsync/callback`, response_type: 'code', scope: SCOPES, access_type: 'offline', prompt: 'consent', state });
    res.writeHead(302, { Location: `${AUTH_URL}?${q}`, 'Cache-Control': 'no-store' }); res.end();
  });
  route('GET', '/api/gsync/callback', async ({ url, res, user }) => {
    const back = (r) => { res.writeHead(302, { Location: `/#/modelos?google=${r}`, 'Cache-Control': 'no-store' }); res.end(); };
    const st = states.get(url.searchParams.get('state') || '');
    states.delete(url.searchParams.get('state') || '');
    if (!st || st.userId !== user.id || st.exp < Date.now()) return back('expirou');
    if (url.searchParams.get('error')) return back('cancelado');
    const r = await form(TOKEN_URL, { code: url.searchParams.get('code') || '', client_id: CLIENT_ID, client_secret: CLIENT_SECRET, redirect_uri: `${base}/api/gsync/callback`, grant_type: 'authorization_code' });
    if (!r.ok) { console.error('Google (empresa) OAuth:', r.status, r.data?.error, r.data?.error_description); return back('erro'); }
    const granted = String(r.data.scope || '').split(' ');
    if (!granted.includes('https://www.googleapis.com/auth/drive') || !granted.includes('https://www.googleapis.com/auth/spreadsheets')) return back('permissao');
    let email = null;
    try { email = JSON.parse(Buffer.from(String(r.data.id_token).split('.')[1], 'base64url').toString()).email || null; } catch {}
    const refresh = r.data.refresh_token || account()?.refresh_token;
    if (!refresh) return back('erro');
    db.prepare(`INSERT INTO gsync_account (id, email, refresh_token, access_token, expires_at, connected_by, connected_at) VALUES (1, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET email = excluded.email, refresh_token = excluded.refresh_token, access_token = excluded.access_token, expires_at = excluded.expires_at,
      connected_by = excluded.connected_by, connected_at = excluded.connected_at, last_error = NULL`)
      .run(email, refresh, r.data.access_token, Date.now() + (r.data.expires_in || 3600) * 1000, user.id, now());
    back('ok');
  });

  route('PATCH', '/api/gsync', async ({ req, user }) => {
    adminOnly(user);
    const b = await readJson(req);
    const out = {};
    for (const k of ['root', 'controle', 'producao']) {
      if (b[k] === undefined) continue;
      const id = b[k] ? googleId(b[k]) : '';
      if (b[k] && !id) bad(k === 'root' ? 'Cole o link da pasta do Drive' : 'Cole o link da planilha');
      if (id && account()) {
        try {
          const f = await g('GET', `${DRIVE}/files/${id}`, { query: { ...ALL, fields: 'id,name,mimeType,capabilities(canEdit,canAddChildren)' } });
          if (k === 'root' && f.mimeType !== FOLDER) bad('Esse link não é de uma pasta');
          if (k !== 'root' && f.mimeType !== 'application/vnd.google-apps.spreadsheet') bad('Esse link não é de uma planilha Google (arquivos .xlsx precisam ser convertidos antes)');
          if (f.capabilities && !(f.capabilities.canEdit || f.capabilities.canAddChildren)) bad(`A conta conectada não pode editar "${f.name}". Peça acesso de editor.`);
          out[k] = f.name;
        } catch (e) { if (e instanceof HttpError) throw e; bad(`A conta conectada não consegue abrir esse ${k === 'root' ? 'pasta' : 'planilha'} (${e.status || e.message})`); }
      }
      if (k === 'root' && id !== setting('gsync_root', '')) db.exec('DELETE FROM gsync_demand; DELETE FROM gsync_folders;');
      if (k !== 'root' && id !== setting('gsync_' + k, '')) db.prepare('DELETE FROM gsync_rows WHERE sheet = ?').run(setting('gsync_' + k, ''));
      setSetting('gsync_' + k, id);
    }
    for (const k of ['tab_cronograma', 'tab_andamento', 'tab_orcamentos', 'tab_producao', 'tab_acoes_ambev', 'tab_acoes']) if (typeof b[k] === 'string' && b[k].trim()) setSetting('gsync_' + k, str(b[k], 100));
    if (Array.isArray(b.subfolders)) { const subs = b.subfolders.map((s) => safeName(s)).filter(Boolean).slice(0, 12); setSetting('gsync_subfolders', JSON.stringify(subs.length ? subs : DEFAULT_SUBFOLDERS)); }
    if (b.on !== undefined) setSetting('gsync_on', b.on ? '1' : '0');
    metaCache.clear(); headCache.clear(); valCache.clear();
    return { ...status(), names: out };
  });
  // Coloca na fila todas as demandas (ou só as abertas): cria pastas, envia arquivos e preenche as planilhas
  route('POST', '/api/gsync/sync-all', async ({ req, user }) => {
    adminOnly(user);
    const b = await readJson(req);
    const rows = db.prepare(`SELECT id FROM demands ${b.all ? '' : "WHERE status = 'open'"} ORDER BY created_at`).all();
    for (const r of rows) enqueue(r.id, ['folder', 'files', 'proof', 'controle', 'andamento', 'orcamento', 'producao']);
    setTimeout(() => tick().catch(() => {}), 200);
    return { queued: rows.length, ...status() };
  });
  route('POST', '/api/gsync/retry', ({ user }) => {
    adminOnly(user);
    db.prepare('UPDATE gsync_jobs SET next_at = 0').run();
    setTimeout(() => tick().catch(() => {}), 200);
    return status();
  });
  route('DELETE', '/api/gsync', async ({ user }) => {
    adminOnly(user);
    const acc = account();
    if (acc) { try { await form(REVOKE_URL, { token: acc.refresh_token }); } catch {} }
    db.prepare('DELETE FROM gsync_account').run();
    setSetting('gsync_on', '0');
    return status();
  });

  core.detailExtras.push((d, user) => {
    if (!user) return {};
    const f = demandFolder(d.id);
    return { drive: { url: f ? folderUrl(f.folder_id) : null, pending: db.prepare('SELECT COUNT(*) n FROM gsync_jobs WHERE demand_id = ?').get(d.id).n, on: cfg().on && !!account() } };
  });

  return { enqueue, tick, status };
}
