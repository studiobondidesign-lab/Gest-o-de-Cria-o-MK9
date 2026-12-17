// Fase 5 da esteira: Ações 360. Briefing, direcionamento, protocolos, escala e diárias, evidências e caixa na ficha; tela de Promotoras e diárias.
import { esc, icon, api, toast, fail, dialog, confirmDialog } from './ui.js';
import { S, userById } from './app.js';
import { brl } from './orcamento.js';

export const ACOES_ROUTES = ['promotoras'];
export const ACOES_EVENTS = {
  brief: () => 'Briefing da ação atualizado',
  action_task: (e) => `Direcionou para ${e.data.team === 'logistica' ? 'Logística' : 'Eventos'}: ${e.data.title}`,
  action_task_done: (e) => `${e.data.done ? 'Concluiu' : 'Reabriu'} a subtarefa: ${e.data.title}`,
  shift_added: (e) => `Escalou ${e.data.name} (${e.data.days} ${e.data.days === 1 ? 'dia' : 'dias'})`,
  evidence: (e) => `${e.data.done ? 'Evidência conferida' : 'Evidência desmarcada'}: ${e.data.label}`,
  cash: (e) => `Caixa da ação: ${e.data.description} (${brl(e.data.value)})`,
};

const short = (d) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}` : '');
const num = (n) => String(n ?? '').replace('.', ',');
const first = (id) => (userById(id)?.name || '').split(' ')[0];
const opts = (map, value, blank) => `${blank ? `<option value="">${esc(blank)}</option>` : ''}${Object.entries(map).map(([k, l]) => `<option value="${k}" ${k === value ? 'selected' : ''}>${esc(l)}</option>`).join('')}`;
const userOpts = (value) => `<option value="">Sem responsável</option>${S.users.filter((u) => u.active !== 0 || u.id === value).map((u) => `<option value="${u.id}" ${u.id === value ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}`;
const pill = (label, color) => `<span class="status-pill" style="--c:${color}"><span class="dot"></span>${esc(label)}</span>`;
const SHIFT_COLOR = { escalada: 'var(--text-faint)', confirmada: 'var(--mk9-sky)', realizada: 'var(--success)', faltou: 'var(--danger)' };
const weekday = (d) => new Date(d + 'T12:00:00').toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '');

let ctx = { refresh: async () => {}, cfg: () => null };
let cur = null;
const A = () => ctx.cfg().acoes;
const run = async (fn, msg) => { try { await fn(); if (msg) toast(msg); await ctx.refresh(); return true; } catch (e) { fail(e); return false; } };
async function copy(text, msg) { try { await navigator.clipboard.writeText(text); toast(msg); } catch { toast('Não consegui copiar.', { error: true }); } }

// ---------- protocolos (texto pronto para o WhatsApp) ----------
const period = (b) => (b.date_from ? (b.date_to && b.date_to !== b.date_from ? `${short(b.date_from)} a ${short(b.date_to)}` : short(b.date_from)) : 'a definir');
const hours = (b) => (b.time_from ? `${b.time_from}${b.time_to ? ` às ${b.time_to}` : ''}` : 'a definir');
const where = (d) => [d.place, [d.city, d.uf].filter(Boolean).join('/')].filter(Boolean).join(', ');
function vagaText(d) {
  const b = d.acao.brief;
  return [`*VAGA: ${A().types[b.type] || 'Ação'} · ${d.client_name}*`, `Local: ${where(d)}`, `Data: ${period(b)}`, `Horário: ${hours(b)}`, `Vagas: ${b.people}`,
    b.materials ? `Uniforme e material: ${b.materials}` : null, '', 'Interessadas: enviar nome completo, idade, altura e onde mora.'].filter((l) => l !== null).join('\n');
}
function materiaisText(d) {
  const b = d.acao.brief, log = d.acao.tasks.filter((t) => t.team === 'logistica').map((t) => first(t.owner_id)).filter(Boolean);
  return [`*MATERIAIS: ${d.code} · ${d.title}*`, `Ação: ${A().types[b.type] || 'a definir'} · ${d.client_name}`, `Local: ${where(d)}`, `Data e horário: ${period(b)}, ${hours(b)}`,
    `Materiais: ${b.materials || 'a definir'}`, `Insumos: ${b.supplies || 'a definir'}`, b.notes && `Observações: ${b.notes}`, log.length && `Logística: ${[...new Set(log)].join(', ')}`].filter(Boolean).join('\n');
}
function escalaText(d) {
  const b = d.acao.brief, by = new Map();
  for (const s of d.acao.shifts) { if (!by.has(s.date)) by.set(s.date, []); by.get(s.date).push(s); }
  return [`*ESCALA: ${d.code} · ${d.title}*`, `${where(d)} · ${hours(b)}`, '', ...[...by].map(([date, rows]) => `*${short(date)} (${weekday(date)})*\n${rows.map((s) => `• ${s.promoter}${s.status === 'confirmada' ? ' ✓' : ''}`).join('\n')}`)].join('\n');
}

// ---------- na ficha ----------
const reached = (d, id) => { const sts = ctx.cfg().sectors[d.sector].stages; return d.status === 'done' || sts.findIndex((s) => s.id === d.stage) >= sts.findIndex((s) => s.id === id); };
const OPEN = new Map(); // seções que a pessoa abriu ou fechou à mão, por demanda (a ficha é redesenhada a cada alteração)
const sec = (key, title, count, body, open) => { const k = `${cur.id}:${key}`, on = OPEN.has(k) ? OPEN.get(k) : !!open; return `<details class="ac" data-ac-sec="${k}" ${on ? 'open' : ''}><summary><h3 class="h-card">${esc(title)}${count !== null ? ` <span class="faint caption">${count}</span>` : ''}</h3></summary><div class="ac-body">${body}</div></details>`; };

function briefHtml(d) {
  const b = d.acao.brief;
  return `<section class="ac-brief"><h3 class="h-card es-sec">Briefing da ação</h3>
    <form data-ac-form="brief" class="ac-form"><div class="es-grid">
      <div class="field"><label for="ab-type">Tipo de ação</label><select class="select input" id="ab-type" name="type">${opts(A().types, b.type, 'Escolha')}</select></div>
      <div class="field"><label for="ab-from">Data inicial</label><input class="input" id="ab-from" name="date_from" type="date" value="${esc(b.date_from || '')}"></div>
      <div class="field"><label for="ab-to">Data final</label><input class="input" id="ab-to" name="date_to" type="date" value="${esc(b.date_to || '')}"></div>
      <div class="field"><label for="ab-t1">Início</label><input class="input" id="ab-t1" name="time_from" type="time" value="${esc(b.time_from)}"></div>
      <div class="field"><label for="ab-t2">Fim</label><input class="input" id="ab-t2" name="time_to" type="time" value="${esc(b.time_to)}"></div>
      <div class="field"><label for="ab-people">Promotoras por dia</label><input class="input" id="ab-people" name="people" type="number" min="1" value="${b.people}"></div></div>
      <div class="es-grid ac-two"><div class="field"><label for="ab-mat">Materiais</label><textarea class="textarea" id="ab-mat" name="materials" rows="2" placeholder="Balcão, uniforme, gelo, cooler">${esc(b.materials)}</textarea></div>
      <div class="field"><label for="ab-sup">Insumos</label><textarea class="textarea" id="ab-sup" name="supplies" rows="2" placeholder="Copinho, touca, guardanapo">${esc(b.supplies)}</textarea></div></div>
      <div class="field"><label for="ab-notes">Observações</label><textarea class="textarea" id="ab-notes" name="notes" rows="2">${esc(b.notes)}</textarea></div>
      <div class="es-save" data-ac-save hidden><span class="caption muted">Briefing não salvo</span><button class="btn btn-primary btn-sm" type="submit">Salvar briefing</button></div></form></section>`;
}
function tasksHtml(d) {
  const col = (team, name) => { const ts = d.acao.tasks.filter((t) => t.team === team); return `<div class="ac-team"><span class="eyebrow">${esc(name)}</span>${ts.length ? ts.map((t) => `<div class="ac-task ${t.done ? 'done' : ''}">
      <input type="checkbox" class="check" data-ac-task="${t.id}" ${t.done ? 'checked' : ''} aria-label="Concluir ${esc(t.title)}"><span style="min-width:0;flex:1"><b>${esc(t.title)}</b>
      <span class="caption muted" style="display:block">${esc([first(t.owner_id) || 'Sem responsável', t.due_date && `até ${short(t.due_date)}`].filter(Boolean).join(' · '))}</span></span>
      <button class="icon-btn" data-ac="task-del" data-id="${t.id}" aria-label="Remover subtarefa">${icon('x', 'sm')}</button></div>`).join('') : '<p class="caption muted" style="margin:0">Nada direcionado ainda.</p>'}</div>`; };
  return `<div class="ac-teams">${Object.entries(A().teams).map(([k, n]) => col(k, n)).join('')}</div>
    <form class="ac-add" data-ac-form="task"><select class="select input input-sm" name="team" aria-label="Time">${opts(A().teams)}</select><input class="input input-sm" name="title" placeholder="O que precisa ser feito" required aria-label="Subtarefa">
      <select class="select input input-sm" name="owner_id" aria-label="Responsável">${userOpts('')}</select><input class="input input-sm" name="due_date" type="date" aria-label="Prazo"><button class="btn btn-ghost btn-sm" type="submit">${icon('plus', 'sm')}Direcionar</button></form>
    <div class="ac-row"><button class="btn btn-ghost btn-sm" data-ac="copy-vaga">Copiar protocolo de vaga</button><button class="btn btn-ghost btn-sm" data-ac="copy-mat">Copiar protocolo de materiais</button></div>`;
}
function shiftsHtml(d) {
  const a = d.acao, full = a.can_people;
  const rows = a.shifts.map((s) => (full ? `<div class="ac-shift ${s.status}">
      <span class="ac-date"><b>${short(s.date)}</b><span class="caption muted">${weekday(s.date)}</span></span>
      <span style="min-width:0"><b class="ellipsis" style="display:block">${esc(s.promoter)}</b><span class="caption muted ellipsis" style="display:block">${esc([s.phone, s.promoter_city].filter(Boolean).join(' · '))}</span></span>
      <select class="select input input-sm" data-ac-shift="${s.id}" data-f="status" aria-label="Situação">${opts(A().shift_status, s.status)}</select>
      <input class="input input-sm ac-money" value="${s.value ? num(s.value.toFixed(2)) : ''}" placeholder="Diária" inputmode="decimal" data-ac-shift="${s.id}" data-f="value" aria-label="Valor da diária">
      <input class="input input-sm" type="date" value="${esc(s.pay_date || '')}" data-ac-shift="${s.id}" data-f="pay_date" aria-label="Data de pagamento" title="Data de pagamento">
      <span class="ac-shift-act">${s.pay_status === 'pago' ? `<button class="status-pill" style="--c:var(--success)" data-ac="shift-unpay" data-id="${s.id}" title="Clique para desfazer"><span class="dot"></span>Paga</button>` : `<button class="btn btn-text btn-sm" data-ac="shift-pay" data-id="${s.id}">Marcar paga</button>`}
        <button class="icon-btn" data-ac="shift-del" data-id="${s.id}" aria-label="Remover da escala">${icon('x', 'sm')}</button></span></div>`
    : `<div class="ac-shift simple"><span class="ac-date"><b>${short(s.date)}</b><span class="caption muted">${weekday(s.date)}</span></span><b>${esc(s.promoter)}</b>${pill(A().shift_status[s.status], SHIFT_COLOR[s.status])}</div>`)).join('');
  const t = a.totals;
  return `${a.shifts.length ? `<div class="ac-shifts">${rows}</div>` : '<p class="muted" style="margin:0">Ninguém na escala ainda.</p>'}
    ${full ? `<form class="ac-add ac-add-shift" data-ac-form="shift"><input class="input input-sm" name="promoter" list="ac-promoters" placeholder="Nome da promotora" required aria-label="Promotora">
      <input class="input input-sm" name="date" type="date" aria-label="Data (em branco: todos os dias da ação)" title="Em branco: todos os dias da ação"><input class="input input-sm" name="value" placeholder="Diária" inputmode="decimal" aria-label="Valor da diária">
      <button class="btn btn-ghost btn-sm" type="submit">${icon('plus', 'sm')}Escalar</button></form>
      <datalist id="ac-promoters">${A().promoters.map((p) => `<option value="${esc(p.name)}">${esc([p.city, p.uf].filter(Boolean).join('/'))}</option>`).join('')}</datalist>
      <p class="caption muted" style="margin:0">Sem data, a promotora entra em todos os dias da ação. Nome novo entra no cadastro de promotoras.</p>` : '<p class="caption muted" style="margin:0">Telefone, valores e pagamento das diárias aparecem só para o time de Ações.</p>'}
    <div class="ac-row">${a.shifts.length ? '<button class="btn btn-ghost btn-sm" data-ac="copy-escala">Copiar escala</button>' : ''}
      ${t ? `<span class="caption muted">Diárias: ${brl(t.shifts)} · a pagar ${brl(t.shifts_pending)}</span>` : ''}</div>`;
}
function evidenceHtml(d) {
  return `<div class="ac-evs">${d.acao.evidence.map((e) => `<label class="ac-ev ${e.done ? 'done' : ''}"><input type="checkbox" class="check" data-ac-ev="${e.key}" ${e.done ? 'checked' : ''}>
      <span style="flex:1;min-width:0"><b>${esc(e.label)}</b>${e.done ? `<span class="caption muted" style="display:block">Conferido por ${esc(first(e.done_by) || 'alguém')}</span>` : ''}</span></label>`).join('')}</div>
    <p class="caption muted" style="margin:0">Anexe as fotos e notas em Arquivos, com o tipo Evidência. A ação só fecha com todos os itens conferidos.</p>`;
}
function cashHtml(d) {
  const a = d.acao;
  return `${a.cash.length ? `<div class="ac-cash">${a.cash.map((c) => `<div class="ac-cash-row ${c.settled ? 'done' : ''}"><span style="min-width:0;flex:1"><b>${esc(c.description)}</b>
      <span class="caption muted" style="display:block">${esc([A().cash_kinds[c.kind], c.who, first(c.created_by) && `lançado por ${first(c.created_by)}`].filter(Boolean).join(' · '))}${c.file_id ? ` · <a href="/api/demand-files/${c.file_id}?inline=1" target="_blank" rel="noopener">comprovante</a>` : ''}</span></span>
      <b>${brl(c.value)}</b><button class="${c.settled ? 'status-pill' : 'btn btn-text btn-sm'}" ${c.settled ? 'style="--c:var(--success)"' : ''} data-ac="cash-settle" data-id="${c.id}" data-v="${c.settled ? 0 : 1}">${c.settled ? '<span class="dot"></span>Acertado' : 'Marcar acertado'}</button>
      <button class="icon-btn" data-ac="cash-del" data-id="${c.id}" aria-label="Remover lançamento">${icon('x', 'sm')}</button></div>`).join('')}</div>` : '<p class="muted" style="margin:0">Nenhuma compra lançada.</p>'}
    <form class="ac-add ac-add-cash" data-ac-form="cash"><select class="select input input-sm" name="kind" aria-label="Tipo">${opts(A().cash_kinds, 'reembolso')}</select><input class="input input-sm" name="description" placeholder="Ex.: gelo e copinho" required aria-label="Descrição">
      <input class="input input-sm" name="value" placeholder="Valor" inputmode="decimal" required aria-label="Valor"><input class="input input-sm" name="who" placeholder="Quem comprou" aria-label="Quem comprou">
      <label class="btn btn-ghost btn-sm" title="Anexar comprovante">${icon('paperclip', 'sm')}<span data-ac-fname>Comprovante</span><input type="file" name="file" hidden></label><button class="btn btn-ghost btn-sm" type="submit">${icon('plus', 'sm')}Lançar</button></form>
    ${a.totals ? `<p class="caption muted" style="margin:0">Total do caixa: ${brl(a.totals.cash)} · em aberto ${brl(a.totals.cash_open)}</p>` : ''}`;
}

export function acaoFichaHtml(d, cfg) {
  if (!d.acao || !cfg.acoes) return '';
  cur = d;
  const a = d.acao, evDone = a.evidence.filter((e) => e.done).length;
  return `${briefHtml(d)}
    ${sec('dir', 'Direcionamento e protocolos', a.tasks.length, tasksHtml(d), a.tasks.length || reached(d, 'direcionamento'))}
    ${sec('esc', 'Escala e diárias', a.shifts.length, shiftsHtml(d), a.shifts.length || reached(d, 'selecao'))}
    ${sec('ev', 'Evidências', `${evDone} de ${a.evidence.length}`, evidenceHtml(d), reached(d, 'ativacao'))}
    ${sec('cx', 'Caixa da ação', a.cash.length, cashHtml(d), a.cash.length || reached(d, 'ativacao'))}`;
}

// ---------- tela Promotoras e diárias ----------
const page = { promoters: [], q: '' };
function promotersList() {
  const q = page.q.trim().toLowerCase();
  const rows = page.promoters.filter((p) => !q || `${p.name} ${p.city} ${p.uf}`.toLowerCase().includes(q));
  return rows.length ? rows.map((p) => `<button class="pr-sup ${p.active ? '' : 'off'}" data-ac="promoter-edit" data-id="${p.id}"><span style="min-width:0"><b class="ellipsis" style="display:block">${esc(p.name)}${p.active ? '' : ' <span class="caption faint">desativada</span>'}</b>
      <span class="caption muted ellipsis" style="display:block">${esc([p.phone, p.notes].filter(Boolean).join(' · ') || 'Sem contato cadastrado')}</span></span>
    <span class="caption muted">${esc([p.city, p.uf].filter(Boolean).join('/'))}</span><span class="caption muted">${p.shifts} ${p.shifts === 1 ? 'diária' : 'diárias'}${p.missed ? ` · ${p.missed} ${p.missed === 1 ? 'falta' : 'faltas'}` : ''}</span>
    <span class="pr-sup-val">${p.pending ? `<b>${brl(p.pending)}</b><span class="caption muted">a pagar</span>` : ''}</span></button>`).join('')
    : `<p class="muted" style="margin:0;padding:12px 0">${page.promoters.length ? 'Ninguém com este filtro.' : 'Nenhuma promotora cadastrada. Elas entram no cadastro quando são escaladas em uma ação.'}</p>`;
}
function promoterDialog(p) {
  dialog(`<h2 class="h-section">${p ? 'Promotora' : 'Nova promotora'}</h2><form class="pr-form">
    <div class="field"><label>Nome completo</label><input class="input" name="name" value="${esc(p?.name || '')}" required></div>
    <div class="es-grid"><div class="field"><label>Cidade</label><input class="input" name="city" value="${esc(p?.city || '')}"></div>
      <div class="field"><label>UF</label><input class="input" name="uf" maxlength="2" value="${esc(p?.uf || '')}"></div>
      <div class="field"><label>Telefone ou WhatsApp</label><input class="input" name="phone" value="${esc(p?.phone || '')}"></div></div>
    <div class="field"><label>Observações</label><textarea class="textarea" name="notes" rows="2" placeholder="Perfil, experiência, restrições de agenda">${esc(p?.notes || '')}</textarea></div>
    ${p && S.me.role === 'admin' ? `<label class="oq-check"><input type="checkbox" name="active" ${p.active ? 'checked' : ''}> Ativa (desativada não aparece nas sugestões; o histórico fica guardado)</label>` : ''}
    <div style="display:flex;gap:8px;justify-content:flex-end"><button type="button" class="btn btn-text" data-close>Cancelar</button><button class="btn btn-primary" type="submit">Salvar</button></div></form>`, (m, close) => {
    m.classList.add('pr-modal');
    const f = m.querySelector('form');
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const el = f.elements, body = { name: el.name.value, city: el.city.value, uf: el.uf.value, phone: el.phone.value, notes: el.notes.value };
      if (el.active) body.active = el.active.checked;
      if (await run(() => (p ? api('PATCH', '/api/promoters/' + p.id, body) : api('POST', '/api/promoters', body)), 'Salvo')) close();
    });
  });
}
export async function acoesPage(name, cfg) {
  cur = null;
  const head = `<div class="es-head" style="padding-inline:0"><div style="min-width:0;flex:1"><h1 class="h-display">Promotoras e diárias</h1><p class="muted" style="margin:6px 0 0">Controle de diárias de todas as ações e o cadastro de promotoras. Acesso restrito ao time de Ações.</p></div>
    ${cfg.acoes.can_people ? `<button class="btn btn-primary" data-ac="promoter-new">${icon('plus', 'sm')}Nova promotora</button>` : ''}</div>`;
  if (!cfg.acoes.can_people) return `<div class="page-narrow">${head}<div class="empty"><div class="h-card">Acesso restrito</div><p>Esta tela mostra dados pessoais das promotoras e fica disponível só para o time de Ações definido pela direção.</p></div></div>`;
  const [promoters, sh] = await Promise.all([api('GET', '/api/promoters'), api('GET', '/api/shifts')]);
  page.promoters = promoters;
  const pend = sh.rows.filter((s) => s.pay_status === 'pendente' && s.status !== 'faltou'), sum = (rows) => rows.reduce((t, s) => t + s.value, 0);
  const due = pend.filter((s) => s.pay_date && s.pay_date <= sh.today), noDate = pend.filter((s) => !s.pay_date && s.date <= sh.today), todayRows = sh.rows.filter((s) => s.date === sh.today);
  const stat = (label, value, cls = '') => `<div class="stat ${cls}"><div class="caption muted">${esc(label)}</div><div class="v">${esc(value)}</div></div>`;
  const row = (s) => `<div class="pr-pay ${s.pay_status === 'pago' ? 'pago' : ''} ${s.pay_date && s.pay_date < sh.today && s.pay_status === 'pendente' ? 'late' : ''}" data-demand="${s.demand_id}" tabindex="0">
    <span class="pr-pay-due"><b>${short(s.date)}</b><span class="caption">${weekday(s.date)}</span></span>
    <span style="min-width:0"><b class="ellipsis" style="display:block">${esc(s.promoter)}</b><span class="caption muted ellipsis" style="display:block"><span class="es-mono">${esc(s.code)}</span> · ${esc(s.client_name)} · ${esc(s.place || s.title)}</span></span>
    <span class="pr-pay-val"><b>${brl(s.value)}</b><span class="caption muted">${s.pay_date ? `pagar em ${short(s.pay_date)}` : 'sem data de pagamento'}</span></span>
    <span class="pr-pay-act">${pill(cfg.acoes.shift_status[s.status], SHIFT_COLOR[s.status])}${s.pay_status === 'pago' ? pill('Paga', 'var(--success)') : `<input class="input input-sm" type="date" value="${esc(s.pay_date || '')}" data-ac-shift="${s.id}" data-f="pay_date" aria-label="Data de pagamento" style="width:150px">
      <button class="btn btn-primary btn-sm" data-ac="shift-pay" data-id="${s.id}">Marcar paga</button>`}</span></div>`;
  const panel = (title, rows, empty, sub = '') => `<section class="panel"><div class="panel-head"><div><h2 class="h-card">${esc(title)} <span class="faint">${rows.length}</span></h2>${sub ? `<span class="caption muted">${esc(sub)}</span>` : ''}</div></div>${rows.length ? `<div class="pr-pays">${rows.map(row).join('')}</div>` : `<p class="muted" style="margin:0">${esc(empty)}</p>`}</section>`;
  return `<div class="page-narrow">${head}
    <div class="stats">${stat('Diárias a pagar', brl(sum(pend)))}${stat('Vencidas ou para hoje', brl(sum(due)), due.length ? 'bad' : '')}${stat('Realizadas sem data de pagamento', String(noDate.length))}${stat('Em ação hoje', String(todayRows.length))}</div>
    ${todayRows.length ? panel('Hoje', todayRows, '') : ''}
    ${panel('Diárias a pagar', pend, 'Nenhuma diária pendente.', 'A coordenação define a data de pagamento de cada uma.')}
    <section class="panel"><div class="panel-head"><h2 class="h-card">Promotoras <span class="faint">${promoters.length}</span></h2></div>
      <div class="pr-filters"><input class="input input-sm" type="search" placeholder="Buscar por nome ou cidade" value="${esc(page.q)}" data-ac-q aria-label="Buscar promotora"></div><div class="pr-sups" data-ac-list>${promotersList()}</div></section>
    ${S.me.role === 'admin' ? `<section class="panel"><div class="panel-head"><div><h2 class="h-card">Time de Ações</h2><span class="caption muted">Quem vê telefone, valores e cadastro das promotoras, além dos administradores. Sem ninguém marcado, todos os usuários veem.</span></div></div>
      <form data-ac-form="team" class="pr-form"><div class="who-pick">${S.users.filter((u) => u.active !== 0 && u.role !== 'admin').map((u) => `<label class="oq-check"><input type="checkbox" name="member" value="${u.id}" ${cfg.acoes.team?.includes(u.id) ? 'checked' : ''}> ${esc(u.name)}</label>`).join('') || '<span class="caption muted">Não há outras pessoas cadastradas.</span>'}</div>
      <div><button class="btn btn-ghost" type="submit">Salvar</button></div></form></section>` : ''}</div>`;
}

