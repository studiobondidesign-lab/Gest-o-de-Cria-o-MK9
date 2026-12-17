// Fase 4 da esteira: itens e fornecedores, pagamentos e logística. Na ficha da demanda e nas telas Fornecedores, Pagamentos e Logística.
import { esc, icon, api, toast, fail, dialog, confirmDialog, today } from './ui.js';
import { S, userById } from './app.js';
import { brl } from './orcamento.js';

export const PROD_ROUTES = ['fornecedores', 'pagamentos', 'logistica'];
export const PROD_EVENTS = {
  items_seeded: (e) => `Orçamento aceito virou ${e.data.count} ${e.data.count === 1 ? 'item' : 'itens'} de produção`,
  item_added: (e) => `Item adicionado: ${e.data.description}`, item_removed: (e) => `Item removido: ${e.data.description}`,
  item_status: (e) => `Item "${e.data.description}": ${({ pendente: 'pendente', producao: 'em produção', concluido: 'concluído', cancelado: 'cancelado' })[e.data.to] || e.data.to}`,
  payment_requested: (e) => `Pedido de pagamento de ${brl(e.data.amount)} para ${e.data.supplier}, vencimento ${short(e.data.due_date)}`,
  payment_paid: (e) => `Pagamento de ${brl(e.data.amount)} feito para ${e.data.supplier}`, payment_unpaid: (e) => `Pagamento de ${brl(e.data.amount)} desfeito`,
  payment_removed: (e) => `Pedido de pagamento de ${brl(e.data.amount)} removido`,
  logistics_added: (e) => `${e.data.kind === 'recolha' ? 'Recolha' : 'Entrega'} ${e.data.auto ? 'aberta sozinha, porque o material volta' : 'programada'}${e.data.place ? `: ${e.data.place}` : ''}`,
  logistics_done: (e) => `${e.data.kind === 'recolha' ? 'Recolha feita' : 'Entrega feita'}${e.data.place ? `: ${e.data.place}` : ''}`,
  logistics_reopened: (e) => `${e.data.kind === 'recolha' ? 'Recolha' : 'Entrega'} reaberta`, logistics_removed: (e) => `${e.data.kind === 'recolha' ? 'Recolha' : 'Entrega'} removida`,
};

