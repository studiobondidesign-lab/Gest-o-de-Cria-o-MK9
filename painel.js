// Painel da operação (Fase 6 da esteira MK9 360): farol por setor, gargalos por etapa, entregas no prazo,
// taxa de aprovação de orçamentos, carga por cliente e por pessoa, e dinheiro (só para quem vê margem).
import { SECTORS } from './esteira.js';

const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);
const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

export function setupPainel({ db, route, core, quote }) {
  const { brToday, addDays, setting } = core;
  const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);

  route('GET', '/api/esteira/dashboard', ({ user, url }) => {
    const today = brToday(), soonLimit = addDays(today, Number(setting('alert_days', '2')) || 2);
    const money = quote.seesMargin(user);
    const months = [];
    for (let i = 5, d = new Date(today + 'T12:00:00Z'); i >= 0; i--) { const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1)); months.push(x.toISOString().slice(0, 7)); }
    const month = /^\d{4}-\d{2}$/.test(url.searchParams.get('month') || '') ? url.searchParams.get('month') : today.slice(0, 7);
    const all = db.prepare(`SELECT d.*, c.name client_name, c.rate client_rate, (SELECT due_date FROM demand_deadlines x WHERE x.demand_id = d.id AND x.stage = d.stage) stage_due
      FROM demands d JOIN clients c ON c.id = d.client_id`).all();
    const open = all.filter((d) => d.status === 'open');
    const state = (d) => ((d.stage_due && d.stage_due < today) || d.client_deadline < today ? 'late' : (d.stage_due || d.client_deadline) <= soonLimit ? 'soon' : 'ok');
    const count = (rows) => ({ total: rows.length, ok: rows.filter((d) => state(d) === 'ok').length, soon: rows.filter((d) => state(d) === 'soon').length, late: rows.filter((d) => state(d) === 'late').length });

    // Farol e gargalos por setor e etapa
    const sectors = Object.entries(SECTORS).map(([id, s]) => {
      const rows = open.filter((d) => d.sector === id);
      return { id, name: s.name, ...count(rows), stages: s.stages.map((st) => {
        const inStage = rows.filter((d) => d.stage === st.id);
        return { id: st.id, name: st.name, color: st.color, count: inStage.length, late: inStage.filter((d) => state(d) === 'late').length,
          avg_days: inStage.length ? Math.round(inStage.reduce((t, d) => t + Math.max(0, days(d.stage_since, new Date().toISOString())), 0) / inStage.length) : 0 };
      }) };
    });

    // Indicadores do mês escolhido
    const inMonth = (v) => (v || '').slice(0, 7) === month;
    const created = all.filter((d) => inMonth(d.requested_at));
    const delivered = all.filter((d) => d.status === 'done' && inMonth(d.closed_at));
    const onTime = delivered.filter((d) => d.closed_at.slice(0, 10) <= d.client_deadline);
    const lead = delivered.length ? Math.round(delivered.reduce((t, d) => t + Math.max(0, days(d.requested_at, d.closed_at.slice(0, 10))), 0) / delivered.length) : null;
    const quotes = has('quotes') ? db.prepare("SELECT status, answered_at, total FROM quotes WHERE answered_at IS NOT NULL").all().filter((q) => inMonth(q.answered_at)) : [];
    const accepted = quotes.filter((q) => q.status === 'accepted').length, refused = quotes.filter((q) => q.status === 'refused').length;
    const rejected = all.filter((d) => d.status === 'rejected' && inMonth(d.updated_at)).length;

    // Série dos últimos seis meses
    const series = months.map((m) => {
      const done = all.filter((d) => d.status === 'done' && (d.closed_at || '').slice(0, 7) === m);
      const row = { month: m, created: all.filter((d) => d.requested_at.slice(0, 7) === m).length, delivered: done.length };
      if (money) row.sold = r2(all.filter((d) => d.sold_value != null && d.requested_at.slice(0, 7) === m).reduce((t, d) => t + d.sold_value, 0));
      return row;
    });

    // Por cliente e por pessoa
    const group = (rows, key) => { const m = new Map(); for (const d of rows) { const k = d[key] || ''; if (!m.has(k)) m.set(k, []); m.get(k).push(d); } return m; };
    const clients = [...group(all, 'client_id')].map(([id, rows]) => {
      const o = rows.filter((d) => d.status === 'open');
      const row = { id, name: rows[0].client_name, open: o.length, late: o.filter((d) => state(d) === 'late').length, delivered: rows.filter((d) => d.status === 'done' && inMonth(d.closed_at)).length };
      if (money) row.sold = r2(rows.filter((d) => d.sold_value != null && inMonth(d.requested_at)).reduce((t, d) => t + d.sold_value, 0));
      return row;
    }).filter((c) => c.open || c.delivered || c.sold).sort((a, b) => b.open - a.open || b.delivered - a.delivered);
    const owners = [...group(open, 'owner_id')].map(([id, rows]) => ({ id: id || null, ...count(rows) })).sort((a, b) => b.total - a.total);

    // Operação: pagamentos, logística e diárias em aberto
    const one = (sql, ...a) => db.prepare(sql).get(...a);
    const ops = {
      payments_pending: has('payments') ? r2(one("SELECT COALESCE(SUM(amount + adjust), 0) v FROM payments WHERE status = 'pendente'").v) : 0,
      payments_late: has('payments') ? r2(one("SELECT COALESCE(SUM(amount + adjust), 0) v FROM payments WHERE status = 'pendente' AND due_date < ?", today).v) : 0,
      logistics_pending: has('logistics') ? one("SELECT COUNT(*) n FROM logistics WHERE status = 'pendente'").n : 0,
      logistics_late: has('logistics') ? one("SELECT COUNT(*) n FROM logistics WHERE status = 'pendente' AND date IS NOT NULL AND date < ?", today).n : 0,
      in_field: has('logistics') ? one("SELECT COUNT(*) n FROM logistics WHERE status = 'pendente' AND kind = 'recolha' AND date IS NULL").n : 0,
      shifts_pending: has('action_shifts') ? r2(one("SELECT COALESCE(SUM(value), 0) v FROM action_shifts WHERE pay_status = 'pendente' AND status != 'faltou'").v) : 0,
    };

    // Dinheiro do mês (pelo mês do pedido), só para quem vê margem
    let finance = null;
    if (money) {
      const sold = all.filter((d) => d.sold_value != null && inMonth(d.requested_at));
      const ids = sold.map((d) => d.id);
      const sum = (table, expr, where = '') => (ids.length && has(table) ? db.prepare(`SELECT COALESCE(SUM(${expr}), 0) v FROM ${table} WHERE demand_id IN (${ids.map(() => '?').join(',')}) ${where}`).get(...ids).v : 0);
      const total = r2(sold.reduce((t, d) => t + d.sold_value, 0));
      const tax = r2(sold.reduce((t, d) => t + d.sold_value * (d.client_rate ?? quote.rules().default_rate) / 100, 0));
      const cost = r2(sum('demand_items', 'cost', "AND status != 'cancelado'") + sum('logistics', 'daily + km * km_rate') + sum('action_shifts', 'value', "AND status != 'faltou'") + sum('action_cash', 'value'));
      finance = { sold: total, tax, cost, margin: r2(total - tax - cost), margin_pct: total ? r2(((total - tax - cost) / total) * 100) : 0, demands: sold.length };
    }

    return { today, month, months, sectors, open: count(open),
      kpis: { created: created.length, delivered: delivered.length, on_time_pct: pct(onTime.length, delivered.length), lead_days: lead, quotes_answered: accepted + refused, accept_pct: pct(accepted, accepted + refused), rejected },
      series, clients, owners, ops, finance,
      late: open.filter((d) => state(d) === 'late').sort((a, b) => (a.client_deadline < b.client_deadline ? -1 : 1)).slice(0, 12)
        .map((d) => ({ id: d.id, code: d.code, title: d.title, client_name: d.client_name, sector: d.sector, stage: d.stage, due: d.stage_due && d.stage_due < today ? d.stage_due : d.client_deadline, owner_id: d.owner_id })) };
  });
}