// ---------- ligações (uma vez) ----------
const ACT = {
  'copy-vaga': () => copy(vagaText(cur), 'Protocolo de vaga copiado. Cole nos grupos.'),
  'copy-mat': () => copy(materiaisText(cur), 'Protocolo de materiais copiado.'),
  'copy-escala': () => copy(escalaText(cur), 'Escala copiada.'),
  'task-del': (el) => run(() => api('DELETE', '/api/action-tasks/' + el.dataset.id)),
  'shift-pay': (el) => run(() => api('PATCH', '/api/shifts/' + el.dataset.id, { pay_status: 'pago' }), 'Diária marcada como paga'),
  'shift-unpay': (el) => run(() => api('PATCH', '/api/shifts/' + el.dataset.id, { pay_status: 'pendente' })),
  'shift-del': async (el) => { if (await confirmDialog('Remover da escala', 'A diária sai da escala desta ação.', { ok: 'Remover', danger: true })) run(() => api('DELETE', '/api/shifts/' + el.dataset.id)); },
  'cash-settle': (el) => run(() => api('PATCH', '/api/cash/' + el.dataset.id, { settled: el.dataset.v === '1' })),
  'cash-del': (el) => run(() => api('DELETE', '/api/cash/' + el.dataset.id)),
  'promoter-new': () => promoterDialog(null),
  'promoter-edit': (el) => promoterDialog(page.promoters.find((p) => p.id === el.dataset.id)),
};
export function initAcoes(c) {
  ctx = c;
  document.addEventListener('click', (e) => { const a = e.target.closest('[data-ac]'); if (a) { e.preventDefault(); ACT[a.dataset.ac]?.(a); } });
  document.addEventListener('toggle', (e) => { const k = e.target.dataset?.acSec; if (k) OPEN.set(k, e.target.open); }, true);
  document.addEventListener('change', (e) => {
    const t = e.target;
    if (t.matches?.('[data-ac-task]')) run(() => api('PATCH', '/api/action-tasks/' + t.dataset.acTask, { done: t.checked }));
    else if (t.matches?.('[data-ac-shift]')) run(() => api('PATCH', '/api/shifts/' + t.dataset.acShift, { [t.dataset.f]: t.value }));
    else if (t.matches?.('[data-ac-ev]') && cur) run(() => api('PATCH', `/api/demands/${cur.id}/evidence/${t.dataset.acEv}`, { done: t.checked }));
    else if (t.matches?.('.ac-add-cash [name=file]')) t.closest('label').querySelector('[data-ac-fname]').textContent = t.files[0]?.name.slice(0, 18) || 'Comprovante';
  }, true);
  document.addEventListener('input', (e) => {
    const t = e.target;
    if (t.matches?.('[data-ac-q]')) { page.q = t.value; document.querySelector('[data-ac-list]').innerHTML = promotersList(); }
    const f = t.closest?.('[data-ac-form=brief]'); if (f) f.querySelector('[data-ac-save]').hidden = false;
  }, true);
  document.addEventListener('submit', (e) => {
    const f = e.target, kind = f.dataset?.acForm;
    if (!kind) return;
    e.preventDefault(); e.stopPropagation();
    const v = Object.fromEntries([...new FormData(f)].filter(([, x]) => typeof x === 'string'));
    if (kind === 'team') { run(() => api('PATCH', '/api/esteira/acoes-rules', { team: [...f.querySelectorAll('[name=member]:checked')].map((x) => x.value) }), 'Time de Ações salvo'); return; }
    if (!cur) return;
    const id = cur.id;
    if (kind === 'brief') run(() => api('PATCH', `/api/demands/${id}/brief`, v), 'Briefing salvo');
    else if (kind === 'task') run(() => api('POST', `/api/demands/${id}/action-tasks`, v));
    else if (kind === 'shift') run(() => api('POST', `/api/demands/${id}/shifts`, v));
    else if (kind === 'cash') run(async () => {
      const file = f.elements.file.files[0];
      let fileId;
      if (file) { if (file.size > 25 * 1024 * 1024) throw new Error('O comprovante passa de 25 MB'); fileId = (await api('POST', `/api/demands/${id}/files?kind=comprovante`, file, { headers: { 'X-Filename': encodeURIComponent(file.name) } })).files.at(-1).id; }
      await api('POST', `/api/demands/${id}/cash`, { ...v, file_id: fileId });
    });
  }, true);
}