const short = (d) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}` : '');
const num = (n) => String(n ?? '').replace('.', ',');
const first = (id) => (userById(id)?.name || '').split(' ')[0];
const pill = (label, color) => `<span class="status-pill" style="--c:${color}"><span class="dot"></span>${esc(label)}</span>`;
const ITEM_COLOR = { pendente: 'var(--text-faint)', producao: 'var(--mk9-sky)', concluido: 'var(--success)', cancelado: 'var(--danger)' };
const opts = (map, value) => Object.entries(map).map(([k, l]) => `<option value="${k}" ${k === value ? 'selected' : ''}>${esc(l)}</option>`).join('');
const userOpts = (value) => `<option value="">Sem responsável</option>${S.users.filter((u) => u.active !== 0 || u.id === value).map((u) => `<option value="${u.id}" ${u.id === value ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}`;

let ctx = { refresh: async () => {}, cfg: () => null };
let cur = null; // demanda aberta na ficha
const P = () => ctx.cfg().prod;
const run = async (fn, msg) => { try { await fn(); if (msg) toast(msg); await ctx.refresh(); return true; } catch (e) { fail(e); return false; } };

// ---------- na ficha ----------
const stageAt = (d, id) => { const sts = ctx.cfg().sectors[d.sector].stages, i = sts.findIndex((s) => s.id === id); return i < 0 ? true : d.status === 'done' || sts.findIndex((s) => s.id === d.stage) >= i; };

function itemsHtml(d) {
  const p = d.prod, items = d.items;
  const sum = [['Custo dos itens', brl(p.cost)]];
  if (p.logistics_cost) sum.push(['Logística', brl(p.logistics_cost)]);
  if (p.sold_value != null) sum.push(['Vendido ao cliente', brl(p.sold_value)]);
  if (p.margin !== undefined) sum.push(['Margem', `${brl(p.margin)} · ${num(p.margin_pct)}%`]);
  return `<section class="pr"><h3 class="h-card es-sec">Itens e fornecedores <span class="faint caption">${items.length}</span></h3>
    ${items.length ? `<div class="pr-items">${items.map((i) => `<div class="pr-item ${i.status}">
      <input class="input input-sm pr-desc" value="${esc(i.description)}" data-pr-item="${i.id}" data-f="description" aria-label="Descrição do item">
      <input class="input input-sm" value="${esc(i.supplier || '')}" list="pr-suppliers" placeholder="Fornecedor" data-pr-item="${i.id}" data-f="supplier" aria-label="Fornecedor" title="${esc([i.supplier_contact, i.supplier_phone].filter(Boolean).join(' · '))}">
      <input class="input input-sm pr-num" value="${num(i.quantity)}" inputmode="decimal" data-pr-item="${i.id}" data-f="quantity" placeholder="Qtd" aria-label="Quantidade" title="Quantidade">
      <input class="input input-sm pr-money" value="${i.cost ? num(i.cost.toFixed(2)) : ''}" placeholder="Custo" inputmode="decimal" data-pr-item="${i.id}" data-f="cost" aria-label="Custo total do item">
      <input class="input input-sm" type="date" value="${esc(i.due_date || '')}" data-pr-item="${i.id}" data-f="due_date" aria-label="Prazo combinado com o fornecedor" title="Prazo combinado">
      <select class="select input input-sm" data-pr-item="${i.id}" data-f="status" aria-label="Situação do item" style="--c:${ITEM_COLOR[i.status]}">${opts(P().item_status, i.status)}</select>
      <span class="pr-item-foot">${i.pay_state === 'pago' ? pill('Pago', 'var(--success)') : i.pay_state === 'pendente' ? pill('Pagamento pedido', 'var(--warning)')
    : `<button class="btn btn-text btn-sm" data-pr="pay-new" data-item="${i.id}">Pedir pagamento</button>`}
        <button class="icon-btn" data-pr="item-del" data-id="${i.id}" aria-label="Remover item" title="Remover item">${icon('trash', 'sm')}</button></span></div>`).join('')}</div>` : '<p class="muted" style="margin:0">Quando o cliente aceita o orçamento, os itens entram aqui sozinhos. Você também pode lançar à mão.</p>'}
    <form class="pr-add" data-pr-form="item"><input class="input input-sm" name="description" placeholder="Novo item" required aria-label="Novo item">
      <input class="input input-sm" name="supplier" list="pr-suppliers" placeholder="Fornecedor" aria-label="Fornecedor"><input class="input input-sm" name="cost" placeholder="Custo" inputmode="decimal" aria-label="Custo">
      <button class="btn btn-ghost btn-sm" type="submit">${icon('plus', 'sm')}Item</button></form>
    <datalist id="pr-suppliers">${[...P().suppliers].sort((a, b) => Number(b.ufs.includes(d.uf)) - Number(a.ufs.includes(d.uf))).map((s) => `<option value="${esc(s.name)}">${esc(s.ufs.replaceAll(',', ', '))}</option>`).join('')}</datalist>
    ${items.length || p.sold_value != null ? `<div class="oq-totals">${sum.map(([k, v]) => `<div><span class="muted">${esc(k)}</span><span>${esc(v)}</span></div>`).join('')}</div>` : ''}
  </section>`;
}

const fileLink = (id, label) => (id ? `<a class="pr-link" href="/api/demand-files/${id}?inline=1" target="_blank" rel="noopener">${icon('paperclip', 'sm')}${label}</a>` : '');
function payRowHtml(p, { queue = false } = {}) {
  const late = p.status === 'pendente' && p.due_date < today();
  const total = p.total ?? p.amount + p.adjust;
  return `<div class="pr-pay ${p.status} ${late ? 'late' : ''}" ${queue ? `data-demand="${p.demand_id}" tabindex="0"` : ''}>
    <span class="pr-pay-due"><b>${short(p.due_date)}</b>${p.days_late ? `<span class="caption">${p.days_late} ${p.days_late === 1 ? 'dia' : 'dias'} de atraso</span>` : late ? '<span class="caption">atrasado</span>' : ''}</span>
    <span style="min-width:0"><b class="ellipsis" style="display:block">${esc(p.supplier || 'Fornecedor')}</b>
      <span class="caption muted ellipsis" style="display:block">${queue ? `<span class="es-mono">${esc(p.code)}</span> · ${esc(p.client_name)} · ${esc(p.item || p.title)}` : esc([P().pay_methods[p.method], p.note].filter(Boolean).join(' · '))}</span>
      ${queue && (p.pay_info || p.note) ? `<span class="caption muted" style="display:block;overflow-wrap:anywhere">${esc([P().pay_methods[p.method], p.pay_info, p.note].filter(Boolean).join(' · '))}</span>` : ''}
      <span class="pr-links">${fileLink(p.bill_file, 'Boleto')}${fileLink(p.receipt_file, 'Comprovante')}</span></span>
    <span class="pr-pay-val"><b>${brl(total)}</b>${p.adjust ? `<span class="caption muted">inclui ${brl(p.adjust)} de reajuste</span>` : ''}</span>
    <span class="pr-pay-act">${p.status === 'pago' ? `${pill(`Pago em ${short(p.paid_at)}`, 'var(--success)')}${S.me.role === 'admin' ? `<button class="btn btn-text btn-sm" data-pr="pay-undo" data-id="${p.id}">Desfazer</button>` : ''}`
    : `${P().can_pay ? `<button class="btn btn-primary btn-sm" data-pr="pay-do" data-id="${p.id}" data-demand-id="${p.demand_id}">Marcar como pago</button>` : pill('Na fila', 'var(--warning)')}
        ${P().can_pay ? `<button class="btn btn-text btn-sm" data-pr="pay-adjust" data-id="${p.id}" data-v="${p.adjust}">Reajuste</button>` : ''}
        ${p.requested_by === S.me.id || S.me.role === 'admin' ? `<button class="icon-btn" data-pr="pay-del" data-id="${p.id}" aria-label="Remover pedido de pagamento" title="Remover pedido">${icon('trash', 'sm')}</button>` : ''}`}</span></div>`;
}
function paymentsHtml(d) {
  return `<section class="pr"><div class="pr-sec-head"><h3 class="h-card es-sec">Pagamentos <span class="faint caption">${d.payments.length}</span></h3>
      <button class="btn btn-ghost btn-sm" data-pr="pay-new">${icon('plus', 'sm')}Pedir pagamento</button></div>
    ${d.payments.length ? `<div class="pr-pays">${d.payments.map((p) => payRowHtml(p)).join('')}</div>` : '<p class="muted" style="margin:0">Nenhum pedido de pagamento. O pedido entra na fila de Pagamentos, por vencimento.</p>'}</section>`;
}

function logRowHtml(l, { board = false } = {}) {
  const late = l.status === 'pendente' && l.date && l.date < today(), isToday = l.status === 'pendente' && l.date === today();
  const meta = [P().log_modes[l.mode], first(l.owner_id), l.tracking && `Rastreio ${l.tracking}`, l.cost ? `${brl(l.cost)}${l.km ? ` (${num(l.km)} km)` : ''}` : '', l.returnable ? 'material volta' : '', l.note].filter(Boolean);
  return `<div class="pr-log ${l.status} ${late ? 'late' : ''}" ${board ? `data-demand="${l.demand_id}" tabindex="0"` : ''}>
    <span class="pr-pay-due"><b>${l.date ? short(l.date) : 'Sem data'}</b><span class="caption">${late ? 'atrasada' : isToday ? 'hoje' : ''}</span></span>
    <span style="min-width:0">${pill(P().log_kinds[l.kind], l.kind === 'recolha' ? 'var(--warning)' : 'var(--mk9-sky)')} <b>${esc(l.place || 'Local a definir')}</b>
      <span class="caption muted" style="display:block;overflow-wrap:anywhere">${board ? `<span class="es-mono">${esc(l.code)}</span> · ${esc(l.client_name)} · ${esc(l.uf)} · ` : ''}${esc(l.material)}${meta.length ? ` · ${esc(meta.join(' · '))}` : ''}</span></span>
    <span class="pr-pay-act">${l.status === 'feito' ? `${pill('Feita', 'var(--success)')}<button class="btn btn-text btn-sm" data-pr="log-undo" data-id="${l.id}">Reabrir</button>`
    : `<button class="btn btn-primary btn-sm" data-pr="log-done" data-id="${l.id}">${l.kind === 'recolha' ? 'Recolhido' : 'Entregue'}</button>`}
      <button class="btn btn-text btn-sm" data-pr="log-edit" data-id="${l.id}" data-row="${esc(JSON.stringify(l))}">Editar</button></span></div>`;
}
function logisticsHtml(d) {
  return `<section class="pr"><div class="pr-sec-head"><h3 class="h-card es-sec">Logística <span class="faint caption">${d.logistics.length}</span></h3>
      <span style="display:flex;gap:8px"><button class="btn btn-ghost btn-sm" data-pr="log-new" data-kind="entrega">${icon('plus', 'sm')}Entrega</button><button class="btn btn-ghost btn-sm" data-pr="log-new" data-kind="recolha">${icon('plus', 'sm')}Recolha</button></span></div>
    ${d.logistics.length ? `<div class="pr-pays">${d.logistics.map((l) => logRowHtml(l)).join('')}</div>` : '<p class="muted" style="margin:0">Nenhuma entrega ou recolha programada.</p>'}</section>`;
}

export function prodFichaHtml(d, cfg) {
  if (!d.items || !cfg.prod) return '';
  cur = d;
  const showItems = d.items.length || d.payments.length || stageAt(d, 'design');
  const showLog = d.logistics.length || showItems;
  return `${showItems ? itemsHtml(d) + paymentsHtml(d) : ''}${showLog ? logisticsHtml(d) : ''}`;
}

// ---------- diálogos ----------
const field = (label, html, cls = '') => `<div class="field ${cls}"><label>${esc(label)}</label>${html}</div>`;
const form = (title, body, ok) => `<h2 class="h-section">${esc(title)}</h2><form class="pr-form">${body}
  <div style="display:flex;gap:8px;justify-content:flex-end"><button type="button" class="btn btn-text" data-close>Cancelar</button><button class="btn btn-primary" type="submit">${esc(ok)}</button></div></form>`;
async function upload(demandId, file, kind) {
  if (file.size > 25 * 1024 * 1024) throw new Error(`${file.name} passa de 25 MB`);
  const d = await api('POST', `/api/demands/${demandId}/files?kind=${kind}`, file, { headers: { 'X-Filename': encodeURIComponent(file.name) } });
  return d.files.at(-1).id;
}

function payDialog(d, itemId) {
  const item = d.items.find((i) => i.id === itemId);
  dialog(form('Pedir pagamento', `
    ${d.items.length ? field('Item', `<select class="select input" name="item_id"><option value="">Sem item (despesa geral)</option>${d.items.filter((i) => i.status !== 'cancelado').map((i) => `<option value="${i.id}" ${i.id === itemId ? 'selected' : ''}>${esc(i.description)}</option>`).join('')}</select>`) : ''}
    ${field('Fornecedor', `<input class="input" name="supplier" list="pr-suppliers" value="${esc(item?.supplier || '')}" required>`)}
    <div class="es-grid">${field('Valor', `<input class="input" name="amount" inputmode="decimal" value="${item?.cost ? num(item.cost.toFixed(2)) : ''}" required>`)}
      ${field('Vencimento', `<input class="input" name="due_date" type="date" required>`)}
      ${field('Forma', `<select class="select input" name="method">${opts(P().pay_methods, 'boleto')}</select>`)}</div>
    ${field('Boleto ou cobrança (opcional)', '<input class="input pr-file" name="bill" type="file">')}
    ${field('Observação', '<input class="input" name="note" placeholder="Ex.: 50% de entrada">')}`, 'Enviar para a fila'), (m, close) => {
    const f = m.querySelector('form');
    f.elements.item_id?.addEventListener('change', () => { const it = d.items.find((i) => i.id === f.elements.item_id.value); if (it) { f.elements.supplier.value = it.supplier || ''; f.elements.amount.value = it.cost ? num(it.cost.toFixed(2)) : ''; } });
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = f.querySelector('[type=submit]'); btn.disabled = true;
      const ok = await run(async () => {
        const bill = f.elements.bill.files[0] ? await upload(d.id, f.elements.bill.files[0], 'pagamento') : undefined;
        await api('POST', `/api/demands/${d.id}/payments`, { item_id: f.elements.item_id?.value || undefined, supplier: f.elements.supplier.value, amount: f.elements.amount.value, due_date: f.elements.due_date.value, method: f.elements.method.value, note: f.elements.note.value, bill_file: bill });
      }, 'Pedido de pagamento enviado para a fila');
      if (ok) close(); else btn.disabled = false;
    });
  });
}
function paidDialog(id, demandId) {
  dialog(form('Marcar como pago', `${field('Data do pagamento', `<input class="input" name="paid_at" type="date" value="${today()}" required>`)}
    ${field('Comprovante (opcional)', '<input class="input pr-file" name="receipt" type="file">')}`, 'Confirmar pagamento'), (m, close) => {
    const f = m.querySelector('form');
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = f.querySelector('[type=submit]'); btn.disabled = true;
      const ok = await run(async () => {
        const receipt = f.elements.receipt.files[0] ? await upload(demandId, f.elements.receipt.files[0], 'comprovante') : undefined;
        await api('POST', `/api/payments/${id}/pay`, { paid_at: f.elements.paid_at.value, receipt_file: receipt });
      }, 'Pagamento registrado');
      if (ok) close(); else btn.disabled = false;
    });
  });
}
function logDialog(d, kind, row) {
  const l = row || { kind, mode: 'equipe', place: [d?.place, d?.city].filter(Boolean).join(', '), material: d?.title || '', date: '', owner_id: d?.owner_id || '', daily: 0, km: 0, tracking: '', returnable: false, note: '' };
  dialog(form(`${row ? 'Editar' : 'Programar'} ${l.kind === 'recolha' ? 'recolha' : 'entrega'}`, `
    <div class="es-grid">${field('Rota', `<select class="select input" name="mode">${opts(P().log_modes, l.mode)}</select>`)}${field('Data', `<input class="input" name="date" type="date" value="${esc(l.date || '')}">`)}
      ${field('Responsável', `<select class="select input" name="owner_id">${userOpts(l.owner_id)}</select>`)}</div>
    ${field('Local', `<input class="input" name="place" value="${esc(l.place)}" placeholder="Loja, endereço ou cidade">`)}
    ${field('Material', `<input class="input" name="material" value="${esc(l.material)}">`)}
    <div class="es-grid">${field('Diária (R$)', `<input class="input" name="daily" inputmode="decimal" value="${l.daily ? num(l.daily) : ''}">`)}
      ${field(`Quilometragem (R$ ${num(P().km_rate)} por km)`, `<input class="input" name="km" inputmode="decimal" value="${l.km ? num(l.km) : ''}">`)}
      ${field('Código de rastreio', `<input class="input" name="tracking" value="${esc(l.tracking)}">`)}</div>
    ${field('Observação', `<input class="input" name="note" value="${esc(l.note)}">`)}
    ${l.kind === 'entrega' ? `<label class="oq-check"><input type="checkbox" name="returnable" ${l.returnable ? 'checked' : ''}> O material volta para a agência (abre a recolha quando a entrega for feita)</label>` : ''}
    ${row && (row.status !== 'feito' || S.me.role === 'admin') ? `<div><button type="button" class="btn btn-danger btn-sm" data-remove>Remover</button></div>` : ''}`, row ? 'Salvar' : 'Programar'), (m, close) => {
    m.classList.add('pr-modal');
    const f = m.querySelector('form');
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const el = f.elements;
      const body = { kind: l.kind, mode: el.mode.value, date: el.date.value || null, owner_id: el.owner_id.value || null, place: el.place.value, material: el.material.value, daily: el.daily.value, km: el.km.value, tracking: el.tracking.value, note: el.note.value, returnable: !!el.returnable?.checked };
      if (await run(() => (row ? api('PATCH', '/api/logistics/' + row.id, body) : api('POST', `/api/demands/${d.id}/logistics`, body)), row ? 'Salvo' : 'Programado')) close();
    });
    m.querySelector('[data-remove]')?.addEventListener('click', async () => { if (await run(() => api('DELETE', '/api/logistics/' + row.id), 'Removido')) close(); });
  });
}
function supplierDialog(s) {
  const admin = S.me.role === 'admin';
  dialog(form(s ? 'Fornecedor' : 'Novo fornecedor', `
    ${field('Nome', `<input class="input" name="name" value="${esc(s?.name || '')}" required>`)}
    ${field('O que faz', `<input class="input" name="what" value="${esc(s?.what || '')}" placeholder="Ex.: impressão digital, serralheria, montagem">`)}
    <div class="es-grid">${field('UFs que atende', `<input class="input" name="ufs" value="${esc((s?.ufs || []).join(', '))}" placeholder="DF, GO">`)}
      ${field('Contato', `<input class="input" name="contact" value="${esc(s?.contact || '')}" placeholder="Nome da pessoa">`)}
      ${field('Telefone ou WhatsApp', `<input class="input" name="phone" value="${esc(s?.phone || '')}">`)}</div>
    ${field('Dados de pagamento', `<input class="input" name="pay_info" value="${esc(s?.pay_info || '')}" placeholder="Chave Pix, banco ou condição">`)}
    ${field('Observações', `<textarea class="textarea" name="notes" rows="2">${esc(s?.notes || '')}</textarea>`)}
    ${s ? `<div class="pr-hist"><span class="caption muted">${s.jobs} ${s.jobs === 1 ? 'trabalho' : 'trabalhos'} · pago ${brl(s.paid)} · pendente ${brl(s.pending)}</span><div data-hist></div></div>` : ''}
    ${s && admin ? `<label class="oq-check"><input type="checkbox" name="active" ${s.active ? 'checked' : ''}> Fornecedor ativo (desativado não aparece nas sugestões; o histórico fica guardado)</label>` : ''}`, 'Salvar'), (m, close) => {
    m.classList.add('pr-modal');
    const f = m.querySelector('form');
    if (s) api('GET', '/api/suppliers/' + s.id).then((full) => { const box = m.querySelector('[data-hist]'); if (box) box.innerHTML = full.items.slice(0, 8).map((i) => `<div class="pr-hist-row"><span class="es-mono">${esc(i.code)}</span><span class="ellipsis">${esc(i.description)}</span><b>${brl(i.cost)}</b></div>`).join(''); }).catch(() => {});
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const el = f.elements;
      const body = { name: el.name.value, what: el.what.value, ufs: el.ufs.value, contact: el.contact.value, phone: el.phone.value, pay_info: el.pay_info.value, notes: el.notes.value };
      if (el.active) body.active = el.active.checked;
      if (await run(() => (s ? api('PATCH', '/api/suppliers/' + s.id, body) : api('POST', '/api/suppliers', body)), 'Fornecedor salvo')) close();
    });
  });
}
function ask(title, label, value = '') {
  return new Promise((resolve) => {
    let done = false;
    dialog(form(title, field(label, `<input class="input" name="v" inputmode="decimal" value="${esc(value)}">`), 'Salvar'), (m, close) => {
      m.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); done = true; const v = m.querySelector('input').value.trim(); close(); resolve(v); });
      m.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => { if (!done) resolve(null); }));
    });
  });
}

