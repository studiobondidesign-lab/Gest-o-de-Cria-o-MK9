// Itens e fornecedores, fila de pagamentos e logística (Fase 4 da esteira MK9 360)
// - Itens da demanda: o que hoje fica na Programação de Eventos (descrição, fornecedor, custo, prazo, situação).
//   Nascem sozinhos do orçamento aceito pelo cliente e podem ser ajustados à mão.
// - Fornecedores: cadastro da empresa, nunca apagado (só desativado, por administrador).
// - Pagamentos: cada pedido de pagamento entra em uma fila única, ordenada por vencimento.
// - Logística: entregas e recolhas, com diária e quilometragem. Material que volta gera a recolha sozinho.

const SCHEMA = `
CREATE TABLE IF NOT EXISTS suppliers (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, what TEXT NOT NULL DEFAULT '', ufs TEXT NOT NULL DEFAULT '', contact TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '', pay_info TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1,
  created_by TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS demand_items (
  id TEXT PRIMARY KEY, demand_id TEXT NOT NULL, position REAL NOT NULL, description TEXT NOT NULL, quantity REAL NOT NULL DEFAULT 1,
  uf TEXT NOT NULL DEFAULT '', supplier_id TEXT, cost REAL NOT NULL DEFAULT 0, due_date TEXT, status TEXT NOT NULL DEFAULT 'pendente',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_demand_items ON demand_items(demand_id);
CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY, demand_id TEXT NOT NULL, item_id TEXT, supplier_id TEXT, amount REAL NOT NULL, adjust REAL NOT NULL DEFAULT 0,
  due_date TEXT NOT NULL, method TEXT NOT NULL DEFAULT 'boleto', status TEXT NOT NULL DEFAULT 'pendente', note TEXT NOT NULL DEFAULT '',
  bill_file TEXT, receipt_file TEXT, requested_by TEXT, created_at TEXT NOT NULL, paid_by TEXT, paid_at TEXT, alerted TEXT
);
CREATE INDEX IF NOT EXISTS idx_payments_demand ON payments(demand_id);
CREATE INDEX IF NOT EXISTS idx_payments_status ON payments(status, due_date);
CREATE TABLE IF NOT EXISTS logistics (
  id TEXT PRIMARY KEY, demand_id TEXT NOT NULL, kind TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'equipe', place TEXT NOT NULL DEFAULT '',
  material TEXT NOT NULL DEFAULT '', date TEXT, owner_id TEXT, daily REAL NOT NULL DEFAULT 0, km REAL NOT NULL DEFAULT 0, km_rate REAL NOT NULL DEFAULT 0,
  tracking TEXT NOT NULL DEFAULT '', returnable INTEGER NOT NULL DEFAULT 0, of_id TEXT, status TEXT NOT NULL DEFAULT 'pendente',
  done_at TEXT, done_by TEXT, note TEXT NOT NULL DEFAULT '', alerted TEXT, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_logistics_demand ON logistics(demand_id);
`;
const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
export const ITEM_STATUS = { pendente: 'Pendente', producao: 'Em produção', concluido: 'Concluído', cancelado: 'Cancelado' };
export const PAY_METHODS = { boleto: 'Boleto', pix: 'Pix', cartao: 'Cartão', link: 'Link de pagamento', transferencia: 'Transferência' };
export const LOG_KINDS = { entrega: 'Entrega', recolha: 'Recolha' };
export const LOG_MODES = { equipe: 'Equipe MK9', parceiro: 'Parceiro', transportadora: 'Transportadora' };

