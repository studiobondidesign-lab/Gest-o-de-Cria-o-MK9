// Ações 360 (Fase 5 da esteira): briefing da ação, direcionamento em subtarefas, promotoras, escala e diárias,
// checklist de evidências por tipo de ação e caixa da ação.
// Dados de promotoras são pessoais: telefone e cadastro só aparecem para a direção e para o time de Ações definido por ela.

const SCHEMA = `
CREATE TABLE IF NOT EXISTS promoters (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, city TEXT NOT NULL DEFAULT '', uf TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1, created_by TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS action_briefs (
  demand_id TEXT PRIMARY KEY, type TEXT NOT NULL DEFAULT '', date_from TEXT, date_to TEXT, time_from TEXT NOT NULL DEFAULT '', time_to TEXT NOT NULL DEFAULT '',
  people INTEGER NOT NULL DEFAULT 1, materials TEXT NOT NULL DEFAULT '', supplies TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS action_tasks (
  id TEXT PRIMARY KEY, demand_id TEXT NOT NULL, team TEXT NOT NULL, title TEXT NOT NULL, owner_id TEXT, due_date TEXT, done INTEGER NOT NULL DEFAULT 0, done_at TEXT, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_action_tasks ON action_tasks(demand_id);
CREATE TABLE IF NOT EXISTS action_shifts (
  id TEXT PRIMARY KEY, demand_id TEXT NOT NULL, promoter_id TEXT NOT NULL, date TEXT NOT NULL, value REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'escalada',
  pay_status TEXT NOT NULL DEFAULT 'pendente', pay_date TEXT, paid_at TEXT, note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_action_shifts ON action_shifts(demand_id);
CREATE INDEX IF NOT EXISTS idx_action_shifts_date ON action_shifts(date);
CREATE TABLE IF NOT EXISTS action_evidence (
  demand_id TEXT NOT NULL, key TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '', done_by TEXT, done_at TEXT, PRIMARY KEY (demand_id, key)
);
CREATE TABLE IF NOT EXISTS action_cash (
  id TEXT PRIMARY KEY, demand_id TEXT NOT NULL, kind TEXT NOT NULL, description TEXT NOT NULL, value REAL NOT NULL, who TEXT NOT NULL DEFAULT '',
  file_id TEXT, settled INTEGER NOT NULL DEFAULT 0, created_by TEXT, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_action_cash ON action_cash(demand_id);
CREATE TABLE IF NOT EXISTS action_alerts (demand_id TEXT NOT NULL, kind TEXT NOT NULL, date TEXT NOT NULL, PRIMARY KEY (demand_id, kind, date));
`;
const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
export const ACTION_TYPES = { degustacao: 'Degustação', abordagem: 'Abordagem', troca_brinde: 'Troca de brinde', recepcao: 'Recepção', diversas: 'Diversas' };
export const TEAMS = { eventos: 'Eventos', logistica: 'Logística' };
export const SHIFT_STATUS = { escalada: 'Escalada', confirmada: 'Confirmada', realizada: 'Realizada', faltou: 'Faltou' };
export const CASH_KINDS = { adiantamento: 'Adiantamento', reembolso: 'Reembolso' };
// O que cada tipo de ação precisa provar. Foto no PDV e localização valem para todas.
const EVIDENCE = [
  { key: 'foto_pdv', label: 'Foto da promotora posicionada no PDV', types: null },
  { key: 'localizacao', label: 'Localização em tempo real enviada', types: null },
  { key: 'nota_venda', label: 'Nota de venda que dá direito ao brinde', types: ['troca_brinde'] },
  { key: 'interacao', label: 'Registro de interação com o público', types: ['degustacao'] },
];