// ---------- telas ----------
const page = { suppliers: [], q: '', uf: '' };
const head = (title, sub, actions = '') => `<div class="es-head" style="padding-inline:0"><div style="min-width:0;flex:1"><h1 class="h-display">${esc(title)}</h1><p class="muted" style="margin:6px 0 0">${esc(sub)}</p></div>${actions}</div>`;
const stat = (label, value, cls = '') => `<div class="stat ${cls}"><div class="caption muted">${esc(label)}</div><div class="v">${esc(value)}</div></div>`;
const panel = (title, count, body, sub = '') => `<section class="panel"><div class="panel-head"><div><h2 class="h-card">${esc(title)} <span class="faint">${count}</span></h2>${sub ? `<span class="caption muted">${esc(sub)}</span>` : ''}</div></div>${body}</section>`;

function suppliersList() {
  const q = page.q.trim().toLowerCase();
  const rows = page.suppliers.filter((s) => (!page.uf || s.ufs.includes(page.uf)) && (!q || `${s.name} ${s.what} ${s.contact}`.toLowerCase().includes(q)));
  return rows.length ? rows.map((s) => `<button class="pr-sup ${s.active ? '' : 'off'}" data-pr="sup-edit" data-id="${s.id}">
    <span style="min-width:0"><b class="ellipsis" style="display:block">${esc(s.name)}${s.active ? '' : ' <span class="caption faint">desativado</span>'}</b><span class="caption muted ellipsis" style="display:block">${esc([s.what, s.contact, s.phone].filter(Boolean).join(' · ') || 'Sem detalhes cadastrados')}</span></span>
    <span class="caption muted">${esc(s.ufs.join(', '))}</span><span class="caption muted">${s.jobs} ${s.jobs === 1 ? 'trabalho' : 'trabalhos'}</span>
    <span class="pr-sup-val">${s.pending ? `<b>${brl(s.pending)}</b><span class="caption muted">pendente</span>` : ''}</span></button>`).join('')
    : `<p class="muted" style="margin:0;padding:12px 0">${page.suppliers.length ? 'Nenhum fornecedor com este filtro.' : 'Nenhum fornecedor cadastrado. Eles entram sozinhos quando um orçamento é aceito, ou pelo botão Novo fornecedor.'}</p>`;
}
async function suppliersPage(cfg) {
  page.suppliers = await api('GET', '/api/suppliers');
  return `<div class="page-narrow">${head('Fornecedores', 'O cadastro é da empresa: fornecedor não é apagado, só desativado por um administrador.', `<button class="btn btn-primary" data-pr="sup-new">${icon('plus', 'sm')}Novo fornecedor</button>`)}
    <section class="panel"><div class="pr-filters"><input class="input input-sm" type="search" placeholder="Buscar por nome ou serviço" value="${esc(page.q)}" data-pr-q aria-label="Buscar fornecedor">
      <select class="select input input-sm" data-pr-uf aria-label="UF"><option value="">Todas as UFs</option>${cfg.ufs.map((u) => `<option ${u === page.uf ? 'selected' : ''}>${u}</option>`).join('')}</select></div>
      <div class="pr-sups" data-pr-sups>${suppliersList()}</div></section></div>`;
}
async function paymentsPage(cfg) {
  const r = await api('GET', '/api/payments');
  const pend = r.rows.filter((p) => p.status === 'pendente'), paid = r.rows.filter((p) => p.status === 'pago').sort((a, b) => (a.paid_at < b.paid_at ? 1 : -1));
  const sum = (rows) => rows.reduce((s, p) => s + p.total, 0);
  const late = pend.filter((p) => p.days_late > 0), week = pend.filter((p) => !p.days_late && p.due_date <= new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10));
  const admin = S.me.role === 'admin';
  return `<div class="page-narrow">${head('Pagamentos', 'A fila única de pagamentos a fornecedores, por vencimento. Os pedidos nascem na ficha de cada demanda.')}
    <div class="stats">${stat('Pendente', brl(sum(pend)))}${stat('Atrasado', brl(sum(late)), late.length ? 'bad' : '')}${stat('Vence em 7 dias', brl(sum(week)))}${stat('Pago em 45 dias', brl(sum(paid)))}</div>
    ${panel('Fila', pend.length, pend.length ? `<div class="pr-pays">${pend.map((p) => payRowHtml(p, { queue: true })).join('')}</div>` : '<p class="muted" style="margin:0">Nada pendente.</p>')}
    ${r.by_supplier.length ? panel('Resumo por fornecedor', r.by_supplier.length, `<div class="pr-sum"><div class="pr-sum-row h"><span>Fornecedor</span><span>Pago</span><span>Pendente</span><span>Total</span></div>${r.by_supplier.map((s) => `<div class="pr-sum-row"><b class="ellipsis">${esc(s.name)}</b><span>${brl(s.paid)}</span><span>${brl(s.pending)}</span><span><b>${brl(s.total)}</b></span></div>`).join('')}</div>`) : ''}
    ${paid.length ? panel('Pagos recentes', paid.length, `<div class="pr-pays">${paid.map((p) => payRowHtml(p, { queue: true })).join('')}</div>`, 'Últimos 45 dias') : ''}
    ${admin ? `<section class="panel"><div class="panel-head"><div><h2 class="h-card">Quem paga</h2><span class="caption muted">Além dos administradores, estas pessoas podem marcar pagamentos como pagos e recebem o aviso de cada pedido.</span></div></div>
      <form data-pr-form="payers" class="pr-form"><div class="who-pick">${S.users.filter((u) => u.active !== 0 && u.role !== 'admin').map((u) => `<label class="oq-check"><input type="checkbox" name="payer" value="${u.id}" ${cfg.prod.payers?.includes(u.id) ? 'checked' : ''}> ${esc(u.name)}</label>`).join('') || '<span class="caption muted">Não há outras pessoas cadastradas.</span>'}</div>
      <div><button class="btn btn-ghost" type="submit">Salvar</button></div></form></section>` : ''}</div>`;
}
async function logisticsPage(cfg) {
  const r = await api('GET', '/api/logistics');
  const pend = r.rows.filter((l) => l.status === 'pendente'), done = r.rows.filter((l) => l.status === 'feito').sort((a, b) => (a.done_at < b.done_at ? 1 : -1));
  const now = pend.filter((l) => l.date && l.date <= r.today), next = pend.filter((l) => l.date && l.date > r.today), inField = pend.filter((l) => !l.date);
  const list = (rows) => `<div class="pr-pays">${rows.map((l) => logRowHtml(l, { board: true })).join('')}</div>`;
  return `<div class="page-narrow">${head('Logística', 'Entregas e recolhas de todas as demandas. Material que volta para a agência abre a recolha sozinho quando a entrega é feita.')}
    <div class="stats">${stat('Hoje e atrasadas', String(now.length), now.some((l) => l.date < r.today) ? 'bad' : '')}${stat('Próximas', String(next.length))}${stat('Em campo, sem data de recolha', String(inField.length))}${stat('Feitas em 30 dias', String(done.length))}</div>
    ${panel('Hoje e atrasadas', now.length, now.length ? list(now) : '<p class="muted" style="margin:0">Nada para hoje.</p>')}
    ${next.length ? panel('Próximas', next.length, list(next)) : ''}
    ${inField.length ? panel('Em campo', inField.length, list(inField), 'Material da agência que está no ponto de venda e ainda não tem data de recolha.') : ''}
    ${done.length ? panel('Feitas', done.length, list(done), 'Últimos 30 dias') : ''}
    ${S.me.role === 'admin' ? `<section class="panel"><div class="panel-head"><div><h2 class="h-card">Valor por quilômetro</h2><span class="caption muted">Usado no custo de novas entregas e recolhas.</span></div></div>
      <form data-pr-form="km" style="display:flex;gap:12px;align-items:flex-end;flex-wrap:wrap"><div class="field"><label for="pr-km">R$ por km</label><input class="input" id="pr-km" name="km_rate" inputmode="decimal" value="${num(cfg.prod.km_rate)}" style="width:140px"></div><button class="btn btn-ghost" type="submit">Salvar</button></form></section>` : ''}</div>`;
}
export async function prodPage(name, cfg) {
  cur = null;
  return name === 'fornecedores' ? suppliersPage(cfg) : name === 'pagamentos' ? paymentsPage(cfg) : logisticsPage(cfg);
}

