// Orçamento e aceite digital (Fase 2 da esteira MK9 360)
// - Cada item do orçamento recebe cotações de fornecedores (o combinado é no mínimo três; com menos, precisa justificar).
// - Preço de venda do item = custo do fornecedor ÷ (1 − taxa do cliente) × (1 + gordura). Frete e deslocamento são linhas à parte,
//   repassadas só com a taxa. Conferido com um orçamento real: R$ 69,00 com taxa de 20,37% dá R$ 86,65 (sem gordura).
// - O orçamento vai para aprovação interna; acima do limite, ou marcado como dúvida, só a direção aprova.
// - Aprovado, gera um link para o cliente aceitar, recusar ou pedir ajuste. O aceite guarda quem assinou, quando, de onde,
//   e a impressão digital (SHA-256) do conteúdo aceito. Cada revisão é uma versão nova; as anteriores ficam guardadas.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS quote_items (
  id TEXT PRIMARY KEY, demand_id TEXT NOT NULL, position REAL NOT NULL, description TEXT NOT NULL,
  quantity REAL NOT NULL DEFAULT 1, chosen_id TEXT, justification TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_quote_items ON quote_items(demand_id);
CREATE TABLE IF NOT EXISTS quote_options (
  id TEXT PRIMARY KEY, item_id TEXT NOT NULL, supplier TEXT NOT NULL, unit_cost REAL NOT NULL,
  lead_time TEXT NOT NULL DEFAULT '', payment TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_quote_options ON quote_options(item_id);
CREATE TABLE IF NOT EXISTS quote_extras (
  id TEXT PRIMARY KEY, demand_id TEXT NOT NULL, kind TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', value REAL NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS quotes (
  id TEXT PRIMARY KEY, demand_id TEXT NOT NULL, version INTEGER NOT NULL, status TEXT NOT NULL,
  rate REAL NOT NULL, fat REAL NOT NULL, total REAL NOT NULL, cost REAL NOT NULL, snapshot TEXT NOT NULL, hash TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT '', valid_until TEXT, doubt INTEGER NOT NULL DEFAULT 0,
  created_by TEXT, created_at TEXT NOT NULL, decided_by TEXT, decided_at TEXT, decision_note TEXT,
  token TEXT UNIQUE, sent_by TEXT, sent_at TEXT, answered_at TEXT, acceptance TEXT, client_comment TEXT
);
CREATE INDEX IF NOT EXISTS idx_quotes_demand ON quotes(demand_id, version);
CREATE TABLE IF NOT EXISTS quote_codes (
  quote_id TEXT NOT NULL, email TEXT NOT NULL, code_hash TEXT NOT NULL, expires_at TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (quote_id, email)
);
CREATE TABLE IF NOT EXISTS demand_files (
  id TEXT PRIMARY KEY, demand_id TEXT NOT NULL, kind TEXT NOT NULL, filename TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
  user_id TEXT, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_demand_files ON demand_files(demand_id);
`;
const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');
const EXTRA_KINDS = { frete: 'Frete', deslocamento: 'Deslocamento', outro: 'Outro' };
export const FILE_KINDS = { mockup: 'Mockup', briefing: 'Briefing', visita: 'Visita técnica', cotacao: 'Cotação', arte: 'Arte final', evidencia: 'Evidência', pagamento: 'Boleto ou cobrança', comprovante: 'Comprovante de pagamento', logistica: 'Logística', outro: 'Outro' };

export function setupOrcamento({ db, route, core, now, uid, HttpError, readJson, readBody, publicUrl, clientIp, uploadDir, maxUpload }) {
  db.exec(SCHEMA);
  if (!db.prepare('PRAGMA table_info(demands)').all().some((c) => c.name === 'sold_value')) db.exec('ALTER TABLE demands ADD COLUMN sold_value REAL');
  const { getDemand, log, notify, changed, setting, setSetting, isAdmin, tx, moveDemand, label, str, bad, isDate, brToday, addDays } = core;
  const missing = (m) => { throw new HttpError(404, m); };
  const forbid = (m) => { throw new HttpError(403, m); };

  // ---------- regras (só a direção altera) ----------
  const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
  const rules = () => ({
    default_rate: num(setting('default_rate', '20.37'), 20.37),
    fat: num(setting('fat', '30'), 30),
    approval_limit: setting('approval_limit', '') === '' ? null : num(setting('approval_limit', ''), null),
    validity_days: num(setting('validity_days', '15'), 15),
    enforce_gates: setting('enforce_gates', '1') === '1',
    hide_margin: setting('hide_margin', '1') === '1',
    approvers: (() => { try { return JSON.parse(setting('approvers', '[]')); } catch { return []; } })(),
  });
  const isApprover = (u) => isAdmin(u) || rules().approvers.includes(u.id);
  const seesMargin = (u) => !!u && (isApprover(u) || !rules().hide_margin);
  const pct = (v, what, max = 99.99) => {
    const n = Number(String(v).replace(',', '.'));
    if (!Number.isFinite(n) || n < 0 || n > max) bad(`${what}: use um percentual entre 0 e ${max}`);
    return n;
  };
  const money = (v, what) => {
    const n = typeof v === 'number' ? v : Number(String(v ?? '').replace(/\s|R\$/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'));
    if (!Number.isFinite(n) || n < 0 || n > 1e9) bad(`${what}: valor inválido`);
    return r2(n);
  };
  core.cfgExtras.push((user) => ({
    quote_rules: isAdmin(user) ? rules() : { validity_days: rules().validity_days, enforce_gates: rules().enforce_gates },
    public_url: (process.env.PUBLIC_URL || '').replace(/\/$/, ''), can_approve: isApprover(user), sees_margin: seesMargin(user), mailer: !!mailer(), file_kinds: FILE_KINDS, extra_kinds: EXTRA_KINDS,
  }));
  route('PATCH', '/api/esteira/quote-rules', async ({ req, user }) => {
    if (!isAdmin(user)) forbid('Só a direção altera as regras do orçamento');
    const b = await readJson(req);
    if (b.default_rate !== undefined) setSetting('default_rate', pct(b.default_rate, 'Taxa padrão'));
    if (b.fat !== undefined) setSetting('fat', pct(b.fat, 'Gordura', 500));
    if (b.approval_limit !== undefined) setSetting('approval_limit', b.approval_limit === null || b.approval_limit === '' ? '' : money(b.approval_limit, 'Limite de aprovação'));
    if (b.validity_days !== undefined) { const n = Number(b.validity_days); if (!Number.isInteger(n) || n < 1 || n > 180) bad('Validade: use de 1 a 180 dias'); setSetting('validity_days', n); }
    if (b.enforce_gates !== undefined) setSetting('enforce_gates', b.enforce_gates ? '1' : '0');
    if (b.hide_margin !== undefined) setSetting('hide_margin', b.hide_margin ? '1' : '0');
    if (b.approvers !== undefined) {
      if (!Array.isArray(b.approvers)) bad('Lista de aprovadores inválida');
      const ok = b.approvers.filter((id) => db.prepare('SELECT 1 FROM users WHERE id = ? AND active = 1').get(id));
      setSetting('approvers', JSON.stringify(ok));
    }
    changed(null);
    return rules();
  });

  // ---------- rascunho: itens, cotações e extras ----------
  const draft = (demandId) => {
    const items = db.prepare('SELECT * FROM quote_items WHERE demand_id = ? ORDER BY position, created_at').all(demandId);
    const opts = items.length ? db.prepare(`SELECT * FROM quote_options WHERE item_id IN (${items.map(() => '?').join(',')}) ORDER BY unit_cost, created_at`).all(...items.map((i) => i.id)) : [];
    return {
      items: items.map((i) => ({ ...i, options: opts.filter((o) => o.item_id === i.id) })),
      extras: db.prepare('SELECT * FROM quote_extras WHERE demand_id = ? ORDER BY created_at').all(demandId),
    };
  };
  const rateFor = (d) => { const c = db.prepare('SELECT rate FROM clients WHERE id = ?').get(d.client_id); return c?.rate ?? rules().default_rate; };

  // O cálculo. Devolve a visão interna (custo, taxa, gordura, margem) e a do cliente (só preço final).
  function compute(d, dr = draft(d.id), rate = rateFor(d), fat = rules().fat) {
    const k = (1 - rate / 100);
    const lines = dr.items.map((i) => {
      const chosen = i.options.find((o) => o.id === i.chosen_id) || null;
      const unitCost = chosen ? chosen.unit_cost : null;
      const unitPrice = chosen ? r2((unitCost / k) * (1 + fat / 100)) : null;
      return { id: i.id, description: i.description, quantity: i.quantity, supplier: chosen?.supplier || null, lead_time: chosen?.lead_time || '', payment: chosen?.payment || '',
        unit_cost: unitCost, cost: chosen ? r2(unitCost * i.quantity) : null, unit_price: unitPrice, total: chosen ? r2(unitPrice * i.quantity) : null,
        options: i.options.length, justification: i.justification };
    });
    const extras = dr.extras.map((e) => ({ id: e.id, kind: e.kind, label: EXTRA_KINDS[e.kind] || 'Outro', description: e.description, cost: e.value, total: r2(e.value / k) }));
    const total = r2(lines.reduce((s, l) => s + (l.total || 0), 0) + extras.reduce((s, e) => s + e.total, 0));
    const cost = r2(lines.reduce((s, l) => s + (l.cost || 0), 0) + extras.reduce((s, e) => s + e.cost, 0));
    const tax = r2(total * rate / 100);
    return { rate, fat, lines, extras, total, cost, tax, net: r2(total - tax), margin: r2(total - tax - cost), margin_pct: total ? r2(((total - tax - cost) / total) * 100) : 0 };
  }
  const problems = (dr) => {
    const out = [];
    if (!dr.items.length) out.push('Adicione ao menos um item ao orçamento.');
    for (const i of dr.items) {
      if (!i.options.length) out.push(`"${i.description}": lance as cotações dos fornecedores.`);
      else if (!i.options.some((o) => o.id === i.chosen_id)) out.push(`"${i.description}": marque a cotação vencedora.`);
      if (i.options.length > 0 && i.options.length < 3 && !i.justification.trim()) out.push(`"${i.description}": tem menos de três cotações. Escreva a justificativa.`);
    }
    return out;
  };
  // O que cada pessoa pode ver do cálculo
  const shape = (calc, user) => (seesMargin(user) ? calc : { lines: calc.lines, extras: calc.extras, total: calc.total, cost: calc.cost });
  const quoteRow = (q, user) => {
    const snap = JSON.parse(q.snapshot);
    const acc = q.acceptance ? JSON.parse(q.acceptance) : null;
    return { id: q.id, version: q.version, status: q.status, total: q.total, scope: q.scope, valid_until: q.valid_until, doubt: !!q.doubt, hash: q.hash,
      created_by: q.created_by, created_at: q.created_at, decided_by: q.decided_by, decided_at: q.decided_at, decision_note: q.decision_note,
      sent_at: q.sent_at, answered_at: q.answered_at, client_comment: q.client_comment, acceptance: acc && { name: acc.name, role: acc.role, email: acc.email, email_verified: acc.email_verified, at: acc.at },
      token: q.token && ['sent', 'accepted'].includes(q.status) ? q.token : null,
      calc: shape(snap.internal, user), needs_direction: needsDirection(q) };
  };
  const needsDirection = (q) => !!q.doubt || (rules().approval_limit !== null && q.total > rules().approval_limit);
  const quotesOf = (demandId) => db.prepare('SELECT * FROM quotes WHERE demand_id = ? ORDER BY version DESC').all(demandId);
  const filesOf = (demandId) => db.prepare('SELECT * FROM demand_files WHERE demand_id = ? ORDER BY created_at').all(demandId);

  core.detailExtras.push((d, user) => {
    if (!user) return {};
    const dr = draft(d.id);
    const calc = compute(d, dr);
    return { quote: { draft: dr, calc: shape(calc, user), problems: problems(dr), versions: quotesOf(d.id).map((q) => quoteRow(q, user)) }, files: filesOf(d.id) };
  });

  // Travas de etapa: só sai de Orçamento com orçamento aprovado, e de Aprovação do cliente com o aceite
  core.gates.push((d, leaving) => {
    if (!rules().enforce_gates) return null;
    const last = quotesOf(d.id)[0];
    // Setor sem etapa própria de aprovação do cliente (Ações): o aceite acontece ainda em Orçamento
    if (leaving === 'orcamento' && core.stageIdx(d, 'aprovacao') < 0 && last?.status !== 'accepted') return 'Para sair de Orçamento, o orçamento precisa estar aprovado internamente e aceito pelo cliente pelo link.';
    if (leaving === 'orcamento' && !['approved', 'sent', 'accepted'].includes(last?.status)) return 'Para sair de Orçamento, o orçamento precisa estar aprovado internamente.';
    if (leaving === 'aprovacao' && last?.status !== 'accepted') return 'Para sair de Aprovação do cliente, o cliente precisa aceitar o orçamento pelo link.';
    return null;
  });

  const editable = (d) => {
    if (d.status !== 'open') bad('Esta demanda não está em andamento.');
    const last = quotesOf(d.id)[0];
    if (last && ['pending', 'sent'].includes(last.status)) bad(last.status === 'pending' ? 'O orçamento está em aprovação. Peça para devolver antes de alterar.' : 'O orçamento está com o cliente. Cancele o envio antes de alterar.');
  };
  const itemOf = (id) => db.prepare('SELECT * FROM quote_items WHERE id = ?').get(id) || missing('Item não encontrado');
  const out = (demandId, user) => { changed(demandId); return core.detail(demandId, user); };

  route('POST', '/api/demands/:id/quote/items', async ({ req, params, user }) => {
    const d = getDemand(params.id); editable(d);
    const b = await readJson(req);
    const description = str(b.description, 300) || bad('Descreva o item');
    const quantity = Number(String(b.quantity ?? 1).replace(',', '.'));
    if (!Number.isFinite(quantity) || quantity <= 0) bad('Quantidade inválida');
    const pos = (db.prepare('SELECT MAX(position) p FROM quote_items WHERE demand_id = ?').get(d.id).p ?? 0) + 1000;
    db.prepare('INSERT INTO quote_items (id, demand_id, position, description, quantity, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(uid(), d.id, pos, description, quantity, now());
    return out(d.id, user);
  });
  route('PATCH', '/api/quote/items/:id', async ({ req, params, user }) => {
    const i = itemOf(params.id); editable(getDemand(i.demand_id));
    const b = await readJson(req);
    if (b.description !== undefined) db.prepare('UPDATE quote_items SET description = ? WHERE id = ?').run(str(b.description, 300) || bad('Descreva o item'), i.id);
    if (b.quantity !== undefined) { const q = Number(String(b.quantity).replace(',', '.')); if (!Number.isFinite(q) || q <= 0) bad('Quantidade inválida'); db.prepare('UPDATE quote_items SET quantity = ? WHERE id = ?').run(q, i.id); }
    if (b.justification !== undefined) db.prepare('UPDATE quote_items SET justification = ? WHERE id = ?').run(str(b.justification, 500), i.id);
    if (b.chosen_id !== undefined) {
      if (b.chosen_id && !db.prepare('SELECT 1 FROM quote_options WHERE id = ? AND item_id = ?').get(b.chosen_id, i.id)) bad('Cotação não encontrada');
      db.prepare('UPDATE quote_items SET chosen_id = ? WHERE id = ?').run(b.chosen_id || null, i.id);
    }
    return out(i.demand_id, user);
  });
  route('DELETE', '/api/quote/items/:id', ({ params, user }) => {
    const i = itemOf(params.id); editable(getDemand(i.demand_id));
    tx(() => { db.prepare('DELETE FROM quote_options WHERE item_id = ?').run(i.id); db.prepare('DELETE FROM quote_items WHERE id = ?').run(i.id); });
    return out(i.demand_id, user);
  });
  route('POST', '/api/quote/items/:id/options', async ({ req, params, user }) => {
    const i = itemOf(params.id); editable(getDemand(i.demand_id));
    const b = await readJson(req);
    const supplier = str(b.supplier, 120) || bad('Informe o fornecedor');
    const id = uid();
    db.prepare('INSERT INTO quote_options (id, item_id, supplier, unit_cost, lead_time, payment, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, i.id, supplier, money(b.unit_cost, 'Valor unitário'), str(b.lead_time, 80), str(b.payment, 120), str(b.note, 300), now());
    return out(i.demand_id, user);
  });
  route('DELETE', '/api/quote/options/:id', ({ params, user }) => {
    const o = db.prepare('SELECT * FROM quote_options WHERE id = ?').get(params.id) || missing('Cotação não encontrada');
    const i = itemOf(o.item_id); editable(getDemand(i.demand_id));
    tx(() => { db.prepare('DELETE FROM quote_options WHERE id = ?').run(o.id); db.prepare('UPDATE quote_items SET chosen_id = NULL WHERE id = ? AND chosen_id = ?').run(i.id, o.id); });
    return out(i.demand_id, user);
  });
  route('POST', '/api/demands/:id/quote/extras', async ({ req, params, user }) => {
    const d = getDemand(params.id); editable(d);
    const b = await readJson(req);
    const kind = EXTRA_KINDS[b.kind] ? b.kind : 'outro';
    db.prepare('INSERT INTO quote_extras (id, demand_id, kind, description, value, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(uid(), d.id, kind, str(b.description, 200), money(b.value, 'Valor'), now());
    return out(d.id, user);
  });
  route('DELETE', '/api/quote/extras/:id', ({ params, user }) => {
    const e = db.prepare('SELECT * FROM quote_extras WHERE id = ?').get(params.id) || missing('Linha não encontrada');
    editable(getDemand(e.demand_id));
    db.prepare('DELETE FROM quote_extras WHERE id = ?').run(e.id);
    return out(e.demand_id, user);
  });

  // ---------- versões: enviar para aprovação, aprovar, devolver ----------
  const approverIds = (onlyAdmins) => db.prepare("SELECT id, role FROM users WHERE active = 1").all()
    .filter((u) => u.role === 'admin' || (!onlyAdmins && rules().approvers.includes(u.id))).map((u) => u.id);
  const fmt = (n) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const quoteOf = (id) => db.prepare('SELECT * FROM quotes WHERE id = ?').get(id) || missing('Orçamento não encontrado');

  route('POST', '/api/demands/:id/quote/submit', async ({ req, params, user }) => {
    const d = getDemand(params.id); editable(d);
    if (d.stage !== 'orcamento') bad('A demanda precisa estar na etapa Orçamento para enviar o orçamento à aprovação.');
    const b = await readJson(req);
    const dr = draft(d.id);
    const errs = problems(dr);
    if (errs.length) bad(errs.join(' '));
    const calc = compute(d, dr);
    const scope = str(b.scope, 4000);
    const days = rules().validity_days;
    const validUntil = isDate(b.valid_until) ? b.valid_until : addDays(brToday(), days);
    const version = (quotesOf(d.id)[0]?.version || 0) + 1;
    // O que o cliente vê e assina: sem custo, taxa, gordura nem fornecedor
    const client = { code: d.code, version, client: d.client_name, requester: d.requester, title: d.title, uf: d.uf, city: d.city, place: d.place, scope, valid_until: validUntil,
      lines: calc.lines.map((l) => ({ description: l.description, quantity: l.quantity, unit_price: l.unit_price, total: l.total, lead_time: l.lead_time })),
      extras: calc.extras.map((e) => ({ label: e.label, description: e.description, total: e.total })), total: calc.total };
    const snapshot = JSON.stringify({ client, internal: calc, options: dr.items.map((i) => ({ item: i.description, justification: i.justification, options: i.options.map((o) => ({ supplier: o.supplier, unit_cost: o.unit_cost, lead_time: o.lead_time, payment: o.payment, chosen: o.id === i.chosen_id })) })) });
    const id = uid();
    db.prepare(`INSERT INTO quotes (id, demand_id, version, status, rate, fat, total, cost, snapshot, hash, scope, valid_until, doubt, created_by, created_at)
      VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, d.id, version, calc.rate, calc.fat, calc.total, calc.cost, snapshot, sha256(JSON.stringify(client)), scope, validUntil, b.doubt ? 1 : 0, user.id, now());
    const q = quoteOf(id);
    log(d.id, user.id, 'quote_submitted', { version, total: calc.total, direction: needsDirection(q) });
    notify(approverIds(needsDirection(q)), user.id, d, 'quote_pending', `pediu aprovação do orçamento v${version} da demanda ${label(d)}: ${fmt(calc.total)}${needsDirection(q) ? ' (precisa da direção)' : ''}`);
    return out(d.id, user);
  });

  route('POST', '/api/quotes/:id/decide', async ({ req, params, user }) => {
    const q = quoteOf(params.id);
    const d = getDemand(q.demand_id);
    const b = await readJson(req);
    if (q.status !== 'pending') bad('Este orçamento não está aguardando aprovação.');
    if (!isApprover(user)) forbid('Só quem aprova orçamentos pode decidir.');
    if (needsDirection(q) && !isAdmin(user)) forbid('Este orçamento precisa da aprovação da direção (acima do limite ou marcado como dúvida).');
    const approve = b.decision === 'approve';
    const note = str(b.note, 500);
    if (!approve && !note) bad('Escreva o que precisa ser ajustado.');
    db.prepare('UPDATE quotes SET status = ?, decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ?').run(approve ? 'approved' : 'returned', user.id, now(), note, q.id);
    log(d.id, user.id, approve ? 'quote_approved' : 'quote_returned', { version: q.version, total: q.total, note });
    notify([q.created_by, d.owner_id], user.id, d, 'quote_decided', `${approve ? 'aprovou' : 'devolveu'} o orçamento v${q.version} da demanda ${label(d)}${note ? `: ${note}` : ''}`);
    // Aprovado: a demanda segue sozinha para Aprovação do cliente
    if (approve && d.stage === 'orcamento' && core.stageIdx(d, 'aprovacao') >= 0) { try { moveDemand(user, d.id, 'aprovacao'); } catch (e) { console.warn('[orcamento] avanço', e.message); } }
    return out(d.id, user);
  });
  // Quem enviou pode retirar da aprovação para corrigir
  route('POST', '/api/quotes/:id/withdraw', ({ params, user }) => {
    const q = quoteOf(params.id);
    const d = getDemand(q.demand_id);
    if (q.status === 'pending') {
      db.prepare("UPDATE quotes SET status = 'returned', decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ?").run(user.id, now(), 'Retirado da aprovação por quem enviou', q.id);
      log(d.id, user.id, 'quote_returned', { version: q.version, note: 'retirado da aprovação' });
    } else if (q.status === 'sent') {
      db.prepare("UPDATE quotes SET status = 'approved', token = NULL, sent_at = NULL WHERE id = ?").run(q.id);
      log(d.id, user.id, 'quote_unsent', { version: q.version });
    } else bad('Não há envio para cancelar neste orçamento.');
    return out(d.id, user);
  });

  // Nova versão de um orçamento já aprovado (antes de ir ao cliente): libera a edição e a demanda volta para Orçamento
  route('POST', '/api/quotes/:id/reopen', ({ params, user }) => {
    const q = quoteOf(params.id);
    const d = getDemand(q.demand_id);
    if (q.status !== 'approved') bad('Só um orçamento aprovado e ainda não enviado ao cliente pode ser reaberto.');
    if (quotesOf(d.id)[0].id !== q.id) bad('Existe uma versão mais nova deste orçamento.');
    db.prepare("UPDATE quotes SET status = 'returned', decision_note = ? WHERE id = ?").run('Reaberto para nova versão', q.id);
    log(d.id, user.id, 'quote_returned', { version: q.version, note: 'reaberto para nova versão' });
    if (d.status === 'open' && d.stage === 'aprovacao') { try { moveDemand(user, d.id, 'orcamento', 'Orçamento reaberto para nova versão'); } catch (e) { console.warn('[orcamento] volta', e.message); } }
    return out(d.id, user);
  });

  // ---------- aceite do cliente ----------
  const linkOf = (req, q) => `${publicUrl(req)}/aceite/${q.token}`;
  route('POST', '/api/quotes/:id/send', async ({ req, params, user }) => {
    const q = quoteOf(params.id);
    const d = getDemand(q.demand_id);
    if (!['approved', 'sent'].includes(q.status)) bad('Só um orçamento aprovado internamente pode ir para o cliente.');
    if (quotesOf(d.id)[0].id !== q.id) bad('Existe uma versão mais nova deste orçamento.');
    if (q.valid_until < brToday()) bad('A validade deste orçamento venceu. Envie uma nova versão para aprovação.');
    if (q.status === 'approved') {
      db.prepare("UPDATE quotes SET status = 'sent', token = ?, sent_by = ?, sent_at = ? WHERE id = ?").run(crypto.randomBytes(24).toString('base64url'), user.id, now(), q.id);
      log(d.id, user.id, 'quote_sent', { version: q.version });
      changed(d.id);
    }
    return { link: linkOf(req, quoteOf(q.id)), valid_until: q.valid_until, demand: core.detail(d.id, user) };
  });

  // Envio do código por e-mail: só quando houver um serviço configurado (RESEND_API_KEY e MAIL_FROM)
  function mailer() {
    const key = process.env.RESEND_API_KEY, from = process.env.MAIL_FROM;
    if (!key || !from) return null;
    return async (to, subject, text) => {
      const r = await fetch(process.env.RESEND_API_URL || 'https://api.resend.com/emails', { method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ from, to: [to], subject, text }) });
      if (!r.ok) throw new Error(`e-mail: ${r.status} ${(await r.text()).slice(0, 200)}`);
    };
  }
  const hits = new Map();
  const throttle = (key, max = 20) => {
    const t = Date.now(), list = (hits.get(key) || []).filter((x) => t - x < 15 * 60_000);
    if (list.length >= max) throw new HttpError(429, 'Muitas tentativas. Tente novamente em alguns minutos.');
    list.push(t); hits.set(key, list);
  };
  const byToken = (token) => {
    const q = db.prepare('SELECT * FROM quotes WHERE token = ?').get(String(token || '')) || missing('Este link não é válido. Peça um novo à MK9.');
    return q;
  };
  const publicView = (q) => {
    const snap = JSON.parse(q.snapshot).client;
    const acc = q.acceptance ? JSON.parse(q.acceptance) : null;
    const expired = q.status === 'sent' && q.valid_until < brToday();
    return { status: expired ? 'expired' : q.status, quote: snap, hash: q.hash, verification: mailer() ? 'email' : 'none',
      mockups: filesOf(q.demand_id).filter((f) => f.kind === 'mockup').map((f) => ({ id: f.id, filename: f.filename, image: /^image\/(png|jpe?g|gif|webp)$/.test(f.mime) })),
      acceptance: acc && { name: acc.name, role: acc.role, email: acc.email, email_verified: acc.email_verified, at: acc.at },
      answered_at: q.answered_at };
  };
  const emailOk = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
  const openOnly = (q) => {
    if (q.status !== 'sent') bad(q.status === 'accepted' ? 'Este orçamento já foi aceito.' : 'Este orçamento não está mais aguardando resposta.');
    if (q.valid_until < brToday()) bad('A validade deste orçamento venceu. Peça um novo à MK9.');
  };

  route('GET', '/api/public/quotes/:token', ({ params, req }) => { throttle('v:' + clientIp(req), 120); return publicView(byToken(params.token)); }, { auth: false });
  route('GET', '/api/public/quotes/:token/files/:file', ({ params, res }) => {
    const q = byToken(params.token);
    const f = db.prepare("SELECT * FROM demand_files WHERE id = ? AND demand_id = ? AND kind = 'mockup'").get(params.file, q.demand_id) || missing('Arquivo não encontrado');
    return sendFile(res, f, true);
  }, { auth: false });
  route('POST', '/api/public/quotes/:token/code', async ({ params, req }) => {
    throttle('c:' + clientIp(req), 8);
    const q = byToken(params.token); openOnly(q);
    const b = await readJson(req);
    const email = str(b.email, 160).toLowerCase();
    if (!emailOk(email)) bad('Informe um e-mail válido.');
    const send = mailer();
    if (!send) return { verification: 'none' };
    const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    db.prepare(`INSERT INTO quote_codes (quote_id, email, code_hash, expires_at, attempts) VALUES (?, ?, ?, ?, 0)
      ON CONFLICT(quote_id, email) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0`).run(q.id, email, sha256(q.id + code), new Date(Date.now() + 15 * 60_000).toISOString());
    const snap = JSON.parse(q.snapshot).client;
    try { await send(email, `Código para o aceite do orçamento ${snap.code}`, `Seu código para confirmar o aceite do orçamento ${snap.code} da MK9 é ${code}.\n\nEle vale por 15 minutos. Se você não pediu este código, ignore esta mensagem.`); }
    catch (e) { console.error('[aceite]', e.message); throw new HttpError(502, 'Não foi possível enviar o código agora. Tente de novo em instantes.'); }
    return { verification: 'email' };
  }, { auth: false });
  route('POST', '/api/public/quotes/:token/accept', async ({ params, req }) => {
    throttle('a:' + clientIp(req), 15);
    const q = byToken(params.token); openOnly(q);
    const b = await readJson(req);
    const name = str(b.name, 120), role = str(b.role, 120), email = str(b.email, 160).toLowerCase();
    if (name.split(/\s+/).length < 2) bad('Informe seu nome completo.');
    if (!role) bad('Informe seu cargo.');
    if (!emailOk(email)) bad('Informe um e-mail válido.');
    if (b.agree !== true) bad('Marque a confirmação do aceite.');
    let verified = false;
    if (mailer()) {
      const c = db.prepare('SELECT * FROM quote_codes WHERE quote_id = ? AND email = ?').get(q.id, email);
      if (!c || c.expires_at < now()) bad('O código venceu. Peça um novo.');
      if (c.attempts >= 5) bad('Muitas tentativas. Peça um novo código.');
      if (c.code_hash !== sha256(q.id + str(String(b.code ?? ''), 10))) { db.prepare('UPDATE quote_codes SET attempts = attempts + 1 WHERE quote_id = ? AND email = ?').run(q.id, email); bad('Código incorreto.'); }
      verified = true;
    }
    const d = getDemand(q.demand_id);
    const at = now();
    const acceptance = { name, role, email, email_verified: verified, at, ip: clientIp(req), user_agent: str(req.headers['user-agent'] || '', 300), hash: q.hash, version: q.version };
    tx(() => {
      db.prepare("UPDATE quotes SET status = 'accepted', acceptance = ?, answered_at = ? WHERE id = ? AND status = 'sent'").run(JSON.stringify(acceptance), at, q.id);
      db.prepare('UPDATE demands SET sold_value = ?, updated_at = ? WHERE id = ?').run(q.total, at, d.id);
      db.prepare('DELETE FROM quote_codes WHERE quote_id = ?').run(q.id);
      log(d.id, null, 'quote_accepted', { version: q.version, total: q.total, name, role, email_verified: verified });
    });
    for (const fn of core.onAccepted) { try { fn(d, q); } catch (e) { console.error('[aceite] itens', e); } }
    notify([d.owner_id, q.sent_by, q.created_by], null, d, 'quote_accepted', `O cliente aceitou o orçamento v${q.version} da demanda ${label(d)} (${name}, ${role})`);
    if (d.status === 'open' && (d.stage === 'aprovacao' || (d.stage === 'orcamento' && core.stageIdx(d, 'aprovacao') < 0))) { try { moveDemand({ id: null }, d.id, 'next'); } catch (e) { console.warn('[aceite] avanço', e.message); } }
    changed(d.id);
    return publicView(quoteOf(q.id));
  }, { auth: false });
  route('POST', '/api/public/quotes/:token/respond', async ({ params, req }) => {
    throttle('a:' + clientIp(req), 15);
    const q = byToken(params.token); openOnly(q);
    const b = await readJson(req);
    const refuse = b.action === 'refuse';
    const comment = str(b.comment, 1500) || bad(refuse ? 'Conte o motivo da recusa.' : 'Descreva o ajuste que você precisa.');
    const name = str(b.name, 120) || bad('Informe seu nome.');
    const d = getDemand(q.demand_id);
    db.prepare('UPDATE quotes SET status = ?, client_comment = ?, answered_at = ? WHERE id = ?').run(refuse ? 'refused' : 'adjust', `${name}: ${comment}`, now(), q.id);
    log(d.id, null, refuse ? 'quote_refused' : 'quote_adjust', { version: q.version, name, comment });
    notify([d.owner_id, q.sent_by, q.created_by], null, d, 'quote_answered', `O cliente ${refuse ? 'recusou' : 'pediu ajuste n'}o orçamento v${q.version} da demanda ${label(d)}: ${comment.slice(0, 160)}`);
    // Volta para Orçamento, para revisar e mandar nova versão (ou mover para Não aprovados)
    if (d.status === 'open' && d.stage === 'aprovacao') { try { moveDemand({ id: null }, d.id, 'orcamento', refuse ? 'Cliente recusou o orçamento' : 'Cliente pediu ajuste no orçamento'); } catch (e) { console.warn('[aceite] volta', e.message); } }
    changed(d.id);
    return publicView(quoteOf(q.id));
  }, { auth: false });

  // Comprovante do aceite (uso interno, para imprimir ou salvar em PDF)
  route('GET', '/api/quotes/:id/receipt', ({ params }) => {
    const q = quoteOf(params.id);
    if (q.status !== 'accepted') bad('Este orçamento ainda não foi aceito.');
    return { quote: JSON.parse(q.snapshot).client, acceptance: JSON.parse(q.acceptance), hash: q.hash, hash_ok: sha256(JSON.stringify(JSON.parse(q.snapshot).client)) === q.hash };
  });

  // ---------- arquivos da demanda (mockup, briefing, evidências…) ----------
  function sendFile(res, f, inlineOk) {
    const file = path.join(uploadDir, 'd_' + f.id);
    if (!fs.existsSync(file)) missing('Arquivo não encontrado');
    const inline = inlineOk && /^image\/(png|jpe?g|gif|webp)$/.test(f.mime);
    res.writeHead(200, { 'Content-Type': inline ? f.mime : 'application/octet-stream', 'Content-Length': f.size,
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.filename)}`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=3600' });
    fs.createReadStream(file).pipe(res);
    return undefined;
  }
  route('POST', '/api/demands/:id/files', async ({ req, params, user, url }) => {
    const d = getDemand(params.id);
    const kind = FILE_KINDS[url.searchParams.get('kind')] ? url.searchParams.get('kind') : 'outro';
    const filename = str(decodeURIComponent(req.headers['x-filename'] || 'arquivo'), 200).replace(/[\\/]/g, '_') || 'arquivo';
    const mime = str(req.headers['content-type'] || 'application/octet-stream', 100);
    const buf = await readBody(req, maxUpload);
    if (!buf.length) bad('Arquivo vazio');
    const id = uid();
    fs.writeFileSync(path.join(uploadDir, 'd_' + id), buf);
    db.prepare('INSERT INTO demand_files (id, demand_id, kind, filename, mime, size, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, d.id, kind, filename, mime, buf.length, user.id, now());
    log(d.id, user.id, 'file', { filename, kind });
    return out(d.id, user);
  });
  route('GET', '/api/demand-files/:id', ({ params, res, url }) => {
    const f = db.prepare('SELECT * FROM demand_files WHERE id = ?').get(params.id) || missing('Arquivo não encontrado');
    return sendFile(res, f, url.searchParams.get('inline') === '1');
  });
  route('DELETE', '/api/demand-files/:id', ({ params, user }) => {
    const f = db.prepare('SELECT * FROM demand_files WHERE id = ?').get(params.id) || missing('Arquivo não encontrado');
    if (f.user_id !== user.id && !isAdmin(user)) forbid('Só quem anexou (ou um administrador) pode remover o arquivo');
    db.prepare('DELETE FROM demand_files WHERE id = ?').run(f.id);
    fs.rm(path.join(uploadDir, 'd_' + f.id), () => {});
    log(f.demand_id, user.id, 'file_removed', { filename: f.filename, kind: f.kind });
    return out(f.demand_id, user);
  });

  core.cleanups.push((demandId) => {
    for (const f of filesOf(demandId)) fs.rm(path.join(uploadDir, 'd_' + f.id), () => {});
    db.prepare('DELETE FROM quote_options WHERE item_id IN (SELECT id FROM quote_items WHERE demand_id = ?)').run(demandId);
    db.prepare('DELETE FROM quote_codes WHERE quote_id IN (SELECT id FROM quotes WHERE demand_id = ?)').run(demandId);
    for (const t of ['quote_items', 'quote_extras', 'quotes', 'demand_files']) db.prepare(`DELETE FROM ${t} WHERE demand_id = ?`).run(demandId);
  });

  return { compute, rules, seesMargin, isApprover, rateFor };
}