export function setupAcoes({ db, route, core, quote, now, uid, HttpError, readJson }) {
  db.exec(SCHEMA);
  const { getDemand, log, notify, changed, setting, setSetting, isAdmin, label, str, bad, isDate, brToday, addDays } = core;
  const missing = (m) => { throw new HttpError(404, m); };
  const forbid = (m) => { throw new HttpError(403, m); };
  const money = (v, what) => {
    if (v === undefined || v === null || v === '') return 0;
    const n = typeof v === 'number' ? v : Number(String(v).replace(/\s|R\$/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'));
    if (!Number.isFinite(n) || n < 0 || n > 1e8) bad(`${what}: valor inválido`);
    return r2(n);
  };
  const dateOrNull = (v, what) => { if (v === null || v === undefined || v === '') return null; if (!isDate(v)) bad(`${what}: data inválida`); return v; };
  const time = (v) => (/^\d{2}:\d{2}$/.test(v || '') ? v : '');
  const acao = (id) => { const d = getDemand(id); if (d.sector !== 'acoes') bad('Esta demanda não é do setor de Ações.'); return d; };
  const out = (demandId, user) => { changed(demandId); return core.detail(demandId, user); };
  const touch = (demandId) => db.prepare('UPDATE demands SET updated_at = ? WHERE id = ?').run(now(), demandId);
  const userOk = (id) => (id && db.prepare('SELECT 1 FROM users WHERE id = ?').get(id) ? id : null);

  // ---------- quem vê dados de promotoras ----------
  const team = () => { try { return JSON.parse(setting('acoes_team', '[]')); } catch { return []; } };
  // Enquanto a direção não define o time, todos os usuários têm acesso (para o sistema já nascer utilizável)
  const canPeople = (u) => isAdmin(u) || !team().length || team().includes(u.id);
  route('PATCH', '/api/esteira/acoes-rules', async ({ req, user }) => {
    if (!isAdmin(user)) forbid('Só a direção altera estas regras');
    const b = await readJson(req);
    if (!Array.isArray(b.team)) bad('Lista inválida');
    setSetting('acoes_team', JSON.stringify(b.team.filter((id) => db.prepare('SELECT 1 FROM users WHERE id = ? AND active = 1').get(id))));
    changed(null);
    return { team: team() };
  });

  // ---------- promotoras ----------
  const promoterOf = (id) => db.prepare('SELECT * FROM promoters WHERE id = ?').get(id) || missing('Promotora não encontrada');
  function promoterByName(name, user, d) {
    const n = str(name, 120);
    if (!n) return null;
    const found = db.prepare('SELECT id FROM promoters WHERE lower(name) = lower(?)').get(n);
    if (found) return found.id;
    const id = uid();
    db.prepare('INSERT INTO promoters (id, name, city, uf, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, n, d?.city || '', d?.uf || '', user.id, now());
    return id;
  }
  const promoterRows = () => {
    const st = new Map(db.prepare(`SELECT promoter_id p, COUNT(*) n, MAX(date) last, SUM(CASE WHEN status = 'faltou' THEN 1 ELSE 0 END) missed,
      SUM(CASE WHEN pay_status = 'pendente' AND status != 'faltou' THEN value ELSE 0 END) pending FROM action_shifts GROUP BY promoter_id`).all().map((r) => [r.p, r]));
    return db.prepare('SELECT * FROM promoters ORDER BY active DESC, name COLLATE NOCASE').all().map((p) => ({ ...p, shifts: st.get(p.id)?.n || 0, last_shift: st.get(p.id)?.last || null, missed: st.get(p.id)?.missed || 0, pending: r2(st.get(p.id)?.pending || 0) }));
  };
  const needPeople = (user) => { if (!canPeople(user)) forbid('O cadastro de promotoras é restrito ao time de Ações.'); };
  route('GET', '/api/promoters', ({ user }) => { needPeople(user); return promoterRows(); });
  const promoterBody = (b, cur = {}) => ({
    name: b.name !== undefined ? (str(b.name, 120) || bad('Informe o nome')) : cur.name, city: b.city !== undefined ? str(b.city, 80) : cur.city || '',
    uf: b.uf !== undefined ? (/^[A-Za-z]{2}$/.test(b.uf) ? b.uf.toUpperCase() : '') : cur.uf || '', phone: b.phone !== undefined ? str(b.phone, 40) : cur.phone || '',
    notes: b.notes !== undefined ? str(b.notes, 1000) : cur.notes || '',
  });
  route('POST', '/api/promoters', async ({ req, user }) => {
    needPeople(user);
    const v = promoterBody(await readJson(req));
    if (!v.name) bad('Informe o nome');
    if (db.prepare('SELECT 1 FROM promoters WHERE lower(name) = lower(?)').get(v.name)) bad('Já existe uma promotora com este nome');
    const id = uid();
    db.prepare('INSERT INTO promoters (id, name, city, uf, phone, notes, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, v.name, v.city, v.uf, v.phone, v.notes, user.id, now());
    return promoterRows().find((p) => p.id === id);
  });
  route('PATCH', '/api/promoters/:id', async ({ req, params, user }) => {
    needPeople(user);
    const p = promoterOf(params.id);
    const b = await readJson(req);
    const v = promoterBody(b, p);
    if (db.prepare('SELECT 1 FROM promoters WHERE lower(name) = lower(?) AND id != ?').get(v.name, p.id)) bad('Já existe uma promotora com este nome');
    let active = p.active;
    if (b.active !== undefined && !!b.active !== !!p.active) { if (!isAdmin(user)) forbid('Só um administrador desativa ou reativa uma promotora'); active = b.active ? 1 : 0; }
    db.prepare('UPDATE promoters SET name = ?, city = ?, uf = ?, phone = ?, notes = ?, active = ? WHERE id = ?').run(v.name, v.city, v.uf, v.phone, v.notes, active, p.id);
    return promoterRows().find((x) => x.id === p.id);
  });

  // ---------- dados da ação na ficha ----------
  const briefOf = (demandId) => db.prepare('SELECT * FROM action_briefs WHERE demand_id = ?').get(demandId) || { demand_id: demandId, type: '', date_from: null, date_to: null, time_from: '', time_to: '', people: 1, materials: '', supplies: '', notes: '' };
  const tasksOf = (demandId) => db.prepare('SELECT * FROM action_tasks WHERE demand_id = ? ORDER BY team, created_at').all(demandId);
  const shiftsOf = (demandId) => db.prepare(`SELECT s.*, p.name promoter, p.phone, p.city promoter_city FROM action_shifts s JOIN promoters p ON p.id = s.promoter_id WHERE s.demand_id = ? ORDER BY s.date, p.name COLLATE NOCASE`).all(demandId);
  const cashOf = (demandId) => db.prepare('SELECT * FROM action_cash WHERE demand_id = ? ORDER BY created_at').all(demandId);
  const evidenceOf = (d) => {
    const type = briefOf(d.id).type;
    const rows = new Map(db.prepare('SELECT * FROM action_evidence WHERE demand_id = ?').all(d.id).map((r) => [r.key, r]));
    return EVIDENCE.filter((e) => !e.types || e.types.includes(type)).map((e) => ({ key: e.key, label: e.label, done: !!rows.get(e.key)?.done, note: rows.get(e.key)?.note || '', done_by: rows.get(e.key)?.done_by || null, done_at: rows.get(e.key)?.done_at || null }));
  };
  const firstName = (n) => String(n || '').trim().split(/\s+/)[0];

  core.detailExtras.push((d, user) => {
    if (!user || d.sector !== 'acoes') return {};
    const people = canPeople(user), shifts = shiftsOf(d.id), cash = cashOf(d.id);
    const worked = shifts.filter((s) => s.status !== 'faltou');
    return { acao: { brief: briefOf(d.id), tasks: tasksOf(d.id), evidence: evidenceOf(d), cash, can_people: people,
      // quem não é do time de Ações vê só o primeiro nome, sem telefone nem valores
      shifts: shifts.map((s) => (people ? s : { id: s.id, date: s.date, status: s.status, promoter: firstName(s.promoter) })),
      totals: people ? { shifts: r2(worked.reduce((t, s) => t + s.value, 0)), shifts_pending: r2(worked.filter((s) => s.pay_status === 'pendente').reduce((t, s) => t + s.value, 0)),
        cash: r2(cash.reduce((t, c) => t + c.value, 0)), cash_open: r2(cash.filter((c) => !c.settled).reduce((t, c) => t + c.value, 0)) } : null } };
  });
  core.cfgExtras.push((user) => ({ acoes: { types: ACTION_TYPES, teams: TEAMS, shift_status: SHIFT_STATUS, cash_kinds: CASH_KINDS, can_people: canPeople(user), ...(isAdmin(user) ? { team: team() } : {}),
    promoters: canPeople(user) ? db.prepare('SELECT id, name, city, uf FROM promoters WHERE active = 1 ORDER BY name COLLATE NOCASE').all() : [] } }));

  // Travas das etapas de Ações
  core.gates.push((d, leaving) => {
    if (d.sector !== 'acoes' || !quote.rules().enforce_gates) return null;
    if (leaving === 'pedido') {
      const b = briefOf(d.id), miss = [!b.type && 'o tipo de ação', !b.date_from && 'a data', !b.time_from && 'o horário', !d.place && 'a loja ou local'].filter(Boolean);
      return miss.length ? `Para sair de Pedido, preencha no briefing da ação: ${miss.join(', ')}.` : null;
    }
    if (leaving === 'direcionamento') {
      const ts = tasksOf(d.id), miss = Object.keys(TEAMS).filter((t) => !ts.some((x) => x.team === t && x.owner_id));
      return miss.length ? `Para sair do direcionamento, crie a subtarefa com responsável para: ${miss.map((t) => TEAMS[t]).join(' e ')}.` : null;
    }
    if (leaving === 'selecao') return shiftsOf(d.id).length ? null : 'Para sair de Seleção, coloque ao menos uma promotora na escala.';
    if (leaving === 'ativacao') {
      const open = evidenceOf(d).filter((e) => !e.done);
      return open.length ? `A ação só fecha com as evidências completas. Falta: ${open.map((e) => e.label.toLowerCase()).join('; ')}.` : null;
    }
    return null;
  });

  route('PATCH', '/api/demands/:id/brief', async ({ req, params, user }) => {
    const d = acao(params.id);
    const b = await readJson(req), cur = briefOf(d.id);
    const v = {
      type: b.type !== undefined ? (ACTION_TYPES[b.type] ? b.type : '') : cur.type,
      date_from: b.date_from !== undefined ? dateOrNull(b.date_from, 'Data inicial') : cur.date_from, date_to: b.date_to !== undefined ? dateOrNull(b.date_to, 'Data final') : cur.date_to,
      time_from: b.time_from !== undefined ? time(b.time_from) : cur.time_from, time_to: b.time_to !== undefined ? time(b.time_to) : cur.time_to,
      people: b.people !== undefined ? Math.min(Math.max(parseInt(b.people, 10) || 1, 1), 500) : cur.people,
      materials: b.materials !== undefined ? str(b.materials, 1000) : cur.materials, supplies: b.supplies !== undefined ? str(b.supplies, 1000) : cur.supplies, notes: b.notes !== undefined ? str(b.notes, 2000) : cur.notes,
    };
    if (v.date_from && v.date_to && v.date_to < v.date_from) bad('A data final não pode ser antes da inicial.');
    db.prepare(`INSERT INTO action_briefs (demand_id, type, date_from, date_to, time_from, time_to, people, materials, supplies, notes, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(demand_id) DO UPDATE SET type = excluded.type, date_from = excluded.date_from, date_to = excluded.date_to, time_from = excluded.time_from, time_to = excluded.time_to,
      people = excluded.people, materials = excluded.materials, supplies = excluded.supplies, notes = excluded.notes, updated_at = excluded.updated_at`)
      .run(d.id, v.type, v.date_from, v.date_to, v.time_from, v.time_to, v.people, v.materials, v.supplies, v.notes, now());
    // a data da ação é a data de execução da demanda (aparece no calendário e na visão do dia)
    if (v.date_from && v.date_from !== d.execution_date) db.prepare('UPDATE demands SET execution_date = ? WHERE id = ?').run(v.date_from, d.id);
    log(d.id, user.id, 'brief', {});
    touch(d.id);
    return out(d.id, user);
  });

  // ---------- direcionamento: subtarefas por time ----------
  const taskOf = (id) => db.prepare('SELECT * FROM action_tasks WHERE id = ?').get(id) || missing('Subtarefa não encontrada');
  route('POST', '/api/demands/:id/action-tasks', async ({ req, params, user }) => {
    const d = acao(params.id);
    const b = await readJson(req);
    const teamId = TEAMS[b.team] ? b.team : bad('Escolha o time');
    const title = str(b.title, 200) || bad('Descreva a subtarefa');
    const owner = userOk(b.owner_id);
    db.prepare('INSERT INTO action_tasks (id, demand_id, team, title, owner_id, due_date, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(uid(), d.id, teamId, title, owner, dateOrNull(b.due_date, 'Prazo'), now());
    log(d.id, user.id, 'action_task', { team: teamId, title });
    if (owner) notify([owner], user.id, d, 'action_task', `direcionou para você (${TEAMS[teamId]}): ${title}, demanda ${label(d)}`);
    touch(d.id);
    return out(d.id, user);
  });
  route('PATCH', '/api/action-tasks/:id', async ({ req, params, user }) => {
    const t = taskOf(params.id);
    const d = getDemand(t.demand_id);
    const b = await readJson(req);
    if (b.title !== undefined) db.prepare('UPDATE action_tasks SET title = ? WHERE id = ?').run(str(b.title, 200) || bad('Descreva a subtarefa'), t.id);
    if (b.due_date !== undefined) db.prepare('UPDATE action_tasks SET due_date = ? WHERE id = ?').run(dateOrNull(b.due_date, 'Prazo'), t.id);
    if (b.owner_id !== undefined) {
      const owner = userOk(b.owner_id);
      db.prepare('UPDATE action_tasks SET owner_id = ? WHERE id = ?').run(owner, t.id);
      if (owner && owner !== t.owner_id) notify([owner], user.id, d, 'action_task', `direcionou para você (${TEAMS[t.team]}): ${t.title}, demanda ${label(d)}`);
    }
    if (b.done !== undefined && !!b.done !== !!t.done) {
      db.prepare('UPDATE action_tasks SET done = ?, done_at = ? WHERE id = ?').run(b.done ? 1 : 0, b.done ? now() : null, t.id);
      log(d.id, user.id, 'action_task_done', { title: t.title, done: !!b.done });
    }
    return out(d.id, user);
  });
  route('DELETE', '/api/action-tasks/:id', ({ params, user }) => {
    const t = taskOf(params.id);
    db.prepare('DELETE FROM action_tasks WHERE id = ?').run(t.id);
    return out(t.demand_id, user);
  });

  // ---------- escala e diárias ----------
  const shiftOf = (id) => db.prepare('SELECT * FROM action_shifts WHERE id = ?').get(id) || missing('Diária não encontrada');
  route('POST', '/api/demands/:id/shifts', async ({ req, params, user }) => {
    needPeople(user);
    const d = acao(params.id);
    const b = await readJson(req);
    const pid = promoterByName(b.promoter, user, d) || bad('Informe a promotora');
    const brief = briefOf(d.id);
    // Sem datas informadas, escala a promotora em todos os dias da ação
    let dates = Array.isArray(b.dates) ? b.dates.filter(isDate) : isDate(b.date) ? [b.date] : [];
    if (!dates.length && brief.date_from) { for (let x = brief.date_from, n = 0; x <= (brief.date_to || brief.date_from) && n < 62; x = addDays(x, 1), n++) dates.push(x); }
    if (!dates.length) bad('Informe a data da diária (ou preencha as datas no briefing da ação).');
    const value = money(b.value, 'Valor da diária');
    let added = 0;
    for (const date of dates) {
      if (db.prepare('SELECT 1 FROM action_shifts WHERE demand_id = ? AND promoter_id = ? AND date = ?').get(d.id, pid, date)) continue;
      db.prepare('INSERT INTO action_shifts (id, demand_id, promoter_id, date, value, pay_date, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(uid(), d.id, pid, date, value, dateOrNull(b.pay_date, 'Data de pagamento'), now());
      added++;
    }
    if (!added) bad('Esta promotora já está na escala nestas datas.');
    log(d.id, user.id, 'shift_added', { name: firstName(promoterOf(pid).name), days: added });
    touch(d.id);
    return out(d.id, user);
  });
  route('PATCH', '/api/shifts/:id', async ({ req, params, user }) => {
    needPeople(user);
    const s = shiftOf(params.id);
    const b = await readJson(req);
    const set = (col, val) => db.prepare(`UPDATE action_shifts SET ${col} = ? WHERE id = ?`).run(val, s.id);
    if (b.value !== undefined) set('value', money(b.value, 'Valor da diária'));
    if (b.pay_date !== undefined) set('pay_date', dateOrNull(b.pay_date, 'Data de pagamento'));
    if (b.note !== undefined) set('note', str(b.note, 300));
    if (b.status !== undefined) { if (!SHIFT_STATUS[b.status]) bad('Situação inválida'); set('status', b.status); }
    if (b.pay_status !== undefined) {
      if (!['pendente', 'pago'].includes(b.pay_status)) bad('Situação de pagamento inválida');
      db.prepare('UPDATE action_shifts SET pay_status = ?, paid_at = ? WHERE id = ?').run(b.pay_status, b.pay_status === 'pago' ? now() : null, s.id);
    }
    return out(s.demand_id, user);
  });
  route('DELETE', '/api/shifts/:id', ({ params, user }) => {
    needPeople(user);
    const s = shiftOf(params.id);
    if (s.pay_status === 'pago') bad('Diária já paga não pode ser removida.');
    db.prepare('DELETE FROM action_shifts WHERE id = ?').run(s.id);
    return out(s.demand_id, user);
  });
  // Controle de diárias: todas as ações, para a coordenação definir a data e marcar o pagamento
  const allShifts = () => db.prepare(`SELECT s.*, p.name promoter, d.code, d.title, d.place, d.city, d.uf, c.name client_name FROM action_shifts s JOIN promoters p ON p.id = s.promoter_id
    JOIN demands d ON d.id = s.demand_id JOIN clients c ON c.id = d.client_id WHERE s.pay_status = 'pendente' OR s.date >= ? ORDER BY s.date, p.name COLLATE NOCASE`).all(addDays(brToday(), -45));
  route('GET', '/api/shifts', ({ user }) => { needPeople(user); return { rows: allShifts(), today: brToday() }; });

  // ---------- evidências ----------
  route('PATCH', '/api/demands/:id/evidence/:key', async ({ req, params, user }) => {
    const d = acao(params.id);
    if (!evidenceOf(d).some((e) => e.key === params.key)) bad('Este item não faz parte do checklist desta ação.');
    const b = await readJson(req);
    const cur = db.prepare('SELECT * FROM action_evidence WHERE demand_id = ? AND key = ?').get(d.id, params.key);
    const done = b.done !== undefined ? !!b.done : !!cur?.done, note = b.note !== undefined ? str(b.note, 300) : cur?.note || '';
    db.prepare(`INSERT INTO action_evidence (demand_id, key, done, note, done_by, done_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(demand_id, key) DO UPDATE SET done = excluded.done, note = excluded.note, done_by = excluded.done_by, done_at = excluded.done_at`).run(d.id, params.key, done ? 1 : 0, note, done ? user.id : null, done ? now() : null);
    if (b.done !== undefined && done !== !!cur?.done) log(d.id, user.id, 'evidence', { label: EVIDENCE.find((e) => e.key === params.key).label, done });
    touch(d.id);
    return out(d.id, user);
  });

  // ---------- caixa da ação ----------
  route('POST', '/api/demands/:id/cash', async ({ req, params, user }) => {
    const d = acao(params.id);
    const b = await readJson(req);
    const description = str(b.description, 200) || bad('Descreva a compra');
    const value = money(b.value, 'Valor') || bad('Informe o valor');
    const fileId = b.file_id && db.prepare('SELECT 1 FROM demand_files WHERE id = ? AND demand_id = ?').get(b.file_id, d.id) ? b.file_id : null;
    db.prepare('INSERT INTO action_cash (id, demand_id, kind, description, value, who, file_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(uid(), d.id, CASH_KINDS[b.kind] ? b.kind : 'reembolso', description, value, str(b.who, 120), fileId, user.id, now());
    log(d.id, user.id, 'cash', { description, value });
    touch(d.id);
    return out(d.id, user);
  });
  const cashRow = (id) => db.prepare('SELECT * FROM action_cash WHERE id = ?').get(id) || missing('Lançamento não encontrado');
  route('PATCH', '/api/cash/:id', async ({ req, params, user }) => {
    const c = cashRow(params.id);
    const b = await readJson(req);
    if (b.settled !== undefined) db.prepare('UPDATE action_cash SET settled = ? WHERE id = ?').run(b.settled ? 1 : 0, c.id);
    return out(c.demand_id, user);
  });
  route('DELETE', '/api/cash/:id', ({ params, user }) => {
    const c = cashRow(params.id);
    if (c.created_by !== user.id && !isAdmin(user)) forbid('Só quem lançou (ou um administrador) remove.');
    db.prepare('DELETE FROM action_cash WHERE id = ?').run(c.id);
    return out(c.demand_id, user);
  });

  // ---------- lembretes de confirmação: um dia antes e no dia ----------
  function runAlerts() {
    const today = brToday(), tomorrow = addDays(today, 1);
    const mark = db.prepare('INSERT OR IGNORE INTO action_alerts (demand_id, kind, date) VALUES (?, ?, ?)');
    for (const [date, kind, when] of [[tomorrow, 'd1', 'amanhã'], [today, 'd0', 'hoje']]) {
      for (const r of db.prepare("SELECT demand_id, COUNT(*) n FROM action_shifts WHERE date = ? AND status IN ('escalada', 'confirmada') GROUP BY demand_id").all(date)) {
        if (!mark.run(r.demand_id, kind, date).changes) continue;
        let d; try { d = getDemand(r.demand_id); } catch { continue; }
        if (d.status !== 'open') continue;
        const owners = tasksOf(d.id).filter((t) => t.team === 'eventos').map((t) => t.owner_id);
        notify([d.owner_id, ...owners], null, d, 'action_confirm', `Confirme ${r.n === 1 ? 'a promotora' : `as ${r.n} promotoras`} da ação de ${when}: ${label(d)}${d.place ? `, ${d.place}` : ''}`);
      }
    }
  }
  setTimeout(() => { try { runAlerts(); } catch (e) { console.error('[acoes] avisos', e); } }, 11000).unref();
  setInterval(() => { try { runAlerts(); } catch (e) { console.error('[acoes] avisos', e); } }, 30 * 60_000).unref();

  core.cleanups.push((demandId) => { for (const t of ['action_briefs', 'action_tasks', 'action_shifts', 'action_evidence', 'action_cash', 'action_alerts']) db.prepare(`DELETE FROM ${t} WHERE demand_id = ?`).run(demandId); });

  const tools = [
    { name: 'escala_de_acoes', title: 'Escala das ações', readOnly: true, rest: ['GET', '/api/v1/action-shifts'],
      description: 'Quem está escalada nas ações de um dia (padrão: hoje), por demanda, com local, horário e situação. Mostra só o primeiro nome das promotoras. date no formato AAAA-MM-DD.',
      inputSchema: { type: 'object', additionalProperties: false, properties: { date: { type: 'string' } } },
      run(ctx, a) {
        const date = isDate(a.date) ? a.date : brToday();
        const rows = db.prepare(`SELECT s.status, p.name, d.id, d.code, d.title, d.place, d.city, d.uf FROM action_shifts s JOIN promoters p ON p.id = s.promoter_id JOIN demands d ON d.id = s.demand_id WHERE s.date = ? ORDER BY d.code`).all(date);
        const by = new Map();
        for (const r of rows) { if (!by.has(r.id)) { const b = briefOf(r.id); by.set(r.id, { demand: r.code, title: r.title, place: [r.place, r.city, r.uf].filter(Boolean).join(', '), type: ACTION_TYPES[b.type] || '', time: [b.time_from, b.time_to].filter(Boolean).join(' às '), people: [] }); } by.get(r.id).people.push({ name: firstName(r.name), status: SHIFT_STATUS[r.status] }); }
        return { date, actions: [...by.values()] };
      } },
  ];
  return { tools, runAlerts };
}