// ---------- ligações (uma vez) ----------
const ACT = {
  'item-del': async (el) => { if (await confirmDialog('Remover item', 'O item sai da lista desta demanda.', { ok: 'Remover', danger: true })) run(() => api('DELETE', '/api/items/' + el.dataset.id)); },
  'pay-new': (el) => cur && payDialog(cur, el.dataset.item),
  'pay-do': (el) => paidDialog(el.dataset.id, el.dataset.demandId),
  'pay-undo': (el) => run(() => api('POST', `/api/payments/${el.dataset.id}/unpay`, {}), 'Pagamento desfeito'),
  'pay-del': async (el) => { if (await confirmDialog('Remover pedido de pagamento', 'O pedido sai da fila.', { ok: 'Remover', danger: true })) run(() => api('DELETE', '/api/payments/' + el.dataset.id)); },
  'pay-adjust': async (el) => { const v = await ask('Reajuste por atraso', 'Valor do reajuste (R$)', Number(el.dataset.v) ? num(el.dataset.v) : ''); if (v !== null) run(() => api('PATCH', '/api/payments/' + el.dataset.id, { adjust: v }), 'Reajuste salvo'); },
  'log-new': (el) => cur && logDialog(cur, el.dataset.kind),
  'log-edit': (el) => logDialog(cur, null, JSON.parse(el.dataset.row)),
  'log-done': (el) => run(() => api('PATCH', '/api/logistics/' + el.dataset.id, { status: 'feito' }), 'Registrado'),
  'log-undo': (el) => run(() => api('PATCH', '/api/logistics/' + el.dataset.id, { status: 'pendente' })),
  'sup-new': () => supplierDialog(null),
  'sup-edit': (el) => supplierDialog(page.suppliers.find((s) => s.id === el.dataset.id)),
};
export function initProd(c) {
  ctx = c;
  document.addEventListener('click', (e) => { const a = e.target.closest('[data-pr]'); if (a) { e.preventDefault(); ACT[a.dataset.pr]?.(a); } });
  document.addEventListener('change', (e) => {
    const t = e.target;
    if (t.matches?.('[data-pr-item]')) { e.stopPropagation(); run(() => api('PATCH', '/api/items/' + t.dataset.prItem, { [t.dataset.f]: t.value })); }
    else if (t.matches?.('[data-pr-uf]')) { page.uf = t.value; document.querySelector('[data-pr-sups]').innerHTML = suppliersList(); }
  }, true);
  document.addEventListener('input', (e) => {
    if (e.target.matches?.('[data-pr-q]')) { page.q = e.target.value; document.querySelector('[data-pr-sups]').innerHTML = suppliersList(); }
  }, true);
  document.addEventListener('submit', (e) => {
    const f = e.target, kind = f.dataset?.prForm;
    if (!kind) return;
    e.preventDefault(); e.stopPropagation();
    const v = Object.fromEntries(new FormData(f));
    if (kind === 'item' && cur) run(() => api('POST', `/api/demands/${cur.id}/items`, v));
    else if (kind === 'payers') run(() => api('PATCH', '/api/esteira/prod-rules', { payers: [...f.querySelectorAll('[name=payer]:checked')].map((x) => x.value) }), 'Salvo');
    else if (kind === 'km') run(() => api('PATCH', '/api/esteira/prod-rules', { km_rate: v.km_rate }), 'Valor por km salvo');
  }, true);
}
