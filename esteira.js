// Esteira de demandas MK9 360 (Fase 1: Produção)
// - Cada pedido vira uma demanda com código único (AAMMDD + sequência do dia), cliente, UF, prazo do cliente e responsável.
// - A demanda anda por etapas (modelo por setor), cada etapa com o seu prazo. Pode voltar, com motivo registrado.
// - Orçamento recusado vai para "Não aprovados" e pode ser reaberto.
// - Avisos dois dias antes, no dia e no atraso de cada prazo. Mural por cliente e visão do dia saem destes dados.
// Orçamento, aceite digital, Drive, planilhas, fornecedores e pagamentos entram nas fases seguintes.

const flat = (v) => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const brToday = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10); // horário de Brasília
const addDays = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const brDate = (d) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}` : '');

export const UFS = ['AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO'];

// Modelo de etapas por setor. "gate" é o que precisa estar pronto para sair da etapa.
export const SECTORS = {
  producao: { name: 'Produção', stages: [
    { id: 'pedido', name: 'Pedido', color: '#838383', owner: 'Assistente', artifact: 'Briefing do cliente', gate: 'Tem prazo do cliente, UF e descrição' },
    { id: 'cadastro', name: 'Cadastro', color: '#6f8aa6', owner: 'Assistente', artifact: 'Ficha, código e pasta', gate: 'Visita técnica marcada como sim ou não' },
    { id: 'visita', name: 'Visita técnica', color: '#8a78c9', owner: 'Quem for ao local', artifact: 'Fotos, medidas e relatório', gate: 'Fotos e medidas anexadas' },
    { id: 'orcamento', name: 'Orçamento', color: '#c58a1c', owner: 'Assistente e aprovadora', artifact: 'Três cotações, orçamento e mockup', gate: 'Aprovado internamente' },
    { id: 'aprovacao', name: 'Aprovação do cliente', color: '#d9742b', owner: 'Assistente', artifact: 'Aceite assinado', gate: 'Cliente aceitou' },
    { id: 'design', name: 'Design de produção', color: '#b0569c', owner: 'Design', artifact: 'Arte final aprovada', gate: 'Arte marcada como aprovada' },
    { id: 'producao', name: 'Produção', color: '#019cde', owner: 'Assistente', artifact: 'Itens por fornecedor e pedidos de pagamento', gate: 'Todos os itens concluídos' },
    { id: 'logistica', name: 'Logística e envio', color: '#066caa', owner: 'Logística', artifact: 'Comprovante de envio ou de retirada', gate: 'Envio registrado' },
    { id: 'execucao', name: 'Execução e montagem', color: '#2f9e8f', owner: 'Equipe local ou parceiro', artifact: 'Fotos da montagem', gate: 'Fotos anexadas' },
    { id: 'entrega', name: 'Entrega', color: '#00975f', owner: 'Assistente', artifact: 'Evidência de entrega', gate: 'Evidência anexada; a demanda fecha' },
  ] },
  acoes: { name: 'Ações', stages: [
    { id: 'pedido', name: 'Pedido', color: '#838383', owner: 'Coordenação', artifact: 'Briefing da ação', gate: 'Tem data, local e tipo de ação' },
    { id: 'orcamento', name: 'Orçamento', color: '#c58a1c', owner: 'Assistente e aprovadora', artifact: 'Orçamento', gate: 'Aprovado internamente' },
    { id: 'direcionamento', name: 'Aprovado e direcionamento', color: '#d9742b', owner: 'Supervisão', artifact: 'Protocolo de vaga e de materiais', gate: 'Times direcionados' },
    { id: 'selecao', name: 'Seleção', color: '#8a78c9', owner: 'Eventos', artifact: 'Escala e controle de diárias', gate: 'Promotoras selecionadas' },
    { id: 'ativacao', name: 'Ativação no PDV', color: '#00975f', owner: 'Eventos e logística', artifact: 'Fotos, localização e evidências', gate: 'Checklist de evidências completo' },
  ] },
  manutencao: { name: 'Manutenção', stages: [
    { id: 'pedido', name: 'Pedido', color: '#838383', owner: 'Assistente', artifact: 'Briefing do cliente', gate: 'Tem prazo do cliente, UF e descrição' },
    { id: 'orcamento', name: 'Orçamento', color: '#c58a1c', owner: 'Assistente e aprovadora', artifact: 'Orçamento', gate: 'Aprovado internamente' },
    { id: 'aprovacao', name: 'Aprovação', color: '#d9742b', owner: 'Assistente', artifact: 'Aceite assinado', gate: 'Cliente aceitou' },
    { id: 'logistica', name: 'Logística', color: '#066caa', owner: 'Logística', artifact: 'Comprovante de envio', gate: 'Envio registrado' },
    { id: 'execucao', name: 'Execução', color: '#00975f', owner: 'Equipe local ou parceiro', artifact: 'Fotos do serviço', gate: 'Fotos anexadas; a demanda fecha' },
  ] },
};
const REJECT_FROM = ['orcamento', 'aprovacao'];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS clients (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, rate REAL, wa_group TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS demands (
  id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, sector TEXT NOT NULL DEFAULT 'producao',
  client_id TEXT NOT NULL REFERENCES clients(id), requester TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', quantity TEXT NOT NULL DEFAULT '',
  uf TEXT NOT NULL, city TEXT NOT NULL DEFAULT '', place TEXT NOT NULL DEFAULT '',
  has_art INTEGER, needs_visit INTEGER,
  requested_at TEXT NOT NULL, execution_date TEXT, client_deadline TEXT NOT NULL,
  owner_id TEXT, stage TEXT NOT NULL, stage_since TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open', reject_reason TEXT,
  sheet_row TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT 'app',
  created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, closed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_demands_status ON demands(status, sector);
CREATE INDEX IF NOT EXISTS idx_demands_client ON demands(client_id);
CREATE TABLE IF NOT EXISTS demand_deadlines (
  demand_id TEXT NOT NULL, stage TEXT NOT NULL, due_date TEXT NOT NULL, PRIMARY KEY (demand_id, stage)
);
CREATE TABLE IF NOT EXISTS demand_events (
  id TEXT PRIMARY KEY, demand_id TEXT NOT NULL, user_id TEXT, type TEXT NOT NULL, data TEXT, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_demand_events ON demand_events(demand_id, created_at);
CREATE TABLE IF NOT EXISTS demand_alerts (
  demand_id TEXT NOT NULL, ref TEXT NOT NULL, kind TEXT NOT NULL, due_date TEXT NOT NULL, PRIMARY KEY (demand_id, ref, kind, due_date)
);
CREATE TABLE IF NOT EXISTS mural_notes (
  id TEXT PRIMARY KEY, client_id TEXT, body TEXT NOT NULL, user_id TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

export function setupEsteira({ db, route, broadcast, now, uid, HttpError, readJson, publicUrl }) {
  db.exec(SCHEMA);
  if (!db.prepare('PRAGMA table_info(notifications)').all().some((c) => c.name === 'demand_id')) db.exec('ALTER TABLE notifications ADD COLUMN demand_id TEXT');

  const bad = (m) => { throw new HttpError(400, m); };
  const missing = (m = 'Demanda não encontrada') => { throw new HttpError(404, m); };
  const str = (v, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v + 'T12:00:00Z'));
  const isAdmin = (u) => u.role === 'admin';
  const tx = (fn) => { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };
  const changed = (id) => broadcast({ type: 'esteira', demand_id: id });

  // Ganchos para os módulos seguintes (orçamento, aceite): travas de etapa, dados extras da ficha e da configuração
  const gates = [], detailExtras = [], cfgExtras = [], cleanups = [], onLog = [];

  // ---------- configurações ----------
  const setting = (k, d) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value ?? d;
  const setSetting = (k, v) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, String(v));
  const baseUf = () => setting('base_uf', 'DF');
  const alertDays = () => Number(setting('alert_days', '2')) || 2;

  // ---------- clientes ----------
  const clientRow = (c, user) => ({ id: c.id, name: c.name, wa_group: c.wa_group, active: c.active, ...(isAdmin(user) ? { rate: c.rate } : {}) });
  const clients = () => db.prepare('SELECT * FROM clients ORDER BY name COLLATE NOCASE').all();
  function findClient(ref) {
    const all = clients().filter((c) => c.active);
    const f = flat(ref);
    if (!f) return null;
    return all.find((c) => c.id === ref) || all.find((c) => flat(c.name) === f)
      || ((m) => (m.length === 1 ? m[0] : null))(all.filter((c) => flat(c.name).includes(f) || f.includes(flat(c.name))));
  }
  function createClient(name, extra = {}) {
    name = str(name, 80);
    if (!name) bad('Informe o nome do cliente');
    if (clients().some((c) => flat(c.name) === flat(name))) bad(`Já existe o cliente "${name}"`);
    const id = uid();
    db.prepare('INSERT INTO clients (id, name, rate, wa_group, active, created_at) VALUES (?, ?, ?, ?, 1, ?)').run(id, name, extra.rate ?? null, str(extra.wa_group, 120), now());
    return db.prepare('SELECT * FROM clients WHERE id = ?').get(id);
  }
  const parseRate = (v) => {
    if (v === null || v === '' || v === undefined) return null;
    const n = Number(String(v).replace(',', '.'));
    if (!Number.isFinite(n) || n < 0 || n >= 100) bad('Taxa inválida: use um percentual entre 0 e 100, como 20,37');
    return n;
  };
  route('POST', '/api/clients', async ({ req, user }) => {
    const b = await readJson(req);
    const c = createClient(b.name, { rate: isAdmin(user) ? parseRate(b.rate) : null, wa_group: b.wa_group });
    changed(null);
    return clientRow(c, user);
  });
  route('PATCH', '/api/clients/:id', async ({ req, params, user }) => {
    const c = db.prepare('SELECT * FROM clients WHERE id = ?').get(params.id) || missing('Cliente não encontrado');
    const b = await readJson(req);
    if (b.name !== undefined) {
      const name = str(b.name, 80) || bad('Informe o nome do cliente');
      if (clients().some((x) => x.id !== c.id && flat(x.name) === flat(name))) bad(`Já existe o cliente "${name}"`);
      db.prepare('UPDATE clients SET name = ? WHERE id = ?').run(name, c.id);
    }
    if (b.wa_group !== undefined) db.prepare('UPDATE clients SET wa_group = ? WHERE id = ?').run(str(b.wa_group, 120), c.id);
    if (b.rate !== undefined) {
      if (!isAdmin(user)) throw new HttpError(403, 'Só a direção altera a taxa do cliente');
      db.prepare('UPDATE clients SET rate = ? WHERE id = ?').run(parseRate(b.rate), c.id);
    }
    if (b.active !== undefined) {
      if (!isAdmin(user)) throw new HttpError(403, 'Só um administrador desativa clientes');
      db.prepare('UPDATE clients SET active = ? WHERE id = ?').run(b.active ? 1 : 0, c.id);
    }
    changed(null);
    return clientRow(db.prepare('SELECT * FROM clients WHERE id = ?').get(c.id), user);
  });

  // ---------- demandas ----------
  const stagesOf = (sector) => SECTORS[sector]?.stages || SECTORS.producao.stages;
  const stageIdx = (d, id) => stagesOf(d.sector).findIndex((s) => s.id === id);
  const stageName = (d, id = d.stage) => stagesOf(d.sector).find((s) => s.id === id)?.name || id;

  function nextCode(day = brToday()) {
    const prefix = day.slice(2, 4) + day.slice(5, 7) + day.slice(8, 10);
    const last = db.prepare("SELECT code FROM demands WHERE code LIKE ? AND length(code) = 9 ORDER BY code DESC LIMIT 1").get(prefix + '%');
    const seq = last ? Number(last.code.slice(6)) + 1 : 1;
    return prefix + String(seq).padStart(3, '0');
  }
  function log(demandId, userId, type, data = {}) {
    db.prepare('INSERT INTO demand_events (id, demand_id, user_id, type, data, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(uid(), demandId, userId, type, JSON.stringify(data), now());
    for (const fn of onLog) { try { fn(demandId, type, data, userId); } catch (e) { console.error('[esteira] onLog', e); } }
  }
  function notify(userIds, actorId, d, type, text) {
    const stmt = db.prepare('INSERT INTO notifications (id, user_id, actor_id, task_id, demand_id, type, text, read, created_at) VALUES (?, ?, ?, NULL, ?, ?, ?, 0, ?)');
    const sent = new Set();
    for (const u of userIds) {
      if (!u || u === actorId || sent.has(u)) continue;
      if (!db.prepare('SELECT 1 FROM users WHERE id = ? AND active = 1').get(u)) continue;
      sent.add(u);
      stmt.run(uid(), u, actorId, d.id, type, text, now());
    }
    if (sent.size) broadcast({ type: 'notification', users: [...sent] });
  }
  const label = (d) => `${d.code} ${d.title}`;

  function hydrate(rows) {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const marks = ids.map(() => '?').join(',');
    const dl = {}, last = {};
    for (const r of db.prepare(`SELECT * FROM demand_deadlines WHERE demand_id IN (${marks})`).all(...ids)) (dl[r.demand_id] ||= {})[r.stage] = r.due_date;
    for (const r of db.prepare(`SELECT e.demand_id, e.type, e.data, e.user_id, e.created_at FROM demand_events e
      JOIN (SELECT demand_id, MAX(created_at) m FROM demand_events WHERE demand_id IN (${marks}) GROUP BY demand_id) x
      ON x.demand_id = e.demand_id AND x.m = e.created_at`).all(...ids)) last[r.demand_id] = { type: r.type, data: JSON.parse(r.data || '{}'), user_id: r.user_id, created_at: r.created_at };
    return rows.map((d) => ({ ...d, deadlines: dl[d.id] || {}, stage_due: dl[d.id]?.[d.stage] || null, last_event: last[d.id] || null }));
  }
  const SELECT = 'SELECT d.*, c.name client_name FROM demands d JOIN clients c ON c.id = d.client_id';
  const getDemand = (ref) => {
    const row = db.prepare(`${SELECT} WHERE d.id = ? OR d.code = ?`).get(ref, String(ref).trim());
    return row ? hydrate([row])[0] : missing();
  };
  function detail(ref, user = null) {
    const d = getDemand(ref);
    d.events = db.prepare('SELECT * FROM demand_events WHERE demand_id = ? ORDER BY created_at DESC LIMIT 300').all(d.id).map((e) => ({ ...e, data: JSON.parse(e.data || '{}') }));
    for (const fn of detailExtras) Object.assign(d, fn(d, user));
    return d;
  }

  const FIELD_LABELS = { title: 'pedido', description: 'descrição', quantity: 'quantidade', requester: 'solicitante', uf: 'UF', city: 'cidade', place: 'loja ou local',
    client_id: 'cliente', owner_id: 'responsável', execution_date: 'data da execução', client_deadline: 'prazo do cliente', has_art: 'arte', needs_visit: 'visita técnica',
    sheet_row: 'linha na Produção 360º', requested_at: 'data do pedido' };

  // Lê e valida os campos enviados. "partial" = só o que veio (edição).
  function readFields(b, { partial = false } = {}) {
    const f = {};
    const has = (k) => b[k] !== undefined;
    if (!partial || has('title')) f.title = str(b.title, 160) || bad('Diga o que é o pedido');
    if (has('description')) f.description = str(b.description, 8000);
    if (has('quantity')) f.quantity = str(String(b.quantity ?? ''), 80);
    if (has('requester')) f.requester = str(b.requester, 120);
    if (!partial || has('uf')) { f.uf = str(b.uf, 2).toUpperCase(); if (!UFS.includes(f.uf)) bad('Informe a UF (sigla do estado, como DF ou GO)'); }
    if (has('city')) f.city = str(b.city, 80);
    if (has('place')) f.place = str(b.place, 160);
    if (!partial || has('client_deadline')) { if (!isDate(b.client_deadline)) bad('Informe o prazo do cliente'); f.client_deadline = b.client_deadline; }
    if (has('execution_date')) { if (b.execution_date !== null && b.execution_date !== '' && !isDate(b.execution_date)) bad('Data da execução inválida'); f.execution_date = b.execution_date || null; }
    if (has('requested_at')) { if (!isDate(b.requested_at)) bad('Data do pedido inválida'); f.requested_at = b.requested_at; }
    if (has('has_art')) f.has_art = b.has_art === null || b.has_art === '' ? null : (b.has_art ? 1 : 0);
    if (has('needs_visit')) f.needs_visit = b.needs_visit === null || b.needs_visit === '' ? null : (b.needs_visit ? 1 : 0);
    if (has('sheet_row')) f.sheet_row = str(String(b.sheet_row ?? ''), 40);
    if (has('owner_id')) {
      if (b.owner_id && !db.prepare('SELECT 1 FROM users WHERE id = ? AND active = 1').get(b.owner_id)) bad('Responsável não encontrado');
      f.owner_id = b.owner_id || null;
    }
    if (!partial || has('client_id')) {
      const c = db.prepare('SELECT * FROM clients WHERE id = ? AND active = 1').get(b.client_id || '');
      if (!c) bad('Escolha o cliente');
      f.client_id = c.id;
    }
    return f;
  }

  function createDemand(user, b, source = 'app') {
    const sector = SECTORS[b.sector] ? b.sector : 'producao';
    const f = readFields(b);
    const day = brToday();
    let code = str(String(b.code ?? ''), 20).replace(/\s/g, '');
    if (code) {
      if (!/^[\w.-]{3,20}$/.test(code)) bad('Código inválido');
      if (db.prepare('SELECT 1 FROM demands WHERE code = ?').get(code)) bad(`Já existe uma demanda com o código ${code}`);
    }
    const stages = stagesOf(sector);
    let stage = stages[0].id;
    if (b.stage) { stage = stages.find((s) => s.id === b.stage)?.id || bad('Etapa inválida para este setor'); }
    // Fora do estado da agência a visita técnica é obrigatória
    let needsVisit = f.needs_visit ?? null;
    if (sector === 'producao' && f.uf !== baseUf()) needsVisit = 1;
    const id = uid(), t = now();
    tx(() => {
      code ||= nextCode(day);
      db.prepare(`INSERT INTO demands (id, code, sector, client_id, requester, title, description, quantity, uf, city, place, has_art, needs_visit,
        requested_at, execution_date, client_deadline, owner_id, stage, stage_since, status, sheet_row, source, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?)`)
        .run(id, code, sector, f.client_id, f.requester || '', f.title, f.description || '', f.quantity || '', f.uf, f.city || '', f.place || '', f.has_art ?? null, needsVisit,
          f.requested_at || day, f.execution_date || null, f.client_deadline, f.owner_id === undefined ? user.id : f.owner_id, stage, t, f.sheet_row || '', source, user.id, t, t);
      log(id, user.id, 'created', { stage, source });
    });
    const d = getDemand(id);
    if (d.owner_id) notify([d.owner_id], user.id, d, 'demand_assigned', `colocou você como responsável pela demanda ${label(d)}`);
    changed(id);
    return d;
  }

  function gateError(d, leaving) {
    for (const fn of gates) { const err = fn(d, leaving); if (err) return err; }
    if (leaving === 'pedido' && !d.description.trim()) return 'Para sair de Pedido, a demanda precisa de uma descrição do que foi pedido.';
    if (d.sector === 'producao' && leaving === 'cadastro' && d.needs_visit === null) return 'Para sair de Cadastro, marque se a demanda precisa de visita técnica.';
    return null;
  }

  function moveDemand(user, ref, to, reason = '') {
    const d = getDemand(ref);
    if (d.status !== 'open') bad(d.status === 'rejected' ? 'Esta demanda está em Não aprovados. Reabra antes de mover.' : 'Esta demanda já foi entregue.');
    const stages = stagesOf(d.sector);
    const from = stageIdx(d, d.stage);
    let target;
    if (to === 'next' || to === undefined) {
      target = from + 1;
      if (stages[target]?.id === 'visita' && d.needs_visit === 0) target += 1;
      if (target >= stages.length) { const err = gateError(d, d.stage); if (err) bad(err); return closeDemand(user, d); }
    } else if (to === 'prev') {
      target = from - 1;
      if (stages[target]?.id === 'visita' && d.needs_visit === 0) target -= 1;
      if (target < 0) bad('A demanda já está na primeira etapa');
    } else {
      target = stageIdx(d, to);
      if (target < 0) bad('Etapa inválida');
    }
    if (target === from) return d;
    reason = str(reason, 500);
    const back = target < from;
    if (back && !reason) bad('Para voltar de etapa, escreva o motivo.');
    if (!back) {
      for (let i = from; i < target; i++) {
        const err = gateError(d, stages[i].id);
        if (err) bad(err);
      }
      if (d.needs_visit === 1 && from < stageIdx(d, 'visita') && target > stageIdx(d, 'visita')) bad('Esta demanda precisa de visita técnica antes de seguir para o orçamento.');
      if (stages[target].id === 'visita' && d.needs_visit === 0) bad('A demanda está marcada como sem visita técnica. Altere isso na ficha se a visita for necessária.');
    }
    const t = now();
    db.prepare('UPDATE demands SET stage = ?, stage_since = ?, updated_at = ? WHERE id = ?').run(stages[target].id, t, t, d.id);
    log(d.id, user.id, 'moved', { from: d.stage, to: stages[target].id, back, reason });
    const out = getDemand(d.id);
    notify([d.owner_id, d.created_by], user.id, out, 'demand_moved', `${back ? 'voltou' : 'avançou'} a demanda ${label(d)} para ${stages[target].name}${reason ? `: ${reason}` : ''}`);
    changed(d.id);
    return out;
  }
  function closeDemand(user, d) {
    const t = now();
    db.prepare("UPDATE demands SET status = 'done', closed_at = ?, updated_at = ? WHERE id = ?").run(t, t, d.id);
    log(d.id, user.id, 'done', { stage: d.stage });
    notify([d.owner_id, d.created_by], user.id, d, 'demand_done', `concluiu a demanda ${label(d)}`);
    changed(d.id);
    return getDemand(d.id);
  }

  route('GET', '/api/esteira', ({ user }) => ({
    sectors: SECTORS, ufs: UFS, base_uf: baseUf(), alert_days: alertDays(), today: brToday(),
    clients: clients().map((c) => clientRow(c, user)),
    notes: db.prepare('SELECT * FROM mural_notes ORDER BY created_at DESC LIMIT 200').all(),
    ...Object.assign({}, ...cfgExtras.map((fn) => fn(user))),
  }));
  route('PATCH', '/api/esteira/settings', async ({ req, user }) => {
    if (!isAdmin(user)) throw new HttpError(403, 'Só um administrador altera as configurações da esteira');
    const b = await readJson(req);
    if (b.base_uf !== undefined) { if (!UFS.includes(b.base_uf)) bad('UF inválida'); setSetting('base_uf', b.base_uf); }
    if (b.alert_days !== undefined) { const n = Number(b.alert_days); if (!Number.isInteger(n) || n < 1 || n > 15) bad('Use de 1 a 15 dias'); setSetting('alert_days', n); }
    changed(null);
    return { base_uf: baseUf(), alert_days: alertDays() };
  });

  // status: open (padrão), rejected, done, all
  function listDemands(q = {}) {
    const where = [], args = [];
    const st = q.status || 'open';
    if (st !== 'all') { where.push('d.status = ?'); args.push(st); }
    if (q.sector && SECTORS[q.sector]) { where.push('d.sector = ?'); args.push(q.sector); }
    if (q.client_id) { where.push('d.client_id = ?'); args.push(q.client_id); }
    if (q.uf) { where.push('d.uf = ?'); args.push(String(q.uf).toUpperCase()); }
    if (q.owner_id) { where.push('d.owner_id = ?'); args.push(q.owner_id); }
    if (q.stage) { where.push('d.stage = ?'); args.push(q.stage); }
    if (q.q) { where.push("(d.title LIKE ? OR d.code LIKE ? OR d.description LIKE ? OR d.place LIKE ?)"); const like = `%${q.q}%`; args.push(like, like, like, like); }
    // concluídas: só os últimos 90 dias, para a lista não crescer sem fim
    if (st === 'done' || st === 'all') { where.push("(d.status != 'done' OR d.closed_at >= ?)"); args.push(new Date(Date.now() - 90 * 864e5).toISOString()); }
    const rows = db.prepare(`${SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY d.client_deadline, d.created_at LIMIT 2000`).all(...args);
    return hydrate(rows);
  }
  route('GET', '/api/demands', ({ url }) => listDemands(Object.fromEntries(url.searchParams)));
  route('POST', '/api/demands', async ({ req, user }) => createDemand(user, await readJson(req)));
  route('GET', '/api/demands/:id', ({ params, user }) => detail(params.id, user));

  route('PATCH', '/api/demands/:id', async ({ req, params, user }) => {
    const d = getDemand(params.id);
    const b = await readJson(req);
    const f = readFields(b, { partial: true });
    const uf = f.uf ?? d.uf;
    if (d.sector === 'producao' && uf !== baseUf() && (f.needs_visit === 0 || (f.uf && d.needs_visit === 0))) {
      if (f.needs_visit === 0) bad(`Fora de ${baseUf()} a visita técnica é obrigatória.`);
      f.needs_visit = 1;
    }
    const diff = {};
    for (const [k, v] of Object.entries(f)) if ((d[k] ?? null) !== (v ?? null)) diff[k] = { from: d[k] ?? null, to: v ?? null };
    // prazos por etapa: { deadlines: { orcamento: '2026-12-20', design: null } }
    const dls = [];
    if (b.deadlines && typeof b.deadlines === 'object') {
      for (const [stage, due] of Object.entries(b.deadlines)) {
        if (stageIdx(d, stage) < 0) bad('Etapa inválida');
        if (due !== null && due !== '' && !isDate(due)) bad('Prazo de etapa inválido');
        if ((d.deadlines[stage] || null) !== (due || null)) dls.push([stage, due || null]);
      }
    }
    if (!Object.keys(diff).length && !dls.length) return detail(d.id, user);
    tx(() => {
      const keys = Object.keys(diff);
      if (keys.length) db.prepare(`UPDATE demands SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...keys.map((k) => diff[k].to), now(), d.id);
      for (const [stage, due] of dls) {
        if (due) db.prepare('INSERT INTO demand_deadlines (demand_id, stage, due_date) VALUES (?, ?, ?) ON CONFLICT(demand_id, stage) DO UPDATE SET due_date = excluded.due_date').run(d.id, stage, due);
        else db.prepare('DELETE FROM demand_deadlines WHERE demand_id = ? AND stage = ?').run(d.id, stage);
        log(d.id, user.id, 'deadline', { stage, from: d.deadlines[stage] || null, to: due });
      }
      if (keys.length) {
        const shown = { ...diff };
        if (shown.client_id) shown.client_id = { from: d.client_name, to: db.prepare('SELECT name FROM clients WHERE id = ?').get(diff.client_id.to)?.name };
        if (shown.owner_id) shown.owner_id = Object.fromEntries(['from', 'to'].map((k) => [k, diff.owner_id[k] ? db.prepare('SELECT name FROM users WHERE id = ?').get(diff.owner_id[k])?.name : null]));
        if (shown.description) shown.description = { changed: true };
        log(d.id, user.id, 'fields', { changes: shown });
      }
    });
    const out = detail(d.id, user);
    if (diff.owner_id?.to) notify([diff.owner_id.to], user.id, out, 'demand_assigned', `colocou você como responsável pela demanda ${label(out)}`);
    changed(d.id);
    return out;
  });

  route('POST', '/api/demands/:id/move', async ({ req, params, user }) => {
    const b = await readJson(req);
    moveDemand(user, params.id, b.to, b.reason);
    return detail(params.id, user);
  });
  function rejectDemand(user, ref, reason) {
    const d = getDemand(ref);
    if (d.status !== 'open') bad('Esta demanda não está em andamento');
    if (!REJECT_FROM.includes(d.stage)) bad('Só um orçamento (etapas Orçamento ou Aprovação do cliente) pode ir para Não aprovados.');
    reason = str(reason, 500) || bad('Escreva o motivo da recusa.');
    const t = now();
    db.prepare("UPDATE demands SET status = 'rejected', reject_reason = ?, closed_at = ?, updated_at = ? WHERE id = ?").run(reason, t, t, d.id);
    log(d.id, user.id, 'rejected', { stage: d.stage, reason });
    notify([d.owner_id, d.created_by], user.id, d, 'demand_rejected', `moveu a demanda ${label(d)} para Não aprovados: ${reason}`);
    changed(d.id);
    return getDemand(d.id);
  }
  function reopenDemand(user, ref) {
    const d = getDemand(ref);
    if (d.status === 'open') return d;
    const stage = d.status === 'rejected' ? (stageIdx(d, 'orcamento') >= 0 ? 'orcamento' : d.stage) : d.stage;
    const t = now();
    db.prepare("UPDATE demands SET status = 'open', stage = ?, stage_since = ?, reject_reason = NULL, closed_at = NULL, updated_at = ? WHERE id = ?").run(stage, t, t, d.id);
    log(d.id, user.id, 'reopened', { from: d.status, stage });
    changed(d.id);
    return getDemand(d.id);
  }
  route('POST', '/api/demands/:id/reject', async ({ req, params, user }) => { rejectDemand(user, params.id, (await readJson(req)).reason); return detail(params.id, user); });
  route('POST', '/api/demands/:id/reopen', ({ params, user }) => { reopenDemand(user, params.id); return detail(params.id, user); });
  route('POST', '/api/demands/:id/notes', async ({ req, params, user }) => {
    const d = getDemand(params.id);
    const text = str((await readJson(req)).text, 2000) || bad('Escreva a anotação');
    log(d.id, user.id, 'note', { text });
    db.prepare('UPDATE demands SET updated_at = ? WHERE id = ?').run(now(), d.id);
    notify([d.owner_id], user.id, d, 'demand_note', `anotou na demanda ${label(d)}: ${text.slice(0, 120)}`);
    changed(d.id);
    return detail(d.id, user);
  });
  // Exclusão é restrita: só administrador, e o histórico some junto. O normal é concluir ou mandar para Não aprovados.
  route('DELETE', '/api/demands/:id', ({ params, user }) => {
    if (!isAdmin(user)) throw new HttpError(403, 'Só um administrador exclui demandas');
    const d = getDemand(params.id);
    tx(() => {
      for (const fn of cleanups) fn(d.id);
      for (const t of ['demand_deadlines', 'demand_events', 'demand_alerts']) db.prepare(`DELETE FROM ${t} WHERE demand_id = ?`).run(d.id);
      db.prepare('DELETE FROM notifications WHERE demand_id = ?').run(d.id);
      db.prepare('DELETE FROM demands WHERE id = ?').run(d.id);
    });
    console.warn(`[esteira] demanda ${d.code} excluída por ${user.email}`);
    changed(null);
    return { ok: true };
  });

  // ---------- mural: notas do time ----------
  route('POST', '/api/mural/notes', async ({ req, user }) => {
    const b = await readJson(req);
    const body = str(b.body, 1000) || bad('Escreva o recado');
    const clientId = b.client_id && db.prepare('SELECT 1 FROM clients WHERE id = ?').get(b.client_id) ? b.client_id : null;
    const id = uid();
    db.prepare('INSERT INTO mural_notes (id, client_id, body, user_id, created_at) VALUES (?, ?, ?, ?, ?)').run(id, clientId, body, user.id, now());
    changed(null);
    return db.prepare('SELECT * FROM mural_notes WHERE id = ?').get(id);
  });
  route('DELETE', '/api/mural/notes/:id', ({ params, user }) => {
    const n = db.prepare('SELECT * FROM mural_notes WHERE id = ?').get(params.id) || missing('Recado não encontrado');
    if (n.user_id !== user.id && !isAdmin(user)) throw new HttpError(403, 'Só quem escreveu o recado (ou um administrador) pode apagar');
    db.prepare('DELETE FROM mural_notes WHERE id = ?').run(n.id);
    changed(null);
    return { ok: true };
  });

  // ---------- avisos de prazo: N dias antes, no dia e no atraso ----------
  function runAlerts() {
    const today = brToday(), n = alertDays(), soon = addDays(today, n);
    const mark = db.prepare('INSERT OR IGNORE INTO demand_alerts (demand_id, ref, kind, due_date) VALUES (?, ?, ?, ?)');
    let sent = 0;
    for (const d of listDemands({ status: 'open' })) {
      const checks = [[d.stage, d.stage_due, `a etapa ${stageName(d)}`], ['cliente', d.client_deadline, 'o prazo do cliente']];
      for (const [ref, due, what] of checks) {
        if (!due) continue;
        const kind = due < today ? 'late' : due === today ? 'd0' : due <= soon ? 'soon' : null;
        if (!kind) continue;
        if (!mark.run(d.id, ref, kind, due).changes) continue;
        const text = kind === 'late' ? `Atrasada: ${what} da demanda ${label(d)} venceu em ${brDate(due)}`
          : kind === 'd0' ? `Vence hoje: ${what} da demanda ${label(d)}`
            : `Faltam ${Math.round((Date.parse(due) - Date.parse(today)) / 864e5)} dia(s) para ${what} da demanda ${label(d)} (${brDate(due)})`;
        notify([d.owner_id || d.created_by], null, d, 'demand_deadline', text);
        sent++;
      }
    }
    return sent;
  }
  setTimeout(() => { try { runAlerts(); } catch (e) { console.error('[esteira] avisos', e); } }, 5000).unref();
  setInterval(() => { try { runAlerts(); } catch (e) { console.error('[esteira] avisos', e); } }, 30 * 60_000).unref();

  // ---------- ferramentas para o Muse (REST /api/v1 e MCP) ----------
  const url = (ctx, d) => `${publicUrl(ctx.req)}/#/esteira?demanda=${d.id}`;
  const parseDate = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const s = flat(v);
    if (s === 'hoje') return brToday();
    if (s === 'amanha') return addDays(brToday(), 1);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const m = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?$/.exec(s);
    if (m) {
      const today = brToday();
      let y = m[3] ? Number(m[3].length === 2 ? '20' + m[3] : m[3]) : Number(today.slice(0, 4));
      const mk = (yy) => `${yy}-${String(m[2]).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
      if (!m[3] && mk(y) < addDays(today, -60)) y += 1;
      return mk(y);
    }
    bad(`Não entendi a data "${v}". Use AAAA-MM-DD ou DD/MM.`);
    return null;
  };
  function findUser(ref, me) {
    const f = flat(ref);
    if (!f) return null;
    if (['eu', 'me', 'mim'].includes(f)) return me;
    const all = db.prepare('SELECT id, name, email FROM users WHERE active = 1').all();
    return all.find((u) => u.id === ref || flat(u.email) === f || flat(u.name) === f)
      || ((m) => (m.length === 1 ? m[0] : null))(all.filter((u) => flat(u.name).split(/\s+/)[0] === f || flat(u.name).includes(f)))
      || bad(`Não encontrei a pessoa "${ref}". Use listar_pessoas.`);
  }
  const brief = (ctx, d) => ({ id: d.id, code: d.code, title: d.title, client: d.client_name, sector: SECTORS[d.sector].name, uf: d.uf, city: d.city, place: d.place,
    stage: stageName(d), stage_due: d.stage_due, client_deadline: d.client_deadline, execution_date: d.execution_date, status: { open: 'em andamento', rejected: 'não aprovado', done: 'entregue' }[d.status],
    owner: d.owner_id ? db.prepare('SELECT name FROM users WHERE id = ?').get(d.owner_id)?.name : null, late: d.status === 'open' && [d.stage_due, d.client_deadline].some((x) => x && x < brToday()), url: url(ctx, d) });

  const tools = [
    { name: 'criar_demanda', title: 'Criar demanda na esteira', rest: ['POST', '/api/v1/demands'],
      description: 'Cria uma demanda da esteira MK9 360 (Produção, Ações ou Manutenção) a partir do pedido do cliente. Sem cliente, UF, prazo do cliente e descrição do pedido a demanda não é criada: a resposta diz o que falta, e você deve perguntar à pessoa. Devolve o código da demanda e o link.',
      inputSchema: { type: 'object', additionalProperties: false, required: ['title'], properties: {
        title: { type: 'string', description: 'O que é o pedido, em uma linha. Ex.: "Adesivo de vidro para 2 lojas"' },
        client: { type: 'string', description: 'Nome do cliente. Veja listar_clientes.' },
        new_client: { type: 'boolean', description: 'true para cadastrar o cliente se ele ainda não existir. Confirme com a pessoa antes.' },
        sector: { type: 'string', enum: ['producao', 'acoes', 'manutencao'], description: 'Padrão: producao' },
        requester: { type: 'string', description: 'Quem pediu, do lado do cliente' },
        description: { type: 'string', description: 'O pedido completo, como o cliente escreveu' },
        quantity: { type: 'string' }, uf: { type: 'string', description: 'Sigla do estado, ex.: DF' }, city: { type: 'string' }, place: { type: 'string', description: 'Loja ou local' },
        client_deadline: { type: 'string', description: 'Prazo que o cliente pediu. AAAA-MM-DD, DD/MM, "hoje" ou "amanhã".' },
        execution_date: { type: 'string', description: 'Data da execução ou da ação, se já souber' },
        has_art: { type: 'boolean', description: 'O cliente já tem a arte?' }, owner: { type: 'string', description: 'Responsável (nome ou e-mail). Padrão: a pessoa dona do token.' },
      } },
      run(ctx, a) {
        const lack = [];
        const client = a.client ? findClient(a.client) : null;
        if (!a.client) lack.push('cliente');
        else if (!client && !a.new_client) bad(`Não encontrei o cliente "${a.client}". Clientes cadastrados: ${clients().filter((c) => c.active).map((c) => c.name).join(', ') || 'nenhum'}. Se for cliente novo, confirme com a pessoa e envie new_client: true.`);
        if (!a.uf || !UFS.includes(String(a.uf).toUpperCase().trim())) lack.push('UF (sigla do estado)');
        const deadline = parseDate(a.client_deadline);
        if (!deadline) lack.push('prazo do cliente');
        if (!str(a.description, 8000)) lack.push('descrição do pedido');
        if (lack.length) bad(`Faltam dados para criar a demanda: ${lack.join(', ')}. Pergunte à pessoa e chame de novo.`);
        const c = client || createClient(a.client);
        const owner = a.owner ? findUser(a.owner, ctx.user) : ctx.user;
        const d = createDemand(ctx.user, { ...a, client_id: c.id, uf: String(a.uf).toUpperCase().trim(), client_deadline: deadline, execution_date: parseDate(a.execution_date), owner_id: owner.id, code: undefined, stage: undefined }, 'agente');
        return { ...brief(ctx, d), message: `Demanda ${d.code} criada na etapa ${stageName(d)}.` };
      } },
    { name: 'listar_demandas', title: 'Listar demandas da esteira', readOnly: true, rest: ['GET', '/api/v1/demands'],
      description: 'Demandas da esteira, ordenadas pelo prazo do cliente. Filtre por cliente, UF, etapa, responsável, atraso ou texto (título, código).',
      inputSchema: { type: 'object', additionalProperties: false, properties: {
        client: { type: 'string' }, uf: { type: 'string' }, stage: { type: 'string', description: 'Nome da etapa, ex.: "Orçamento"' }, owner: { type: 'string' }, mine: { type: 'boolean' },
        q: { type: 'string' }, late: { type: 'boolean', description: 'Só as atrasadas' }, status: { type: 'string', enum: ['open', 'rejected', 'done', 'all'], description: 'Padrão: open (em andamento)' },
        sector: { type: 'string', enum: ['producao', 'acoes', 'manutencao'] }, limit: { type: 'integer', minimum: 1, maximum: 200 },
      } },
      run(ctx, a) {
        const q = { status: a.status, sector: a.sector, q: a.q, uf: a.uf };
        if (a.client) q.client_id = (findClient(a.client) || bad(`Não encontrei o cliente "${a.client}".`)).id;
        if (a.mine === true || a.mine === 'true') q.owner_id = ctx.user.id; else if (a.owner) q.owner_id = findUser(a.owner, ctx.user).id;
        let rows = listDemands(q);
        if (a.stage) { const f = flat(a.stage); rows = rows.filter((d) => flat(stageName(d)).includes(f) || d.stage === f); }
        let out = rows.map((d) => brief(ctx, d));
        if (a.late === true || a.late === 'true') out = out.filter((d) => d.late);
        return out.slice(0, Math.min(Number(a.limit) || 50, 200));
      } },
    { name: 'ver_demanda', title: 'Ver demanda', readOnly: true, rest: ['GET', '/api/v1/demands/:id'],
      description: 'Ficha de uma demanda pelo código (ex.: 261217001) ou id: dados, prazos por etapa e histórico recente.',
      inputSchema: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string', description: 'Código ou id da demanda' } } },
      run(ctx, a) {
        const d = detail(a.id);
        return { ...brief(ctx, d), requester: d.requester, description: d.description, quantity: d.quantity, needs_visit: d.needs_visit === null ? null : !!d.needs_visit,
          deadlines: Object.fromEntries(Object.entries(d.deadlines).map(([k, v]) => [stageName(d, k), v])), stages: stagesOf(d.sector).map((s) => s.name),
          history: d.events.slice(0, 15).map((e) => ({ when: e.created_at, type: e.type, ...e.data })) };
      } },
    { name: 'mover_demanda', title: 'Mover demanda de etapa', rest: ['POST', '/api/v1/demands/:id/move'],
      description: 'Avança a demanda para a próxima etapa (to: "next"), volta uma etapa (to: "prev", exige reason) ou leva para uma etapa pelo nome. Na última etapa, "next" conclui a demanda.',
      inputSchema: { type: 'object', additionalProperties: false, required: ['id'], properties: {
        id: { type: 'string', description: 'Código ou id da demanda' }, to: { type: 'string', description: '"next" (padrão), "prev" ou o nome da etapa' }, reason: { type: 'string', description: 'Motivo. Obrigatório para voltar.' } } },
      run(ctx, a) {
        const d = getDemand(a.id);
        let to = a.to || 'next';
        if (!['next', 'prev'].includes(to)) {
          const f = flat(to);
          to = stagesOf(d.sector).find((s) => s.id === f || flat(s.name) === f)?.id || stagesOf(d.sector).find((s) => flat(s.name).includes(f))?.id || bad(`Etapa "${a.to}" não existe. Etapas: ${stagesOf(d.sector).map((s) => s.name).join(', ')}.`);
        }
        return brief(ctx, moveDemand(ctx.user, d.id, to, a.reason));
      } },
    { name: 'anotar_demanda', title: 'Anotar na demanda', rest: ['POST', '/api/v1/demands/:id/notes'],
      description: 'Registra uma anotação no histórico da demanda (andamento, combinado com o cliente ou com fornecedor). Aparece no Mural.',
      inputSchema: { type: 'object', additionalProperties: false, required: ['id', 'text'], properties: { id: { type: 'string' }, text: { type: 'string' } } },
      run(ctx, a) {
        const d = getDemand(a.id);
        const text = str(a.text, 2000) || bad('Escreva a anotação');
        log(d.id, ctx.user.id, 'note', { text });
        db.prepare('UPDATE demands SET updated_at = ? WHERE id = ?').run(now(), d.id);
        changed(d.id);
        return { ok: true, ...brief(ctx, d) };
      } },
    { name: 'pauta_do_dia', title: 'Pauta do dia da esteira', readOnly: true, rest: ['GET', '/api/v1/demands-today'],
      description: 'O que vence ou acontece hoje na esteira e o que está atrasado, por UF. Substitui a pauta montada à mão. mine: true mostra só as demandas da pessoa.',
      inputSchema: { type: 'object', additionalProperties: false, properties: { mine: { type: 'boolean' }, uf: { type: 'string' } } },
      run(ctx, a) {
        const today = brToday();
        let rows = listDemands({ status: 'open', uf: a.uf });
        if (a.mine === true || a.mine === 'true') rows = rows.filter((d) => d.owner_id === ctx.user.id);
        const pick = (fn) => rows.filter(fn).map((d) => brief(ctx, d));
        return { date: today,
          executing_today: pick((d) => d.execution_date === today),
          due_today: pick((d) => d.stage_due === today || d.client_deadline === today),
          late: pick((d) => (d.stage_due && d.stage_due < today) || d.client_deadline < today),
          open_total: rows.length };
      } },
    { name: 'listar_clientes', title: 'Listar clientes', readOnly: true, rest: ['GET', '/api/v1/clients'],
      description: 'Clientes cadastrados na esteira.', inputSchema: { type: 'object', additionalProperties: false, properties: {} },
      run: () => clients().filter((c) => c.active).map((c) => ({ id: c.id, name: c.name })) },
  ];

  const core = { gates, detailExtras, cfgExtras, cleanups, onLog, onAccepted: [], getDemand, detail, log, notify, changed, setting, setSetting, isAdmin, tx, moveDemand, stageName, stageIdx, label, str, bad, isDate, brToday, addDays, brDate };
  return { tools, runAlerts, core };
}
