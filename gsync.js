// MK9 360, fase 3: ligação com o Google Drive e com as planilhas que a equipe já usa.
// Mão única: o sistema é a fonte. A conta Google da empresa é conectada uma vez por um administrador.
// - Cada demanda ganha a pasta Ano > Mês do pedido > Cliente > UF > "NN - Título (código)" com as subpastas padrão,
//   e todo arquivo anexado na ficha sobe para a subpasta do tipo dele.
// - O aceite do cliente vira um PDF guardado na pasta de orçamento da demanda.
// - As planilhas existentes recebem as linhas automaticamente (CONTROLE 360°: Cronograma; PRODUÇÃO 360º: demandas em
//   andamento, orçamentos, a aba de faturamento e as Solicitações de pagamento; Prioridade de pagamentos; Logística;
//   Programação de Eventos, em blocos por demanda). As colunas são achadas pelo nome do cabeçalho (só a Prioridade de
//   pagamentos, que não tem nome em todas as colunas, usa posição fixa), e nenhuma célula com fórmula é sobrescrita.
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
  file: ['files'], evidence: ['files'],
  payment_requested: ['files', 'pagamentos', 'programacao'], payment_paid: ['files', 'pagamentos', 'programacao'],
  payment_unpaid: ['pagamentos', 'programacao'], payment_removed: ['pagamentos', 'programacao'],
  items_seeded: ['programacao'], item_added: ['programacao'], item_status: ['programacao'], item_removed: ['programacao'],
  logistics_added: ['logistica', 'programacao'], logistics_done: ['logistica', 'programacao'], logistics_reopened: ['logistica', 'programacao'],
  logistics_removed: ['logistica', 'programacao'],
};
for (const k of ['fields', 'quote_accepted']) EVENT_JOBS[k].push('programacao', 'logistica');
EVENT_JOBS.quote_accepted.push('pagamentos');
const ORDER = ['folder', 'files', 'proof', 'controle', 'andamento', 'orcamento', 'producao', 'pagamentos', 'logistica', 'programacao'];
const ALL_KINDS = ORDER;
// Planilhas ligadas (configuração gsync_<chave>)
const SHEET_KEYS = ['controle', 'producao', 'programacao', 'pagamentos', 'logistica'];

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
    programacao: setting('gsync_programacao', ''), pagamentos: setting('gsync_pagamentos', ''), logistica: setting('gsync_logistica', ''),
    tab_solicitacoes: setting('gsync_tab_solicitacoes', 'Solicitações'),
    tab_logistica: setting('gsync_tab_logistica', '{ano}'),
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
    const k = `${sheet}|${tab}|${row}`;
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
  const findCol = (h, names, fixed) => {
    names = [].concat(names);
    for (const n of names) if (fixed && fixed[n] !== undefined) return fixed[n];
    for (const n of names) { const i = h.heads.get(norm(n)); if (i !== undefined) return i; }
    // Cabeçalho com texto extra (ex.: "COD DE IDENTIFICAÇÃO DO ORÇAMENTO* (como na planilha)"): aceita o começo igual
    for (const n of names) { const w = norm(n); if (w.length < 4) continue; for (const [k, i] of h.heads) if (k.startsWith(w + ' ')) return i; }
    return undefined;
  };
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
  // spec.headerRow: linha do cabeçalho (padrão 1). spec.fixed: { nome: índice da coluna } para colunas sem nome.
  // spec.anchors: nomes das colunas que dizem onde termina a lista (padrão: chave e CLIENTE).
  // Se logo abaixo da última linha preenchida houver algo (ex.: totais), a linha nova é inserida dentro da lista.
  async function upsertRow(d, target, spec) {
    const info = await tabInfo(spec.sheet, spec.tab);
    const tab = info.title;
    const hr = spec.headerRow || 1, first = hr + 1;
    const h = await headers(spec.sheet, tab, hr);
    if (!h.heads.size && !spec.fixed) throw new Error(`A aba "${tab}" está sem cabeçalho na linha ${hr}`);
    const col = (names) => findCol(h, names, spec.fixed);
    const keyCol = col(spec.key.header);
    if (keyCol === undefined) throw new Error(`A aba "${tab}" não tem a coluna ${[].concat(spec.key.header)[0]}`);
    const lastCol = Math.max(0, ...h.heads.values(), ...Object.values(spec.fixed || {}));
    const saved = db.prepare('SELECT * FROM gsync_rows WHERE demand_id = ? AND target = ?').get(d.id, target);
    let row = null, create = false;
    if (saved && saved.sheet === spec.sheet && saved.tab === tab) {
      const cur = await readRow(spec.sheet, tab, saved.row, lastCol);
      if (spec.key.test(String(cur[keyCol] ?? ''))) row = saved.row;
    }
    if (!row) {
      const vals = await columnValues(spec.sheet, tab, keyCol, first);
      const i = vals.findIndex((v) => spec.key.test(String(v)));
      if (i >= 0) row = i + first;
    }
    if (!row && spec.updateOnly) return null;
    if (!row) {
      create = true;
      const range = (c0, c1, r) => ({ sheetId: info.gid, startRowIndex: r - 1, endRowIndex: r, startColumnIndex: c0, endColumnIndex: c1 });
      // Próxima linha vazia depois da última preenchida
      const anchors = (spec.anchors ? spec.anchors.map(col) : [keyCol, col(['CLIENTE'])]).filter((x) => x !== undefined);
      let last = hr;
      for (const c of anchors) { const vals = await columnValues(spec.sheet, tab, c, first); for (let i = vals.length - 1; i >= 0; i--) if (String(vals[i]).trim()) { last = Math.max(last, i + first); break; } }
      row = last + 1;
      const below = row <= info.rows ? await readRow(spec.sheet, tab, row, lastCol) : [];
      if (last > hr && below.some((v) => String(v).trim() && !String(v).startsWith('='))) {
        // Há totais (ou outra coisa) logo depois da lista: insere uma linha dentro da lista, antes da última,
        // para as fórmulas de soma que vão até ela continuarem pegando a linha nova
        row = last;
        await g('POST', `${SHEETS}/spreadsheets/${spec.sheet}:batchUpdate`, { body: { requests: [{ insertDimension: { range: { sheetId: info.gid, dimension: 'ROWS', startIndex: row - 1, endIndex: row }, inheritFromBefore: row - 1 > hr } }] } });
        info.rows += 1; metaCache.delete(spec.sheet);
        db.prepare('UPDATE gsync_rows SET row = row + 1 WHERE sheet = ? AND tab = ? AND row >= ?').run(spec.sheet, tab, row);
      } else if (row > info.rows) {
        await g('POST', `${SHEETS}/spreadsheets/${spec.sheet}:batchUpdate`, { body: { requests: [{ appendDimension: { sheetId: info.gid, dimension: 'ROWS', length: 50 } }] } });
        info.rows += 50; metaCache.delete(spec.sheet);
      }
      // Linha nova sem fórmulas e formato: copia da linha de cima (fórmulas só onde a de cima tem fórmula)
      if (row > first) {
        const above = await readRow(spec.sheet, tab, row - 1, lastCol);
        const here = await readRow(spec.sheet, tab, row, lastCol);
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
      const c = col(head.split('|'));
      if (c === undefined) continue;
      if (!create && spec.createOnly?.includes(head)) continue;
      if (String(cur[c] ?? '').startsWith('=')) continue; // nunca sobrescreve fórmula
      let v = val;
      if (Array.isArray(val)) {
        const list = await allowedList(spec.sheet, tab, c, row);
        if (list) { const hit = val.map((x) => list.find((o) => norm(o) === norm(x))).find((x) => x !== undefined); if (hit === undefined) continue; v = hit; } else v = val[0];
      }
      if (!create && String(cur[c] ?? '') === String(v)) continue;
      data.push({ range: `${q1(tab)}!${colLetter(c)}${row}`, values: [[v]] });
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

  // ---------- pagamentos: Solicitações (PRODUÇÃO 360º) e Prioridade de pagamentos ----------
  const r2 = (n) => Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;
  const PAY_LABEL = { boleto: 'BOLETO', pix: 'PIX', cartao: 'CARTÃO', link: 'LINK DE PAGAMENTO', transferencia: 'TRANSFERÊNCIA' };
  const stamp = (iso) => new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }).replace(',', '');
  const spDay = (iso) => stamp(iso).slice(0, 10);
  const mark = (id) => `MK9 360 #${id.slice(0, 8)}`;
  const driveFileUrl = (fileId) => { if (!fileId) return undefined; const r = db.prepare('SELECT drive_id FROM gsync_files WHERE ref = ?').get('file:' + fileId); return r ? fileUrl(r.drive_id) : undefined; };
  const userName = (id) => (id ? db.prepare('SELECT name FROM users WHERE id = ?').get(id)?.name || '' : '');
  // Colunas da Prioridade de pagamentos (aba do mês): várias não têm nome no cabeçalho, então a posição é fixa
  const PRIO = { DATA: 0, PEDIDO: 1, PRAZO: 2, FORNECEDOR: 3, LINHA: 4, VALOR: 5, SERVICO: 6, STATUS: 7, DADOS: 11, OBS: 13, COMPROVANTE: 14 };
  const PAID = ['PAGO'], OPEN = ['PENDENTE', 'AGUARDANDO PAGAMENTO', 'A PAGAR', 'EM ABERTO'], CANCEL = ['CANCELADO', 'CANCELADA'];

  async function syncPagamentos(d) {
    const c = cfg();
    if (!c.producao && !c.pagamentos) return;
    const pays = db.prepare(`SELECT p.*, s.name supplier, s.pay_info, i.description item FROM payments p LEFT JOIN suppliers s ON s.id = p.supplier_id
      LEFT JOIN demand_items i ON i.id = p.item_id WHERE p.demand_id = ? ORDER BY p.created_at`).all(d.id);
    for (const p of pays) {
      const total = r2(p.amount + p.adjust), paid = p.status === 'pago', mk = mark(p.id);
      const dados = [PAY_LABEL[p.method] || p.method, p.pay_info].filter(Boolean).join(' · ');
      const what = p.item || p.note || d.title;
      let linha;
      if (c.producao) {
        const res = await upsertRow(d, 'pay:' + p.id, { sheet: c.producao, tab: c.tab_solicitacoes, headerRow: 2, key: { header: ['PEDIDO'], test: (v) => v.includes(mk) },
          createOnly: ['Carimbo de data/hora'],
          values: async () => ({ 'Carimbo de data/hora': stamp(p.created_at), 'RESPONSÁVEL': userName(p.requested_by) || undefined,
            'COD DE IDENTIFICAÇÃO DO ORÇAMENTO|CODIGO DO ORCAMENTO': d.sheet_row || d.code, 'DATA DA SOLICITAÇÃO': spDay(p.created_at), PRAZO: [br(p.due_date)],
            'VALOR SOLICITADO': total, RECEBEDOR: p.supplier || '', 'DADOS DE PAGAMENTO': dados, MATERIAL: what, UF: d.uf, CLIENTE: d.client_name,
            SOLICITANTE: d.requester || undefined, 'DATA DE PAGAMENTO': paid ? br(p.paid_at) : '', 'VALOR PAGO': paid ? total : '',
            'STATUS DE PAGAMENTO|STATUS': paid ? PAID : OPEN, BOLETO: driveFileUrl(p.bill_file), PEDIDO: `${mk} · ${d.sheet_row || d.code}` }) });
        linha = res?.row;
      }
      if (c.pagamentos) {
        await upsertRow(d, 'prio:' + p.id, { sheet: c.pagamentos, tab: MONTHS[Number(spDay(p.created_at).slice(3, 5)) - 1], headerRow: 2, fixed: PRIO, anchors: ['DATA'],
          key: { header: 'OBS', test: (v) => v.includes(mk) },
          values: async () => ({ DATA: spDay(p.created_at), PRAZO: br(p.due_date), FORNECEDOR: p.supplier || '', LINHA: linha, VALOR: total,
            SERVICO: `${what} (${d.client_name} ${d.uf})`, STATUS: paid ? PAID : OPEN, DADOS: dados,
            OBS: `${mk} · ${d.sheet_row || d.code}${p.note && p.note !== what ? ' · ' + p.note : ''}`, COMPROVANTE: driveFileUrl(p.receipt_file) }) });
      }
    }
    // Pedido apagado no sistema: a linha fica (histórico), marcada como cancelada
    const live = new Set(pays.map((p) => p.id));
    for (const r of db.prepare("SELECT * FROM gsync_rows WHERE demand_id = ? AND (target LIKE 'pay:%' OR target LIKE 'prio:%')").all(d.id)) {
      const id = r.target.slice(r.target.indexOf(':') + 1);
      if (live.has(id)) continue;
      const mk = mark(id);
      if (r.target.startsWith('pay:') && c.producao) await upsertRow(d, r.target, { sheet: c.producao, tab: r.tab, headerRow: 2, updateOnly: true, key: { header: ['PEDIDO'], test: (v) => v.includes(mk) },
        values: async () => ({ 'STATUS DE PAGAMENTO|STATUS': CANCEL, PEDIDO: `${mk} · pedido removido no sistema` }) });
      if (r.target.startsWith('prio:') && c.pagamentos) await upsertRow(d, r.target, { sheet: c.pagamentos, tab: r.tab, headerRow: 2, fixed: PRIO, updateOnly: true, key: { header: 'OBS', test: (v) => v.includes(mk) },
        values: async () => ({ STATUS: CANCEL, OBS: `${mk} · pedido removido no sistema` }) });
      db.prepare('DELETE FROM gsync_rows WHERE demand_id = ? AND target = ?').run(d.id, r.target);
    }
  }

  // ---------- Logística MK9: uma linha por entrega ou recolha ----------
  const LOG_MODE = { equipe: 'EQUIPE MK9', parceiro: 'PARCEIRO', transportadora: 'TRANSPORTADORA' };
  async function logTab(sheet, year) {
    const c = cfg();
    try { return (await tabInfo(sheet, c.tab_logistica.replace('{ano}', year))).title; }
    catch { const all = [...(await tabsOf(sheet, true)).tabs.keys()]; if (!all.length) throw new Error('A planilha de logística não tem abas'); return all[all.length - 1]; }
  }
  async function syncLogistica(d) {
    const c = cfg();
    if (!c.logistica) return;
    const rows = db.prepare('SELECT * FROM logistics WHERE demand_id = ? ORDER BY created_at').all(d.id);
    for (const l of rows) {
      const mk = mark(l.id);
      const tab = await logTab(c.logistica, (l.date || l.created_at).slice(0, 4));
      await upsertRow(d, 'log:' + l.id, { sheet: c.logistica, tab, headerRow: 2, key: { header: ['PRODUTO'], test: (v) => v.includes(mk) },
        values: async () => ({ DATA: br(l.date) || '', CLIENTE: d.client_name, SOLICITANTE: d.requester || undefined, PRODUTO: `${l.material || d.title} · ${mk}`,
          'MECÂNICA/DINÂMICA DA AÇÃO|MECANICA': [l.kind === 'recolha' ? 'RECOLHA' : 'ENTREGA'], LOJA: d.place || undefined, LOCAL: d.city || undefined, UF: d.uf,
          'ENDEREÇO': l.place || '', PROMOTOR: userName(l.owner_id) || LOG_MODE[l.mode] || '', VALOR: r2(l.daily + l.km * l.km_rate) || '' }) });
    }
    const live = new Set(rows.map((l) => l.id));
    for (const r of db.prepare("SELECT * FROM gsync_rows WHERE demand_id = ? AND target LIKE 'log:%'").all(d.id)) {
      const id = r.target.slice(4);
      if (live.has(id)) continue;
      const mk = mark(id);
      await upsertRow(d, r.target, { sheet: c.logistica, tab: r.tab, headerRow: 2, updateOnly: true, key: { header: ['PRODUTO'], test: (v) => v.includes(mk) },
        values: async ({ cur, h }) => { const p = String(cur[findCol(h, ['PRODUTO'])] ?? ''); return { PRODUTO: p.startsWith('CANCELADO') ? p : `CANCELADO NO SISTEMA - ${p}`, VALOR: 0 }; } });
      db.prepare('DELETE FROM gsync_rows WHERE demand_id = ? AND target = ?').run(d.id, r.target);
    }
  }

  // ---------- Programação de Eventos: um bloco por demanda aprovada, na aba "MÊS ANO" da aprovação ----------
  // Bloco = título "ORC_TÍTULO - UF/NNN_producao", linha LOCAL / DATA/HORÁRIO / VALOR, cabeçalho, itens e TOTAL GASTO.
  // O bloco novo copia o formato (cores, mesclagens, menus) do último bloco da aba; os itens vêm da demanda.
  const MES = MONTHS.map((m) => m.toUpperCase());
  const monthKey = (title) => { const m = norm(title).match(/^([A-Z]+) (\d{4})$/); if (!m) return null; const i = MES.findIndex((x) => norm(x) === m[1]); return i < 0 ? null : Number(m[2]) * 12 + i; };
  const ITEM_SIT = { pendente: ['PENDENTE', 'AGUARDANDO', 'EM ANDAMENTO'], producao: ['EM PRODUÇÃO', 'EM ANDAMENTO', 'PRODUÇÃO'], concluido: ['CONCLUÍDA', 'CONCLUÍDO'], cancelado: ['CANCELADA', 'CANCELADO'] };
  const PC = 10; // colunas A..J
  async function grid(sheet, tab) {
    const r = await g('GET', `${SHEETS}/spreadsheets/${sheet}/values/${encodeURIComponent(`${q1(tab)}!A1:J`)}`);
    return (r.values || []).map((row) => Array.from({ length: PC }, (_, i) => String(row[i] ?? '')));
  }
  // Acha os blocos de uma aba (linhas em base 1)
  function blocks(rows) {
    const out = [];
    for (let i = 0; i + 2 < rows.length; i++) {
      if (!norm(rows[i + 1][0]).startsWith('LOCAL') || !norm(rows[i + 2][0]).startsWith('DESCRICAO')) continue;
      let tot = -1;
      for (let j = i + 3; j < rows.length; j++) { if (norm(rows[j][5]).startsWith('TOTAL GASTO')) { tot = j; break; } if (norm(rows[j][0]).startsWith('LOCAL')) break; }
      if (tot < 0) continue;
      out.push({ title: i + 1, local: i + 2, header: i + 3, tot: tot + 1, text: rows[i].join(' ') });
      i = tot;
    }
    return out;
  }
  async function syncProgramacao(d) {
    const c = cfg();
    if (!c.programacao) return;
    const q = quotesOf(d).find((x) => x.status === 'accepted');
    if (!q) return;
    const sheet = c.programacao;
    const acc = JSON.parse(q.acceptance || '{}');
    const day = spDay(acc.at || q.answered_at || now()); // dd/mm/aaaa
    const want = `${MES[Number(day.slice(3, 5)) - 1]} ${day.slice(6, 10)}`;
    const tokens = [d.code, d.sheet_row].filter(Boolean);
    const meta = await tabsOf(sheet, true);
    const titles = [...meta.tabs.keys()];
    const wantTitle = titles.find((t) => norm(t) === norm(want));
    const saved = db.prepare("SELECT * FROM gsync_rows WHERE demand_id = ? AND target = 'prog'").get(d.id);
    // 1) o bloco já existe? (na aba guardada ou na do mês)
    let tab = null, rows = null, blk = null;
    for (const t of [...new Set([saved?.tab, wantTitle].filter((x) => x && meta.tabs.has(x)))]) {
      const r = await grid(sheet, t);
      const b = blocks(r).find((x) => tokens.some((k) => x.text.includes(k)));
      if (b) { tab = t; rows = r; blk = b; break; }
    }
    // 2) linhas do bloco: itens da demanda e, em seguida, entregas e recolhas
    const items = db.prepare('SELECT i.*, s.name supplier, s.contact, s.phone FROM demand_items i LEFT JOIN suppliers s ON s.id = i.supplier_id WHERE i.demand_id = ? ORDER BY i.position').all(d.id);
    const pays = db.prepare('SELECT * FROM payments WHERE demand_id = ?').all(d.id);
    const paySit = (itemId) => {
      const ps = pays.filter((p) => p.item_id === itemId);
      if (!ps.length) return '';
      if (ps.every((p) => p.status === 'pago')) return PAID;
      const p = ps.find((x) => x.status !== 'pago');
      return [PAY_LABEL[p.method] || 'PENDENTE', 'PENDENTE', 'A PAGAR'];
    };
    const logs = db.prepare('SELECT * FROM logistics WHERE demand_id = ? ORDER BY created_at').all(d.id);
    const lines = [
      ...items.map((i) => [i.description, i.quantity, [i.uf || d.uf], ITEM_SIT[i.status] || '', i.supplier || '', [i.contact, i.phone].filter(Boolean).join(' · '),
        i.quantity ? r2(i.cost / i.quantity) : '', r2(i.cost), paySit(i.id), i.due_date ? `Prazo ${br(i.due_date)}` : '']),
      ...logs.map((l) => [`${l.kind === 'recolha' ? 'RECOLHA' : 'ENVIO DE MATERIAL'}: ${l.material || d.title}${l.place ? ' · ' + l.place : ''}`, 1, [d.uf],
        l.status === 'feito' ? ITEM_SIT.concluido : ITEM_SIT.pendente, userName(l.owner_id) || LOG_MODE[l.mode] || '', '', '', r2(l.daily + l.km * l.km_rate) || '', '',
        l.date ? `Data ${br(l.date)}` : '']),
    ];
    const n = Math.max(4, lines.length);
    const batch = (requests) => g('POST', `${SHEETS}/spreadsheets/${sheet}:batchUpdate`, { body: { requests } });
    const rng = (gid, r0, r1, c0 = 0, c1 = PC) => ({ sheetId: gid, startRowIndex: r0 - 1, endRowIndex: r1, startColumnIndex: c0, endColumnIndex: c1 });
    if (!blk) {
      // 3) bloco novo: na aba do mês (criada copiando a do mês mais recente, se faltar), depois do último bloco
      const months = titles.map((t) => ({ t, k: monthKey(t) })).filter((x) => x.k !== null).sort((a, b) => b.k - a.k);
      let tplTab = null, tplRows = null, tplBlk = null;
      if (wantTitle) { const r = await grid(sheet, wantTitle); const bs = blocks(r); if (bs.length) { tplTab = wantTitle; tplRows = r; tplBlk = bs[bs.length - 1]; } }
      for (const m of months) {
        if (tplBlk) break;
        const r = await grid(sheet, m.t); const bs = blocks(r);
        if (bs.length) { tplTab = m.t; tplRows = r; tplBlk = bs[bs.length - 1]; }
      }
      if (!tplBlk) throw new Error('A Programação de Eventos não tem nenhum bloco de demanda para copiar o formato');
      tab = wantTitle;
      if (!tab) {
        // Aba do mês nova: duplica a do mês mais recente (larguras e cabeçalho da página) e apaga os blocos
        const src = meta.tabs.get(months[0]?.t || tplTab);
        const dup = await batch([{ duplicateSheet: { sourceSheetId: src.gid, insertSheetIndex: titles.indexOf(months[0]?.t || tplTab) + 1, newSheetName: want } }]);
        const gid = dup.replies[0].duplicateSheet.properties.sheetId;
        const srcRows = await grid(sheet, want);
        const first = blocks(srcRows)[0]?.title || srcRows.length + 1;
        const total = dup.replies[0].duplicateSheet.properties.gridProperties?.rowCount || src.rows;
        if (first <= total) {
          await batch([{ unmergeCells: { range: rng(gid, first, total, 0, src.cols) } },
            { updateCells: { range: rng(gid, first, total, 0, src.cols), fields: 'userEnteredValue,userEnteredFormat,dataValidation' } }]);
        }
        metaCache.delete(sheet);
        tab = want;
      }
      const info = await tabInfo(sheet, tab);
      rows = tab === tplTab ? tplRows : await grid(sheet, tab);
      let start = rows.length + 1;
      while (start > 1 && !rows[start - 2].some((v) => v.trim())) start--;
      // ninguém escreveu nada depois do último bloco: começa logo abaixo dele
      const tpl = (await tabInfo(sheet, tplTab)).gid;
      const end = start + 3 + n;
      if (end > info.rows) await batch([{ appendDimension: { sheetId: info.gid, dimension: 'ROWS', length: end - info.rows + 20 } }]);
      await batch([
        { unmergeCells: { range: rng(info.gid, start, end) } },
        { copyPaste: { source: rng(tpl, tplBlk.title, tplBlk.header), destination: rng(info.gid, start, start + 2), pasteType: 'PASTE_NORMAL' } },
        { copyPaste: { source: rng(tpl, tplBlk.header + 1, tplBlk.header + 1), destination: rng(info.gid, start + 3, start + 2 + n), pasteType: 'PASTE_NORMAL' } },
        { copyPaste: { source: rng(tpl, tplBlk.tot, tplBlk.tot), destination: rng(info.gid, end, end), pasteType: 'PASTE_NORMAL' } },
      ]);
      metaCache.delete(sheet);
      blk = { title: start, local: start + 1, header: start + 2, tot: end };
    } else if (blk.tot - blk.header - 1 < n) {
      // 4) bloco existente com menos linhas que itens: insere linhas antes do TOTAL GASTO, no formato da linha de item
      const info = await tabInfo(sheet, tab);
      const add = n - (blk.tot - blk.header - 1);
      await batch([
        { insertDimension: { range: { sheetId: info.gid, dimension: 'ROWS', startIndex: blk.tot - 1, endIndex: blk.tot - 1 + add }, inheritFromBefore: true } },
        { copyPaste: { source: rng(info.gid, blk.header + 1, blk.header + 1), destination: rng(info.gid, blk.tot, blk.tot + add - 1), pasteType: 'PASTE_NORMAL' } },
      ]);
      metaCache.delete(sheet);
      blk = { ...blk, tot: blk.tot + add };
      db.prepare("UPDATE gsync_rows SET row = row + ? WHERE sheet = ? AND tab = ? AND target = 'prog' AND row > ? AND demand_id <> ?").run(add, sheet, tab, blk.title, d.id);
    }
    // 5) valores: título, local/data/valor, itens (linhas que sobram ficam em branco) e a soma
    const first = blk.header + 1, last = blk.tot - 1;
    const data = [];
    const put = (r, ci, v) => data.push({ range: `${q1(tab)}!${colLetter(ci)}${r}`, values: [[v]] });
    put(blk.title, 1, `ORC_${String(d.title).toUpperCase()} - ${d.uf}/${d.sheet_row || d.code}`);
    put(blk.local, 0, `LOCAL: ${[d.place, d.city].filter(Boolean).join(', ').toUpperCase()}`);
    put(blk.local, 3, `DATA/HORÁRIO: ${br(d.execution_date) || 'a definir'}`);
    put(blk.local, 7, `VALOR: ${brl(q.total)}`);
    const dv = new Map();
    for (let r = first; r <= last; r++) {
      const line = lines[r - first] || Array(PC).fill('');
      for (let ci = 0; ci < PC; ci++) {
        let v = line[ci];
        if (Array.isArray(v)) {
          if (!dv.has(ci)) dv.set(ci, await allowedList(sheet, tab, ci, first));
          const list = dv.get(ci);
          v = list ? (v.map((x) => list.find((o) => norm(o) === norm(x))).find((x) => x !== undefined) ?? '') : v[0];
        }
        put(r, ci, v ?? '');
      }
    }
    put(blk.tot, 5, 'TOTAL GASTO:');
    put(blk.tot, 7, `=SUM(H${first}:H${last})`);
    await g('POST', `${SHEETS}/spreadsheets/${sheet}/values:batchUpdate`, { body: { valueInputOption: 'USER_ENTERED', data } });
    db.prepare('INSERT OR REPLACE INTO gsync_rows (demand_id, target, sheet, tab, row) VALUES (?, ?, ?, ?, ?)').run(d.id, 'prog', sheet, tab, blk.title);
  }

  const HANDLERS = { folder: ensureFolder, files: syncFiles, proof: syncProof, controle: syncControle, andamento: syncAndamento, orcamento: syncOrcamento, producao: syncProducao,
    pagamentos: syncPagamentos, logistica: syncLogistica, programacao: syncProgramacao };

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
      // Mudanças sem evento (custo de item, fornecedor, dados de pagamento, logística): a demanda foi tocada,
      // então refaz as planilhas que dependem desses detalhes
      const swept = setting('gsync_swept', '');
      const mark = new Date(Date.now() - 2000).toISOString();
      if (swept) for (const r of db.prepare('SELECT id FROM demands WHERE updated_at > ? AND updated_at <= ?').all(swept, mark)) enqueue(r.id, ['pagamentos', 'logistica', 'programacao'], 0);
      setSetting('gsync_swept', mark);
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
      ...Object.fromEntries(SHEET_KEYS.slice(2).map((k) => [k + '_url', c[k] ? `https://docs.google.com/spreadsheets/d/${c[k]}/edit` : null])),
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
    for (const k of ['root', ...SHEET_KEYS]) {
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
    for (const k of ['tab_cronograma', 'tab_andamento', 'tab_orcamentos', 'tab_producao', 'tab_acoes_ambev', 'tab_acoes', 'tab_solicitacoes', 'tab_logistica']) if (typeof b[k] === 'string' && b[k].trim()) setSetting('gsync_' + k, str(b[k], 100));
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
    for (const r of rows) enqueue(r.id, ALL_KINDS);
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