export function setupProducao({ db, route, core, quote, now, uid, HttpError, readJson }) {
  db.exec(SCHEMA);
  const { getDemand, log, notify, changed, setting, setSetting, isAdmin, tx, label, str, bad, isDate, brToday } = core;
  const missing = (m) => { throw new HttpError(404, m); };
  const forbid = (m) => { throw new HttpError(403, m); };
  const money = (v, what, { allowEmpty = false } = {}) => {
    if (allowEmpty && (v === undefined || v === null || v === '')) return 0;
    const n = typeof v === 'number' ? v : Number(String(v ?? '').replace(/\s|R\$/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'));
    if (!Number.isFinite(n) || n < 0 || n > 1e9) bad(`${what}: valor inválido`);
    return r2(n);
  };
  const number = (v, what) => { const n = Number(String(v ?? '').replace(',', '.')); if (!Number.isFinite(n) || n < 0) bad(`${what}: número inválido`); return n; };
  const dateOrNull = (v, what) => { if (v === null || v === undefined || v === '') return null; if (!isDate(v)) bad(`${what}: data inválida`); return v; };
  const out = (demandId, user) => { changed(demandId); return core.detail(demandId, user); };
  const touch = (demandId) => db.prepare('UPDATE demands SET updated_at = ? WHERE id = ?').run(now(), demandId);

  // ---------- regras ----------
  const kmRate = () => { const n = Number(setting('km_rate', '0.75')); return Number.isFinite(n) ? n : 0.75; };
  const payers = () => { try { return JSON.parse(setting('payers', '[]')); } catch { return []; } };
  const canPay = (u) => isAdmin(u) || payers().includes(u.id);
  route('PATCH', '/api/esteira/prod-rules', async ({ req, user }) => {
    if (!isAdmin(user)) forbid('Só a direção altera estas regras');
    const b = await readJson(req);
    if (b.km_rate !== undefined) { const n = number(b.km_rate, 'Valor por km'); if (n > 100) bad('Valor por km inválido'); setSetting('km_rate', n); }
    if (b.payers !== undefined) {
      if (!Array.isArray(b.payers)) bad('Lista inválida');
      setSetting('payers', JSON.stringify(b.payers.filter((id) => db.prepare('SELECT 1 FROM users WHERE id = ? AND active = 1').get(id))));
    }
    changed(null);
    return { km_rate: kmRate(), payers: payers() };
  });

  // ---------- fornecedores ----------
  const supplierOf = (id) => db.prepare('SELECT * FROM suppliers WHERE id = ?').get(id) || missing('Fornecedor não encontrado');
  const ufList = (v) => [...new Set(String(Array.isArray(v) ? v.join(',') : v || '').toUpperCase().split(/[^A-Z]+/).filter((u) => u.length === 2))].join(',');
  // Acha o fornecedor pelo nome (sem diferenciar maiúsculas); se não existe, cadastra na hora
  function supplierByName(name, user, uf = '') {
    const n = str(name, 120);
    if (!n) return null;
    const found = db.prepare('SELECT * FROM suppliers WHERE lower(name) = lower(?)').get(n);
    if (found) {
      if (uf && !found.ufs.split(',').includes(uf)) db.prepare('UPDATE suppliers SET ufs = ? WHERE id = ?').run(ufList(`${found.ufs},${uf}`), found.id);
      return found.id;
    }
    const id = uid();
    db.prepare('INSERT INTO suppliers (id, name, ufs, created_by, created_at) VALUES (?, ?, ?, ?, ?)').run(id, n, ufList(uf), user?.id || null, now());
    return id;
  }
  const supplierRows = () => {
    const jobs = new Map(db.prepare("SELECT supplier_id s, COUNT(*) n, MAX(created_at) last FROM demand_items WHERE supplier_id IS NOT NULL AND status != 'cancelado' GROUP BY supplier_id").all().map((r) => [r.s, r]));
    const pay = new Map(db.prepare("SELECT supplier_id s, SUM(CASE WHEN status = 'pago' THEN amount + adjust ELSE 0 END) paid, SUM(CASE WHEN status = 'pendente' THEN amount + adjust ELSE 0 END) pending FROM payments WHERE supplier_id IS NOT NULL GROUP BY supplier_id").all().map((r) => [r.s, r]));
    return db.prepare('SELECT * FROM suppliers ORDER BY active DESC, name COLLATE NOCASE').all().map((s) => ({ ...s, ufs: s.ufs ? s.ufs.split(',') : [],
      jobs: jobs.get(s.id)?.n || 0, last_job: jobs.get(s.id)?.last || null, paid: r2(pay.get(s.id)?.paid || 0), pending: r2(pay.get(s.id)?.pending || 0) }));
  };
  route('GET', '/api/suppliers', () => supplierRows());
  route('GET', '/api/suppliers/:id', ({ params }) => {
    const s = supplierOf(params.id);
    const items = db.prepare(`SELECT i.description, i.quantity, i.cost, i.status, i.due_date, d.id demand_id, d.code, d.title, d.uf FROM demand_items i JOIN demands d ON d.id = i.demand_id
      WHERE i.supplier_id = ? ORDER BY i.created_at DESC LIMIT 50`).all(s.id);
    return { ...supplierRows().find((x) => x.id === s.id), items };
  });
  const supplierBody = (b, cur = {}) => ({
    name: b.name !== undefined ? (str(b.name, 120) || bad('Informe o nome do fornecedor')) : cur.name,
    what: b.what !== undefined ? str(b.what, 200) : cur.what || '', ufs: b.ufs !== undefined ? ufList(b.ufs) : cur.ufs || '',
    contact: b.contact !== undefined ? str(b.contact, 120) : cur.contact || '', phone: b.phone !== undefined ? str(b.phone, 60) : cur.phone || '',
    pay_info: b.pay_info !== undefined ? str(b.pay_info, 400) : cur.pay_info || '', notes: b.notes !== undefined ? str(b.notes, 1000) : cur.notes || '',
  });
  route('POST', '/api/suppliers', async ({ req, user }) => {
    const v = supplierBody(await readJson(req));
    if (!v.name) bad('Informe o nome do fornecedor');
    if (db.prepare('SELECT 1 FROM suppliers WHERE lower(name) = lower(?)').get(v.name)) bad('Já existe um fornecedor com este nome');
    const id = uid();
    db.prepare('INSERT INTO suppliers (id, name, what, ufs, contact, phone, pay_info, notes, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, v.name, v.what, v.ufs, v.contact, v.phone, v.pay_info, v.notes, user.id, now());
    changed(null);
    return supplierRows().find((x) => x.id === id);
  });
  route('PATCH', '/api/suppliers/:id', async ({ req, params, user }) => {
    const s = supplierOf(params.id);
    const b = await readJson(req);
    const v = supplierBody(b, s);
    if (db.prepare('SELECT 1 FROM suppliers WHERE lower(name) = lower(?) AND id != ?').get(v.name, s.id)) bad('Já existe um fornecedor com este nome');
    let active = s.active;
    if (b.active !== undefined && !!b.active !== !!s.active) { if (!isAdmin(user)) forbid('Só um administrador desativa ou reativa fornecedor'); active = b.active ? 1 : 0; }
    db.prepare('UPDATE suppliers SET name = ?, what = ?, ufs = ?, contact = ?, phone = ?, pay_info = ?, notes = ?, active = ? WHERE id = ?').run(v.name, v.what, v.ufs, v.contact, v.phone, v.pay_info, v.notes, active, s.id);
    changed(null);
    return supplierRows().find((x) => x.id === s.id);
  });

  // ---------- itens da demanda ----------
  const itemsOf = (demandId) => db.prepare(`SELECT i.*, s.name supplier, s.contact supplier_contact, s.phone supplier_phone FROM demand_items i LEFT JOIN suppliers s ON s.id = i.supplier_id
    WHERE i.demand_id = ? ORDER BY i.position, i.created_at`).all(demandId);
  const paymentsOf = (demandId) => db.prepare(`SELECT p.*, s.name supplier FROM payments p LEFT JOIN suppliers s ON s.id = p.supplier_id WHERE p.demand_id = ? ORDER BY p.due_date, p.created_at`).all(demandId);
  const logisticsOf = (demandId) => db.prepare('SELECT * FROM logistics WHERE demand_id = ? ORDER BY COALESCE(date, \'9999\'), created_at').all(demandId);
  const logRow = (l) => ({ ...l, returnable: !!l.returnable, cost: r2(l.daily + l.km * l.km_rate) });
  const itemOf = (id) => db.prepare('SELECT * FROM demand_items WHERE id = ?').get(id) || missing('Item não encontrado');

  core.detailExtras.push((d, user) => {
    if (!user) return {};
    const items = itemsOf(d.id), pays = paymentsOf(d.id), logs = logisticsOf(d.id).map(logRow);
    const payState = (itemId) => { const ps = pays.filter((p) => p.item_id === itemId); return !ps.length ? 'none' : ps.every((p) => p.status === 'pago') ? 'pago' : 'pendente'; };
    const cost = r2(items.filter((i) => i.status !== 'cancelado').reduce((s, i) => s + i.cost, 0));
    const logCost = r2(logs.reduce((s, l) => s + l.cost, 0));
    const prod = { cost, logistics_cost: logCost, sold_value: d.sold_value ?? null };
    if (quote.seesMargin(user) && d.sold_value != null) {
      const tax = r2(d.sold_value * quote.rateFor(d) / 100);
      Object.assign(prod, { tax, margin: r2(d.sold_value - tax - cost - logCost), margin_pct: d.sold_value ? r2(((d.sold_value - tax - cost - logCost) / d.sold_value) * 100) : 0 });
    }
    return { items: items.map((i) => ({ ...i, pay_state: payState(i.id) })), payments: pays, logistics: logs, prod };
  });
  core.cfgExtras.push((user) => ({ prod: { km_rate: kmRate(), can_pay: canPay(user), item_status: ITEM_STATUS, pay_methods: PAY_METHODS, log_kinds: LOG_KINDS, log_modes: LOG_MODES,
    suppliers: db.prepare('SELECT id, name, ufs FROM suppliers WHERE active = 1 ORDER BY name COLLATE NOCASE').all(), ...(isAdmin(user) ? { payers: payers() } : {}) } }));

  // Trava: só sai de Produção com todos os itens concluídos ou cancelados
  core.gates.push((d, leaving) => {
    if (leaving !== 'producao' || !quote.rules().enforce_gates) return null;
    const open = itemsOf(d.id).filter((i) => !['concluido', 'cancelado'].includes(i.status));
    return open.length ? `Para sair de Produção, conclua ou cancele os itens em aberto (${open.length}): ${open.slice(0, 3).map((i) => i.description).join(', ')}.` : null;
  });

  // O orçamento aceito vira a lista de itens (uma vez só; se já houver itens, não mexe)
  core.onAccepted.push((d, q) => {
    if (db.prepare('SELECT 1 FROM demand_items WHERE demand_id = ?').get(d.id)) return;
    const snap = JSON.parse(q.snapshot).internal;
    let pos = 0;
    for (const l of snap.lines) {
      db.prepare('INSERT INTO demand_items (id, demand_id, position, description, quantity, uf, supplier_id, cost, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, \'pendente\', ?, ?)')
        .run(uid(), d.id, (pos += 1000), l.description, l.quantity, d.uf, supplierByName(l.supplier, null, d.uf), l.cost || 0, now(), now());
    }
    if (snap.lines.length) log(d.id, null, 'items_seeded', { count: snap.lines.length });
  });

  route('POST', '/api/demands/:id/items', async ({ req, params, user }) => {
    const d = getDemand(params.id);
    const b = await readJson(req);
    const description = str(b.description, 300) || bad('Descreva o item');
    const quantity = b.quantity === undefined || b.quantity === '' ? 1 : number(b.quantity, 'Quantidade');
    const uf = /^[A-Za-z]{2}$/.test(b.uf || '') ? b.uf.toUpperCase() : d.uf;
    const pos = (db.prepare('SELECT MAX(position) p FROM demand_items WHERE demand_id = ?').get(d.id).p ?? 0) + 1000;
    db.prepare('INSERT INTO demand_items (id, demand_id, position, description, quantity, uf, supplier_id, cost, due_date, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, \'pendente\', ?, ?)')
      .run(uid(), d.id, pos, description, quantity || 1, uf, supplierByName(b.supplier, user, uf), money(b.cost, 'Custo', { allowEmpty: true }), dateOrNull(b.due_date, 'Prazo'), now(), now());
    log(d.id, user.id, 'item_added', { description });
    touch(d.id);
    return out(d.id, user);
  });
  route('PATCH', '/api/items/:id', async ({ req, params, user }) => {
    const i = itemOf(params.id);
    const d = getDemand(i.demand_id);
    const b = await readJson(req);
    const set = (col, val) => db.prepare(`UPDATE demand_items SET ${col} = ?, updated_at = ? WHERE id = ?`).run(val, now(), i.id);
    if (b.description !== undefined) set('description', str(b.description, 300) || bad('Descreva o item'));
    if (b.quantity !== undefined) set('quantity', number(b.quantity, 'Quantidade') || 1);
    if (b.cost !== undefined) set('cost', money(b.cost, 'Custo', { allowEmpty: true }));
    if (b.due_date !== undefined) set('due_date', dateOrNull(b.due_date, 'Prazo'));
    if (b.supplier !== undefined) set('supplier_id', supplierByName(b.supplier, user, i.uf || d.uf));
    if (b.status !== undefined && b.status !== i.status) {
      if (!ITEM_STATUS[b.status]) bad('Situação inválida');
      set('status', b.status);
      log(d.id, user.id, 'item_status', { description: i.description, to: b.status });
    }
    touch(d.id);
    return out(d.id, user);
  });
  route('DELETE', '/api/items/:id', ({ params, user }) => {
    const i = itemOf(params.id);
    if (db.prepare('SELECT 1 FROM payments WHERE item_id = ?').get(i.id)) bad('Este item já tem pedido de pagamento. Marque como cancelado em vez de remover.');
    db.prepare('DELETE FROM demand_items WHERE id = ?').run(i.id);
    log(i.demand_id, user.id, 'item_removed', { description: i.description });
    return out(i.demand_id, user);
  });

  // ---------- pagamentos ----------
  const payOf = (id) => db.prepare('SELECT * FROM payments WHERE id = ?').get(id) || missing('Pedido de pagamento não encontrado');
  const fileOk = (id, demandId) => { if (!id) return null; if (!db.prepare('SELECT 1 FROM demand_files WHERE id = ? AND demand_id = ?').get(id, demandId)) bad('Arquivo não encontrado nesta demanda'); return id; };
  const payerIds = () => db.prepare('SELECT id, role FROM users WHERE active = 1').all().filter((u) => u.role === 'admin' || payers().includes(u.id)).map((u) => u.id);
  const fmt = (n) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const br = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;

  route('POST', '/api/demands/:id/payments', async ({ req, params, user }) => {
    const d = getDemand(params.id);
    const b = await readJson(req);
    const item = b.item_id ? itemOf(b.item_id) : null;
    if (item && item.demand_id !== d.id) bad('Item de outra demanda');
    const supplierId = b.supplier ? supplierByName(b.supplier, user, d.uf) : item?.supplier_id || null;
    if (!supplierId) bad('Informe o fornecedor');
    const amount = money(b.amount ?? item?.cost, 'Valor');
    if (!amount) bad('Informe o valor');
    if (!isDate(b.due_date)) bad('Informe o vencimento');
    const method = PAY_METHODS[b.method] ? b.method : 'boleto';
    const id = uid();
    db.prepare('INSERT INTO payments (id, demand_id, item_id, supplier_id, amount, due_date, method, note, bill_file, requested_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, d.id, item?.id || null, supplierId, amount, b.due_date, method, str(b.note, 500), fileOk(b.bill_file, d.id), user.id, now());
    const sup = supplierOf(supplierId).name;
    log(d.id, user.id, 'payment_requested', { supplier: sup, amount, due_date: b.due_date });
    notify(payerIds(), user.id, d, 'payment_requested', `pediu pagamento de ${fmt(amount)} para ${sup}, vencimento ${br(b.due_date)}, demanda ${label(d)}`);
    touch(d.id);
    return { id, demand: out(d.id, user) };
  });
  route('PATCH', '/api/payments/:id', async ({ req, params, user }) => {
    const p = payOf(params.id);
    const d = getDemand(p.demand_id);
    const b = await readJson(req);
    const set = (col, val) => db.prepare(`UPDATE payments SET ${col} = ? WHERE id = ?`).run(val, p.id);
    if (b.receipt_file !== undefined) { if (!canPay(user)) forbid('Só quem paga anexa o comprovante'); set('receipt_file', fileOk(b.receipt_file, d.id)); }
    const edits = ['amount', 'due_date', 'method', 'note', 'adjust', 'bill_file'].filter((k) => b[k] !== undefined);
    if (edits.length) {
      if (p.status !== 'pendente') bad('Este pagamento já foi feito. Para alterar, desfaça o pagamento.');
      if (b.amount !== undefined) set('amount', money(b.amount, 'Valor') || bad('Informe o valor'));
      if (b.adjust !== undefined) set('adjust', money(b.adjust, 'Reajuste', { allowEmpty: true }));
      if (b.due_date !== undefined) set('due_date', isDate(b.due_date) ? b.due_date : bad('Vencimento inválido'));
      if (b.method !== undefined) set('method', PAY_METHODS[b.method] ? b.method : bad('Forma de pagamento inválida'));
      if (b.note !== undefined) set('note', str(b.note, 500));
      if (b.bill_file !== undefined) set('bill_file', fileOk(b.bill_file, d.id));
    }
    touch(d.id);
    return out(d.id, user);
  });
  route('POST', '/api/payments/:id/pay', async ({ req, params, user }) => {
    const p = payOf(params.id);
    const d = getDemand(p.demand_id);
    if (!canPay(user)) forbid('Só quem paga pode marcar como pago.');
    if (p.status === 'pago') bad('Este pagamento já está marcado como pago.');
    const b = await readJson(req);
    const paidAt = isDate(b.paid_at) ? b.paid_at : brToday();
    if (b.receipt_file !== undefined) db.prepare('UPDATE payments SET receipt_file = ? WHERE id = ?').run(fileOk(b.receipt_file, d.id), p.id);
    db.prepare("UPDATE payments SET status = 'pago', paid_by = ?, paid_at = ? WHERE id = ?").run(user.id, paidAt, p.id);
    const sup = p.supplier_id ? supplierOf(p.supplier_id).name : '';
    log(d.id, user.id, 'payment_paid', { supplier: sup, amount: r2(p.amount + p.adjust) });
    touch(d.id);
    notify([p.requested_by], user.id, d, 'payment_paid', `pagou ${fmt(r2(p.amount + p.adjust))} para ${sup}, demanda ${label(d)}`);
    return out(d.id, user);
  });
  route('POST', '/api/payments/:id/unpay', ({ params, user }) => {
    const p = payOf(params.id);
    if (!isAdmin(user)) forbid('Só um administrador desfaz um pagamento.');
    if (p.status !== 'pago') bad('Este pagamento não está marcado como pago.');
    db.prepare("UPDATE payments SET status = 'pendente', paid_by = NULL, paid_at = NULL WHERE id = ?").run(p.id);
    log(p.demand_id, user.id, 'payment_unpaid', { amount: r2(p.amount + p.adjust) });
    touch(p.demand_id);
    return out(p.demand_id, user);
  });
  route('DELETE', '/api/payments/:id', ({ params, user }) => {
    const p = payOf(params.id);
    if (p.status !== 'pendente') bad('Pagamento já feito não pode ser removido.');
    if (p.requested_by !== user.id && !isAdmin(user)) forbid('Só quem pediu (ou um administrador) remove o pedido de pagamento.');
    db.prepare('DELETE FROM payments WHERE id = ?').run(p.id);
    log(p.demand_id, user.id, 'payment_removed', { amount: p.amount });
    touch(p.demand_id);
    return out(p.demand_id, user);
  });
  // A fila: pendentes por vencimento (atrasados primeiro, com os dias de atraso) e os pagos mais recentes
  function queue() {
    const today = brToday();
    const rows = db.prepare(`SELECT p.*, s.name supplier, s.pay_info, d.code, d.title, c.name client_name, i.description item
      FROM payments p JOIN demands d ON d.id = p.demand_id JOIN clients c ON c.id = d.client_id LEFT JOIN suppliers s ON s.id = p.supplier_id LEFT JOIN demand_items i ON i.id = p.item_id
      WHERE p.status = 'pendente' OR p.paid_at >= ? ORDER BY p.status DESC, p.due_date, p.created_at`).all(core.addDays(today, -45));
    const days = (a, b) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 86_400_000);
    return rows.map((p) => ({ ...p, total: r2(p.amount + p.adjust), days_late: p.status === 'pendente' && p.due_date < today ? days(p.due_date, today) : 0 }));
  }
  const bySupplier = () => db.prepare(`SELECT s.id, s.name, SUM(CASE WHEN p.status = 'pago' THEN p.amount + p.adjust ELSE 0 END) paid, SUM(CASE WHEN p.status = 'pendente' THEN p.amount + p.adjust ELSE 0 END) pending
    FROM payments p JOIN suppliers s ON s.id = p.supplier_id GROUP BY s.id ORDER BY pending DESC, paid DESC`).all().map((r) => ({ ...r, paid: r2(r.paid), pending: r2(r.pending), total: r2(r.paid + r.pending) }));
  route('GET', '/api/payments', ({ user }) => ({ rows: queue(), by_supplier: bySupplier(), can_pay: canPay(user), today: brToday() }));

  // ---------- logística ----------
  const logOf = (id) => db.prepare('SELECT * FROM logistics WHERE id = ?').get(id) || missing('Registro de logística não encontrado');
  const userOk = (id) => (id && db.prepare('SELECT 1 FROM users WHERE id = ?').get(id) ? id : null);
  route('POST', '/api/demands/:id/logistics', async ({ req, params, user }) => {
    const d = getDemand(params.id);
    const b = await readJson(req);
    const kind = LOG_KINDS[b.kind] ? b.kind : 'entrega';
    const id = uid();
    db.prepare(`INSERT INTO logistics (id, demand_id, kind, mode, place, material, date, owner_id, daily, km, km_rate, tracking, returnable, note, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, d.id, kind, LOG_MODES[b.mode] ? b.mode : 'equipe', str(b.place, 200) || [d.place, d.city].filter(Boolean).join(', '), str(b.material, 300) || d.title,
      dateOrNull(b.date, 'Data'), userOk(b.owner_id), money(b.daily, 'Diária', { allowEmpty: true }), b.km ? number(b.km, 'Quilometragem') : 0, kmRate(), str(b.tracking, 120), kind === 'entrega' && b.returnable ? 1 : 0, str(b.note, 500), now());
    log(d.id, user.id, 'logistics_added', { kind, place: str(b.place, 200), date: b.date || null });
    touch(d.id);
    return out(d.id, user);
  });
  route('PATCH', '/api/logistics/:id', async ({ req, params, user }) => {
    const l = logOf(params.id);
    const d = getDemand(l.demand_id);
    const b = await readJson(req);
    const set = (col, val) => db.prepare(`UPDATE logistics SET ${col} = ? WHERE id = ?`).run(val, l.id);
    if (b.mode !== undefined) set('mode', LOG_MODES[b.mode] ? b.mode : bad('Rota inválida'));
    if (b.place !== undefined) set('place', str(b.place, 200));
    if (b.material !== undefined) set('material', str(b.material, 300));
    if (b.date !== undefined) { set('date', dateOrNull(b.date, 'Data')); set('alerted', null); }
    if (b.owner_id !== undefined) set('owner_id', userOk(b.owner_id));
    if (b.daily !== undefined) set('daily', money(b.daily, 'Diária', { allowEmpty: true }));
    if (b.km !== undefined) set('km', b.km === '' ? 0 : number(b.km, 'Quilometragem'));
    if (b.tracking !== undefined) set('tracking', str(b.tracking, 120));
    if (b.note !== undefined) set('note', str(b.note, 500));
    if (b.returnable !== undefined && l.kind === 'entrega') set('returnable', b.returnable ? 1 : 0);
    if (b.status !== undefined && b.status !== l.status) {
      if (!['pendente', 'feito'].includes(b.status)) bad('Situação inválida');
      const done = b.status === 'feito';
      db.prepare('UPDATE logistics SET status = ?, done_at = ?, done_by = ? WHERE id = ?').run(b.status, done ? now() : null, done ? user.id : null, l.id);
      log(d.id, user.id, done ? 'logistics_done' : 'logistics_reopened', { kind: l.kind, place: l.place });
      // Material que volta: a entrega feita abre a recolha, para não ficar esquecido no ponto de venda
      const cur = logOf(l.id);
      if (done && cur.kind === 'entrega' && cur.returnable && !db.prepare('SELECT 1 FROM logistics WHERE of_id = ?').get(l.id)) {
        db.prepare(`INSERT INTO logistics (id, demand_id, kind, mode, place, material, owner_id, km_rate, of_id, created_at) VALUES (?, ?, 'recolha', ?, ?, ?, ?, ?, ?, ?)`)
          .run(uid(), d.id, cur.mode, cur.place, cur.material, cur.owner_id, kmRate(), l.id, now());
        log(d.id, null, 'logistics_added', { kind: 'recolha', place: cur.place, auto: true });
      }
    }
    touch(d.id);
    return out(d.id, user);
  });
  route('DELETE', '/api/logistics/:id', ({ params, user }) => {
    const l = logOf(params.id);
    if (l.status === 'feito' && !isAdmin(user)) forbid('Só um administrador remove um registro já concluído.');
    db.prepare('DELETE FROM logistics WHERE id = ?').run(l.id);
    log(l.demand_id, user.id, 'logistics_removed', { kind: l.kind, place: l.place });
    return out(l.demand_id, user);
  });
  function logisticsBoard() {
    const rows = db.prepare(`SELECT l.*, d.code, d.title, d.uf, d.city, c.name client_name FROM logistics l JOIN demands d ON d.id = l.demand_id JOIN clients c ON c.id = d.client_id
      WHERE l.status = 'pendente' OR l.done_at >= ? ORDER BY l.status DESC, COALESCE(l.date, '9999'), l.created_at`).all(new Date(Date.now() - 30 * 86_400_000).toISOString());
    return rows.map(logRow);
  }
  route('GET', '/api/logistics', () => ({ rows: logisticsBoard(), today: brToday(), km_rate: kmRate() }));

  // Avisos: entrega ou recolha no dia e em atraso, para o responsável (ou o dono da demanda)
  function runAlerts() {
    const today = brToday();
    for (const l of db.prepare("SELECT * FROM logistics WHERE status = 'pendente' AND date IS NOT NULL AND date <= ?").all(today)) {
      const kind = l.date === today ? 'd0' : 'late';
      if (l.alerted === kind) continue;
      let d; try { d = getDemand(l.demand_id); } catch { continue; }
      if (d.status !== 'open') continue;
      notify([l.owner_id || d.owner_id], null, d, 'logistics_due', `${LOG_KINDS[l.kind]} ${kind === 'd0' ? 'é hoje' : `está atrasada (era ${br(l.date)})`}: ${l.material || d.title}${l.place ? `, ${l.place}` : ''}, demanda ${label(d)}`);
      db.prepare('UPDATE logistics SET alerted = ? WHERE id = ?').run(kind, l.id);
    }
    for (const p of db.prepare("SELECT p.*, s.name supplier FROM payments p LEFT JOIN suppliers s ON s.id = p.supplier_id WHERE p.status = 'pendente' AND p.due_date = ?").all(today)) {
      if (p.alerted === today) continue;
      let d; try { d = getDemand(p.demand_id); } catch { continue; }
      notify(payerIds(), null, d, 'payment_due', `Pagamento de ${fmt(r2(p.amount + p.adjust))} para ${p.supplier || 'fornecedor'} vence hoje, demanda ${label(d)}`);
      db.prepare('UPDATE payments SET alerted = ? WHERE id = ?').run(today, p.id);
    }
  }
  setTimeout(() => { try { runAlerts(); } catch (e) { console.error('[producao] avisos', e); } }, 8000).unref();
  setInterval(() => { try { runAlerts(); } catch (e) { console.error('[producao] avisos', e); } }, 30 * 60_000).unref();

  core.cleanups.push((demandId) => { for (const t of ['demand_items', 'payments', 'logistics']) db.prepare(`DELETE FROM ${t} WHERE demand_id = ?`).run(demandId); });

  // ---------- ferramentas do Muse ----------
  const tools = [
    { name: 'listar_fornecedores', title: 'Listar fornecedores', readOnly: true, rest: ['GET', '/api/v1/suppliers'],
      description: 'Fornecedores cadastrados na esteira, com o que fazem, UFs que atendem, contato e quantos trabalhos já fizeram. uf filtra por estado; busca procura no nome e no que o fornecedor faz.',
      inputSchema: { type: 'object', additionalProperties: false, properties: { uf: { type: 'string' }, busca: { type: 'string' } } },
      run(ctx, a) {
        const q = String(a.busca || '').toLowerCase(), uf = String(a.uf || '').toUpperCase();
        return supplierRows().filter((s) => s.active && (!uf || s.ufs.includes(uf)) && (!q || `${s.name} ${s.what}`.toLowerCase().includes(q)))
          .map((s) => ({ id: s.id, name: s.name, what: s.what, ufs: s.ufs, contact: s.contact, phone: s.phone, jobs: s.jobs }));
      } },
    { name: 'fila_de_pagamentos', title: 'Fila de pagamentos a fornecedores', readOnly: true, rest: ['GET', '/api/v1/payments'],
      description: 'Pagamentos pendentes a fornecedores, por vencimento, com os dias de atraso. Mostra o código da demanda de cada um.',
      inputSchema: { type: 'object', additionalProperties: false, properties: {} },
      run() {
        const rows = queue().filter((p) => p.status === 'pendente');
        return { pending_total: r2(rows.reduce((s, p) => s + p.total, 0)), late: rows.filter((p) => p.days_late > 0).length,
          payments: rows.map((p) => ({ demand: p.code, title: p.title, client: p.client_name, supplier: p.supplier, amount: p.total, due_date: p.due_date, method: PAY_METHODS[p.method], days_late: p.days_late })) };
      } },
    { name: 'logistica_pendente', title: 'Entregas e recolhas pendentes', readOnly: true, rest: ['GET', '/api/v1/logistics'],
      description: 'Entregas e recolhas ainda não feitas, por data. Recolha sem data é material da agência que está em campo.',
      inputSchema: { type: 'object', additionalProperties: false, properties: { uf: { type: 'string' } } },
      run(ctx, a) {
        const uf = String(a.uf || '').toUpperCase();
        return logisticsBoard().filter((l) => l.status === 'pendente' && (!uf || l.uf === uf))
          .map((l) => ({ demand: l.code, title: l.title, client: l.client_name, kind: LOG_KINDS[l.kind], route: LOG_MODES[l.mode], place: l.place, material: l.material, date: l.date, uf: l.uf, tracking: l.tracking }));
      } },
  ];

  return { tools, runAlerts };
}
