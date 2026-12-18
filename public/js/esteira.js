// Esteira de demandas MK9 360: quadro por etapa, lista, calendário de execução, ficha, não aprovados,
// Mural de andamentos, visão do dia, modelos de pedido e cadastro de clientes.
import { esc, icon, api, toast, fail, dialog, confirmDialog, fmtDate, today, addDays, timeAgo, MONTHS_FULL, ymd } from './ui.js';
import { S, userById, avatar, go } from './app.js';
import { PAINEL_ROUTES, painelPage, initPainel } from './painel.js';
import { ACOES_ROUTES, ACOES_EVENTS, acaoFichaHtml, acoesPage, initAcoes } from './acoes.js';
import { PROD_ROUTES, PROD_EVENTS, prodFichaHtml, prodPage, initProd } from './producao.js';
import { mountGsync, driveLinkHtml } from './gsync.js';
import { quoteHtml, filesHtml, bindQuote, QUOTE_EVENTS, rulesHtml, saveRules, brl } from './orcamento.js';

export const ESTEIRA_ROUTES = ['esteira', 'mural', 'hoje', 'modelos', ...PROD_ROUTES, ...ACOES_ROUTES, ...PAINEL_ROUTES];
const SUBVIEWS = [['quadro', 'board', 'Quadro'], ['lista', 'list', 'Lista'], ['calendario', 'calendar', 'Execução'], ['arquivo', 'archive', 'Não aprovados'], ['entregues', 'check', 'Entregues']];

const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('mk9:es:' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('mk9:es:' + k, JSON.stringify(v)); } catch { /* sem storage */ } },
};
const E = {
  cfg: null, open: [], rejected: [], done: [], loadedAt: 0,
  sector: store.get('sector', 'producao'),
  f: { q: '', client: '', uf: '', owner: '' },
  mine: store.get('mine', false),
  calMonth: (() => { const d = new Date(); d.setDate(1); return d; })(),
  ficha: null, closeFicha: null,
};

// ---------- dados ----------
let loading = null;
function load(force = false) {
  if (loading) return loading;
  if (!force && E.cfg && Date.now() - E.loadedAt < 1500) return Promise.resolve();
  loading = (async () => {
    try {
      const [cfg, open, rejected, done] = await Promise.all([
        api('GET', '/api/esteira'), api('GET', '/api/demands?status=open'), api('GET', '/api/demands?status=rejected'), api('GET', '/api/demands?status=done'),
      ]);
      Object.assign(E, { cfg, open, rejected, done, loadedAt: Date.now() });
    } finally { loading = null; }
  })();
  return loading;
}
const stages = (sector = E.sector) => E.cfg.sectors[sector]?.stages || [];
const stageOf = (d) => E.cfg.sectors[d.sector].stages.find((s) => s.id === d.stage) || { id: d.stage, name: d.stage, color: '#838383' };
const clientById = (id) => E.cfg.clients.find((c) => c.id === id);
const short = (d) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}` : '');
const dayState = (due) => (!due ? '' : due < today() ? 'overdue' : due === today() ? 'today' : due <= addDays(today(), E.cfg.alert_days) ? 'soon' : '');
// O prazo que manda no cartão: o da etapa atual, se houver; senão o prazo do cliente
const dueOf = (d) => d.stage_due || d.client_deadline;
const isLate = (d) => d.status === 'open' && ((d.stage_due && d.stage_due < today()) || d.client_deadline < today());
const firstName = (id) => (userById(id)?.name || '').split(' ')[0];

function filtered(rows) {
  const f = E.f, q = f.q.trim().toLowerCase();
  return rows.filter((d) => d.sector === E.sector
    && (!f.client || d.client_id === f.client) && (!f.uf || d.uf === f.uf) && (!f.owner || d.owner_id === f.owner)
    && (!q || [d.code, d.title, d.client_name, d.place, d.city].some((v) => String(v || '').toLowerCase().includes(q))));
}

// ---------- endereço ----------
function route() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [pathPart, query = ''] = raw.split('?');
  const parts = pathPart.split('/').filter(Boolean);
  const sub = SUBVIEWS.some(([v]) => v === parts[1]) ? parts[1] : store.get('view', 'quadro');
  return { name: parts[0], sub, base: parts[0] === 'esteira' ? `#/esteira/${sub}` : `#/${parts[0]}`, demand: new URLSearchParams(query).get('demanda') };
}
const openDemand = (id) => go(`${route().base}?demanda=${id}`);

// ---------- peças de tela ----------
const stagePill = (st) => `<span class="status-pill" style="--c:${esc(st.color)}"><span class="dot"></span>${esc(st.name)}</span>`;
const dueChip = (due, label = '') => (due ? `<span class="date ${dayState(due)}" title="${esc(label)}">${icon('calendar', 'sm')}${esc(fmtDate(due))}</span>` : '');
const head = (title, sub, actions = '') => `<div class="es-head"><div style="min-width:0;flex:1"><h1 class="h-display">${esc(title)}</h1>${sub ? `<p class="muted" style="margin:6px 0 0">${esc(sub)}</p>` : ''}</div>${actions}</div>`;
const selectHtml = (name, value, options, first) => `<select class="select input input-sm es-filter" data-es-filter="${name}" aria-label="${esc(first)}"><option value="">${esc(first)}</option>${options.map(([v, l]) => `<option value="${esc(v)}" ${v === value ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;

function toolbar(r) {
  const f = E.f;
  const used = (key) => [...new Set(E.open.concat(E.rejected, E.done).filter((d) => d.sector === E.sector).map((d) => d[key]).filter(Boolean))];
  return `<div class="toolbar es-toolbar">
    <div class="tabs" role="tablist">${Object.entries(E.cfg.sectors).map(([id, s]) => `<button class="tab ${E.sector === id ? 'on' : ''}" role="tab" data-es="sector" data-id="${id}">${esc(s.name)}</button>`).join('')}</div>
    <div class="tabs" role="tablist">${SUBVIEWS.map(([v, ic, label]) => `<a class="tab ${r.sub === v ? 'on' : ''}" role="tab" href="#/esteira/${v}">${icon(ic, 'sm')}${label}</a>`).join('')}</div>
    <span class="spacer"></span>
    <div class="filters">
      <div class="filter-search">${icon('search', 'sm')}<input class="input" data-es-q placeholder="Código, pedido ou cliente" value="${esc(f.q)}" aria-label="Buscar demanda"></div>
      ${selectHtml('client', f.client, E.cfg.clients.filter((c) => c.active).map((c) => [c.id, c.name]), 'Cliente')}
      ${selectHtml('uf', f.uf, used('uf').sort().map((u) => [u, u]), 'UF')}
      ${selectHtml('owner', f.owner, used('owner_id').map((id) => [id, userById(id)?.name || '?']), 'Responsável')}
    </div>
  </div>`;
}

function cardHtml(d) {
  const late = isLate(d);
  return `<article class="card es-card ${late ? 'late' : ''}" data-demand="${d.id}" draggable="true" tabindex="0">
    <span class="caption faint es-code">${esc(d.code)}<span>${esc(d.client_name)} · ${esc(d.uf)}</span></span>
    <div class="t">${esc(d.title)}</div>
    <div class="card-foot"><span style="display:flex;gap:10px;align-items:center">${dueChip(dueOf(d), d.stage_due ? 'Prazo da etapa' : 'Prazo do cliente')}
      ${d.execution_date ? `<span class="date" title="Data da execução">${icon('pin', 'sm')}${short(d.execution_date)}</span>` : ''}</span>${avatar(userById(d.owner_id))}</div>
  </article>`;
}

function boardView() {
  const rows = filtered(E.open);
  return `<div class="board es-board">${stages().map((st) => {
    const cards = rows.filter((d) => d.stage === st.id);
    return `<section class="column" data-es-drop="${st.id}">
      <div class="column-head">${stagePill(st)}<span class="count">${cards.length}</span></div>
      <div class="column-body">${cards.map(cardHtml).join('') || `<p class="caption faint es-col-empty">${esc(st.owner)}</p>`}</div>
    </section>`;
  }).join('')}</div>`;
}

function tableView(rows, { archive = false, done = false } = {}) {
  if (!rows.length) {
    return `<div class="empty"><div class="h-card">${archive ? 'Nenhum orçamento recusado' : done ? 'Nenhuma demanda entregue nos últimos 90 dias' : 'Nenhuma demanda por aqui'}</div>
      <p>${archive ? 'Orçamentos que o cliente não aprovar ficam guardados aqui e podem ser reabertos.' : done ? 'As demandas concluídas aparecem aqui.' : 'Crie a primeira pelo botão Nova demanda ou mande o pedido ao Muse.'}</p></div>`;
  }
  return `<div class="page"><div class="es-table" role="table">
    <div class="es-tr es-th" role="row"><span>Código</span><span>Pedido</span><span>Cliente</span><span>UF</span><span>${archive ? 'Motivo' : 'Etapa'}</span><span>${done ? 'Entregue' : 'Prazo'}</span><span>Resp.</span></div>
    ${rows.map((d) => `<div class="es-tr ${isLate(d) ? 'late' : ''}" role="row" data-demand="${d.id}" tabindex="0">
      <span class="es-mono">${esc(d.code)}</span><span class="ellipsis"><b>${esc(d.title)}</b></span><span class="ellipsis">${esc(d.client_name)}</span><span>${esc(d.uf)}</span>
      <span class="ellipsis">${archive ? esc(d.reject_reason || '') : stagePill(stageOf(d))}</span>
      <span>${done ? esc(fmtDate((d.closed_at || '').slice(0, 10))) : dueChip(dueOf(d))}</span><span>${avatar(userById(d.owner_id))}</span>
    </div>`).join('')}
  </div></div>`;
}

function calendarView() {
  const m = E.calMonth, y = m.getFullYear(), mo = m.getMonth();
  const first = new Date(y, mo, 1), start = new Date(first);
  start.setDate(1 - first.getDay());
  const rows = filtered(E.open.concat(E.done)).filter((d) => d.execution_date);
  const byDay = {};
  for (const d of rows) (byDay[d.execution_date] ||= []).push(d);
  const noDate = filtered(E.open).filter((d) => !d.execution_date).length;
  let cells = '';
  for (let i = 0; i < 42; i++) {
    const day = new Date(start); day.setDate(start.getDate() + i);
    const key = ymd(day);
    if (i >= 35 && day.getMonth() !== mo && i % 7 === 0) break;
    cells += `<div class="es-cal-day ${day.getMonth() !== mo ? 'off' : ''} ${key === today() ? 'now' : ''}"><span class="n">${day.getDate()}</span>
      ${(byDay[key] || []).map((d) => `<button class="es-cal-item" data-demand="${d.id}" style="--c:${esc(stageOf(d).color)}" title="${esc(d.code + ' ' + d.title)}"><span class="ellipsis">${esc(d.uf)} · ${esc(d.title)}</span></button>`).join('')}</div>`;
  }
  return `<div class="page"><div class="es-cal-head"><button class="icon-btn" data-es="cal" data-d="-1" aria-label="Mês anterior">${icon('chevron', 'es-left')}</button>
    <h2 class="h-card" style="min-width:170px;text-align:center">${MONTHS_FULL[mo]} ${y}</h2><button class="icon-btn" data-es="cal" data-d="1" aria-label="Próximo mês">${icon('chevron', 'es-right')}</button>
    <button class="btn btn-ghost btn-sm" data-es="cal" data-d="0">Hoje</button><span class="spacer" style="flex:1"></span>
    ${noDate ? `<span class="caption muted">${noDate} demanda(s) em andamento ainda sem data de execução</span>` : ''}</div>
    <div class="es-cal"><div class="es-cal-dow">${['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'].map((d) => `<span>${d}</span>`).join('')}</div><div class="es-cal-grid">${cells}</div></div></div>`;
}

function esteiraView(r) {
  const sub = r.sub;
  const body = sub === 'quadro' ? boardView()
    : sub === 'lista' ? tableView(filtered(E.open))
      : sub === 'calendario' ? calendarView()
        : sub === 'arquivo' ? tableView(filtered(E.rejected), { archive: true })
          : tableView(filtered(E.done), { done: true });
  const total = E.open.filter((d) => d.sector === E.sector), late = total.filter(isLate).length;
  return `<div class="es-page">${head('Esteira de demandas', `${total.length} em andamento${late ? `, ${late} com prazo vencido` : ''}`,
    `<button class="btn btn-primary" data-es="new">${icon('plus', 'sm')}<span class="btn-label">Nova demanda</span></button>`)}
    ${toolbar(r)}<div class="es-body">${body}</div></div>`;
}

// ---------- Mural de andamentos ----------
const EVENT_TEXT = {
  created: () => 'Pedido registrado', done: () => 'Demanda entregue', reopened: () => 'Demanda reaberta',
  moved: (e, d) => `${e.data.back ? 'Voltou' : 'Avançou'} para ${E.cfg.sectors[d.sector].stages.find((s) => s.id === e.data.to)?.name || e.data.to}${e.data.reason ? `: ${e.data.reason}` : ''}`,
  rejected: (e) => `Orçamento não aprovado: ${e.data.reason || ''}`, note: (e) => e.data.text,
  fields: () => 'Ficha atualizada', deadline: (e, d) => `Prazo de ${E.cfg.sectors[d.sector].stages.find((s) => s.id === e.data.stage)?.name || e.data.stage} ${e.data.to ? 'definido para ' + short(e.data.to) : 'removido'}`,
  ...QUOTE_EVENTS, ...PROD_EVENTS, ...ACOES_EVENTS,
};
const eventText = (e, d) => (EVENT_TEXT[e.type] ? EVENT_TEXT[e.type](e, d) : e.type);

function summaryText(client, rows) {
  const t = today();
  const lines = rows.map((d) => {
    const exec = d.execution_date ? `, execução ${short(d.execution_date)}` : '';
    return `• *${d.code}* ${d.title} (${d.uf}): ${stageOf(d).name}, prazo ${short(d.client_deadline)}${exec}`;
  });
  return `*MK9 · Andamento ${client.name}* (${short(t)})\n\n${lines.join('\n') || 'Nenhuma demanda em andamento.'}`;
}

function muralView() {
  const rows = E.open;
  const groups = E.cfg.clients.map((c) => [c, rows.filter((d) => d.client_id === c.id)]).filter(([c, ds]) => ds.length || E.cfg.notes.some((n) => n.client_id === c.id));
  const noteHtml = (n) => `<div class="es-note"><div style="flex:1;min-width:0"><div class="es-note-body">${esc(n.body)}</div><span class="caption faint">${esc(firstName(n.user_id) || 'Alguém')} · ${timeAgo(n.created_at)}</span></div>
    ${n.user_id === S.me.id || S.me.role === 'admin' ? `<button class="icon-btn" data-es="note-del" data-id="${n.id}" aria-label="Apagar recado">${icon('x', 'sm')}</button>` : ''}</div>`;
  const general = E.cfg.notes.filter((n) => !n.client_id);
  return `<div class="page-narrow es-mural">${head('Mural de andamentos', 'O andamento de cada cliente, montado sozinho a partir da esteira. Copie o resumo e cole no grupo do cliente.')}
    <section class="panel"><div class="panel-head"><h2 class="h-card">Recados do time</h2><button class="btn btn-ghost btn-sm" data-es="note-new">${icon('plus', 'sm')}Novo recado</button></div>
      ${general.length ? general.map(noteHtml).join('') : '<p class="muted" style="margin:0">Nenhum recado geral. Use para avisos que valem para todos.</p>'}</section>
    ${groups.length ? groups.map(([c, ds]) => `<section class="panel es-client">
      <div class="panel-head"><div style="min-width:0"><h2 class="h-card">${esc(c.name)}</h2><span class="caption muted">${ds.length} demanda(s) em andamento${ds.some(isLate) ? `, ${ds.filter(isLate).length} com prazo vencido` : ''}</span></div>
        <span style="display:flex;gap:8px"><button class="btn btn-ghost btn-sm" data-es="note-new" data-id="${c.id}">Recado</button><button class="btn btn-primary btn-sm" data-es="copy-summary" data-id="${c.id}">Copiar resumo</button></span></div>
      ${E.cfg.notes.filter((n) => n.client_id === c.id).map(noteHtml).join('')}
      <div class="es-mural-rows">${ds.map((d) => `<div class="es-mural-row ${isLate(d) ? 'late' : ''}" data-demand="${d.id}" tabindex="0">
        <span class="es-mono">${esc(d.code)}</span>
        <span style="min-width:0"><b class="ellipsis" style="display:block">${esc(d.title)} <span class="faint">· ${esc(d.uf)}</span></b>
          <span class="caption muted ellipsis" style="display:block">${d.last_event ? `${esc(eventText(d.last_event, d))} · ${timeAgo(d.last_event.created_at)}` : ''}</span></span>
        ${stagePill(stageOf(d))}${dueChip(d.client_deadline, 'Prazo do cliente')}</div>`).join('')}</div>
    </section>`).join('') : `<div class="empty"><div class="h-card">Nenhum andamento ainda</div><p>Assim que houver demandas na esteira, cada cliente aparece aqui com o resumo pronto.</p></div>`}
  </div>`;
}

// ---------- Visão do dia ----------
function pautaGroups() {
  const t = today(), soon = addDays(t, E.cfg.alert_days);
  const rows = E.open.filter((d) => !E.mine || d.owner_id === S.me.id);
  return [
    ['Acontece hoje', 'Execução ou ação marcada para hoje', rows.filter((d) => d.execution_date === t)],
    ['Vence hoje', 'Prazo da etapa ou prazo do cliente', rows.filter((d) => d.execution_date !== t && (d.stage_due === t || d.client_deadline === t))],
    ['Atrasadas', 'Prazo vencido', rows.filter((d) => isLate(d) && d.execution_date !== t)],
    [`Próximos ${E.cfg.alert_days} dias`, 'Para se adiantar', rows.filter((d) => !isLate(d) && d.execution_date !== t && d.stage_due !== t && d.client_deadline !== t
      && [d.execution_date, d.stage_due, d.client_deadline].some((x) => x && x > t && x <= soon))],
  ];
}
function pautaText() {
  const out = [`*MK9 · Pauta do dia* (${short(today())})`];
  for (const [title, , rows] of pautaGroups()) {
    if (!rows.length) continue;
    out.push('', `*${title}*`);
    const ufs = [...new Set(rows.map((d) => d.uf))].sort();
    for (const uf of ufs) for (const d of rows.filter((x) => x.uf === uf)) out.push(`• ${uf} · *${d.code}* ${d.title} (${d.client_name}): ${stageOf(d).name}${d.owner_id ? ', ' + firstName(d.owner_id) : ''}`);
  }
  return out.length > 1 ? out.join('\n') : `${out[0]}\n\nNada vence ou acontece hoje.`;
}
function hojeView() {
  const groups = pautaGroups();
  const any = groups.some(([, , rows]) => rows.length);
  return `<div class="page-narrow es-hoje">${head('Visão do dia', 'O que acontece e o que vence hoje, por UF. Substitui a pauta montada à mão.',
    `<span style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><div class="tabs"><button class="tab ${E.mine ? '' : 'on'}" data-es="mine" data-v="0">Todas</button><button class="tab ${E.mine ? 'on' : ''}" data-es="mine" data-v="1">Só as minhas</button></div>
    <button class="btn btn-primary" data-es="copy-pauta">Copiar pauta</button></span>`)}
    ${any ? groups.filter(([, , rows]) => rows.length).map(([title, sub, rows]) => `<section class="panel"><div class="panel-head"><div><h2 class="h-card">${esc(title)} <span class="faint">${rows.length}</span></h2><span class="caption muted">${esc(sub)}</span></div></div>
      ${[...new Set(rows.map((d) => d.uf))].sort().map((uf) => `<div class="es-uf"><span class="eyebrow">${esc(uf)}</span>
        ${rows.filter((d) => d.uf === uf).map((d) => `<div class="es-mural-row ${isLate(d) ? 'late' : ''}" data-demand="${d.id}" tabindex="0"><span class="es-mono">${esc(d.code)}</span>
          <span style="min-width:0"><b class="ellipsis" style="display:block">${esc(d.title)}</b><span class="caption muted ellipsis" style="display:block">${esc(d.client_name)}${d.place ? ' · ' + esc(d.place) : ''}</span></span>
          ${stagePill(stageOf(d))}${dueChip(dueOf(d))}${avatar(userById(d.owner_id))}</div>`).join('')}</div>`).join('')}
    </section>`).join('') : `<div class="empty"><div class="h-card">Dia livre</div><p>Nada vence ou acontece hoje${E.mine ? ' nas suas demandas' : ''}.</p></div>`}
  </div>`;
}

// ---------- Modelos de pedido e clientes ----------
const TEMPLATES = [
  ['Produção de material', 'producao', `*Pedido de produção MK9*\nCliente:\nQuem pediu:\nO que é:\nQuantidade:\nUF e cidade:\nLoja ou local:\nData desejada:\nJá tem arte? (sim ou não):\nObservações:`],
  ['Adesivagem e instalação', 'producao', `*Pedido de adesivagem ou instalação MK9*\nCliente:\nQuem pediu:\nO que é:\nMedidas (se souber):\nQuantidade de lojas:\nUF e cidade:\nLoja ou local:\nData desejada:\nJá tem arte? (sim ou não):\nObservações:`],
  ['Uniforme e brinde', 'producao', `*Pedido de uniforme ou brinde MK9*\nCliente:\nQuem pediu:\nO que é:\nQuantidade e tamanhos:\nUF e cidade de entrega:\nLocal de entrega:\nData desejada:\nJá tem arte? (sim ou não):\nObservações:`],
  ['Ação promocional', 'acoes', `*Pedido de ação MK9*\nCliente:\nQuem pediu:\nTipo de ação (degustação, abordagem, troca de brinde, recepção, outra):\nData:\nHorário:\nUF e cidade:\nLoja ou local:\nQuantidade de promotoras:\nMaterial necessário (balcão, uniforme, gelo, cooler):\nInsumos (copinho, touca, guardanapo):\nObservações:`],
  ['Manutenção', 'manutencao', `*Pedido de manutenção MK9*\nCliente:\nQuem pediu:\nO que precisa de manutenção:\nUF e cidade:\nLoja ou local:\nData desejada:\nObservações:`],
];
function modelosView() {
  const admin = S.me.role === 'admin';
  return `<div class="page-narrow es-modelos">${head('Modelos de pedido', 'Responda o cliente com o modelo. Quando ele devolver preenchido, encaminhe ao Muse ou cole em Nova demanda.')}
    <div class="es-tpl-grid">${TEMPLATES.map(([name, , text], i) => `<section class="panel es-tpl"><div class="panel-head"><h2 class="h-card">${esc(name)}</h2>
      <button class="btn btn-ghost btn-sm" data-es="copy-tpl" data-id="${i}">Copiar</button></div><pre class="tpl-pre">${esc(text)}</pre></section>`).join('')}</div>
    <section class="panel" style="margin-top:var(--spacing-32)"><div class="panel-head"><div><h2 class="h-card">Clientes</h2><span class="caption muted">Usados no cadastro das demandas e no Mural.${admin ? ' A taxa é visível só para administradores e será usada no orçamento.' : ''}</span></div>
      <button class="btn btn-ghost btn-sm" data-es="client-new">${icon('plus', 'sm')}Novo cliente</button></div>
      ${E.cfg.clients.length ? `<div class="es-clients">${E.cfg.clients.map((c) => `<div class="es-client-row ${c.active ? '' : 'off'}"><b class="ellipsis" style="flex:1">${esc(c.name)}</b>
        ${admin ? `<span class="caption muted">${c.rate === null || c.rate === undefined ? 'taxa padrão' : String(c.rate).replace('.', ',') + '%'}</span>` : ''}
        ${c.active ? '' : '<span class="caption faint">desativado</span>'}<button class="btn btn-text btn-sm" data-es="client-edit" data-id="${c.id}">Editar</button></div>`).join('')}</div>`
    : '<p class="muted" style="margin:0">Nenhum cliente cadastrado ainda.</p>'}</section>
    ${admin ? `<section class="panel"><div class="panel-head"><div><h2 class="h-card">Regras da esteira</h2><span class="caption muted">Fora da UF da agência a visita técnica é obrigatória. Os avisos de prazo saem com esta antecedência, no dia e no atraso.</span></div></div>
      <form data-es-settings style="display:flex;gap:12px;align-items:flex-end;flex-wrap:wrap"><div class="field"><label for="es-base">UF da agência</label><select class="select input" id="es-base" name="base_uf">${E.cfg.ufs.map((u) => `<option ${u === E.cfg.base_uf ? 'selected' : ''}>${u}</option>`).join('')}</select></div>
        <div class="field"><label for="es-days">Avisar com quantos dias de antecedência</label><input class="input" id="es-days" name="alert_days" type="number" min="1" max="15" value="${E.cfg.alert_days}" style="width:120px"></div>
        <button class="btn btn-ghost" type="submit">Salvar</button></form></section>` : ''}
    ${rulesHtml(E.cfg)}
    ${admin ? `<section class="panel"><div class="panel-head"><div><h2 class="h-card">Google Drive e planilhas</h2><span class="caption muted">Cada demanda ganha sua pasta no Drive, os arquivos da ficha e o comprovante do aceite vão para lá, e as planilhas da equipe são preenchidas sozinhas.</span></div></div><div data-gs-panel><p class="muted" style="margin:0">Carregando…</p></div></section>` : ''}
  </div>`;
}

// ---------- render ----------
let bound = false;
export async function renderEsteira(c) {
  if (!bound) { bind(); bound = true; }
  const r = route();
  if (!E.cfg) {
    c.innerHTML = '<div class="loading">Carregando…</div>';
    try { await load(true); } catch (e) { fail(e); c.innerHTML = `<div class="empty"><div class="h-card">Não foi possível carregar a esteira</div><p>${esc(e.message)}</p></div>`; return; }
    if (!ESTEIRA_ROUTES.includes(route().name)) return;
  }
  if (r.name === 'esteira') store.set('view', r.sub);
  const keep = c.querySelector('.es-board, .es-body, .page-narrow');
  const scrollX = c.querySelector('.es-board')?.scrollLeft, scrollY = c.scrollTop;
  const focusQ = document.activeElement?.matches?.('[data-es-q]') ? document.activeElement.selectionStart : null;
  if (PROD_ROUTES.includes(r.name) || ACOES_ROUTES.includes(r.name) || PAINEL_ROUTES.includes(r.name)) {
    let html;
    try { html = await (PAINEL_ROUTES.includes(r.name) ? painelPage : ACOES_ROUTES.includes(r.name) ? acoesPage : prodPage)(r.name, E.cfg); } catch (e) { fail(e); return; }
    if (route().name !== r.name) return;
    c.innerHTML = html; c.scrollTop = keep ? scrollY : 0;
    syncDemand();
    return;
  }
  c.innerHTML = r.name === 'mural' ? muralView() : r.name === 'hoje' ? hojeView() : r.name === 'modelos' ? modelosView() : esteiraView(r);
  if (r.name === 'modelos') mountGsync(c);
  if (keep) { c.scrollTop = scrollY; const b = c.querySelector('.es-board'); if (b && scrollX) b.scrollLeft = scrollX; }
  if (focusQ !== null) { const q = c.querySelector('[data-es-q]'); q?.focus(); q?.setSelectionRange(focusQ, focusQ); }
  syncDemand();
}
const rerender = () => { const c = document.querySelector('.content'); if (c && ESTEIRA_ROUTES.includes(route().name)) renderEsteira(c); };

// Chamado pelo app quando chega um evento em tempo real da esteira
let refreshTimer;
export function esteiraRefresh(ev) {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    if (!E.cfg) return;
    if (document.querySelector('.es-card.dragging') || document.activeElement?.matches?.('[data-es-q], [data-pr-q], [data-ac-q]')) return;
    try { await load(true); } catch { return; }
    rerender();
    if (E.ficha && (!ev?.demand_id || ev.demand_id === E.ficha) && !fichaBusy()) openFicha(E.ficha, true);
  }, 300);
}

// Abre ou fecha a ficha conforme o endereço (?demanda=ID)
export function syncDemand() {
  const r = route();
  if (!ESTEIRA_ROUTES.includes(r.name) && !r.demand) { if (E.ficha) closeFichaNow(); return; }
  if (r.demand && r.demand !== E.ficha) openFicha(r.demand);
  else if (!r.demand && E.ficha) closeFichaNow();
}
function closeFichaNow() { const close = E.closeFicha; E.ficha = null; E.closeFicha = null; close?.(); }

// ---------- ficha da demanda ----------
const fichaBusy = () => !!document.querySelector('.es-ficha :is(input, textarea, select):focus');
const yesNo = (name, value, labels = ['Sim', 'Não']) => `<select class="select input" name="${name}"><option value="">Não definido</option><option value="1" ${value === 1 ? 'selected' : ''}>${labels[0]}</option><option value="0" ${value === 0 ? 'selected' : ''}>${labels[1]}</option></select>`;

async function openFicha(id, refresh = false) {
  let d;
  if (!E.cfg) { try { await load(true); } catch (e) { fail(e); return; } }
  try { d = await api('GET', '/api/demands/' + encodeURIComponent(id)); } catch (e) { fail(e); if (!refresh) go(route().base); return; }
  const old = document.querySelector('.es-ficha');
  if (refresh && !old) return;
  const html = fichaHtml(d);
  if (old) { const sc = old.querySelector('.es-ficha-scroll')?.scrollTop; old.innerHTML = html; bindFicha(old, d); const el = old.querySelector('.es-ficha-scroll'); if (el && sc) el.scrollTop = sc; E.ficha = d.id; return; }
  E.ficha = d.id;
  let closedByUs = false;
  const close = dialog(html, (m) => {
    m.classList.remove('modal-sm');
    m.classList.add('es-ficha');
    m.tabIndex = -1;
    bindFicha(m, d);
    // o diálogo foca o primeiro campo; na ficha o foco fica na janela, para abrir no topo (etapas) e sem teclado no celular
    requestAnimationFrame(() => { m.focus({ preventScroll: true }); m.querySelector('.es-ficha-scroll').scrollTop = 0; m.querySelector('.es-ficha-main').scrollTop = 0; });
    // fechar pelo Esc, pelo fundo ou pelo X volta o endereço para a tela
    const obs = new MutationObserver(() => { if (!document.body.contains(m) && !closedByUs) { obs.disconnect(); if (E.ficha) { E.ficha = null; E.closeFicha = null; if (route().demand) go(route().base); } } });
    obs.observe(document.body, { childList: true });
  });
  E.closeFicha = () => { closedByUs = true; close(); };
}

function fichaHtml(d) {
  const sts = E.cfg.sectors[d.sector].stages, idx = sts.findIndex((s) => s.id === d.stage), st = sts[idx];
  const open = d.status === 'open', last = idx === sts.length - 1;
  const canReject = open && ['orcamento', 'aprovacao'].includes(d.stage);
  const outside = d.sector === 'producao' && d.uf !== E.cfg.base_uf;
  const statusBadge = d.status === 'rejected' ? `<span class="status-pill" style="--c:var(--danger)"><span class="dot"></span>Não aprovado</span>`
    : d.status === 'done' ? `<span class="status-pill" style="--c:var(--success)"><span class="dot"></span>Entregue</span>` : stagePill(st);
  return `<div class="modal-head"><div class="crumbs" style="display:flex;gap:10px;align-items:center"><span class="es-mono es-code-big">${esc(d.code)}</span><span class="muted ellipsis">${esc(E.cfg.sectors[d.sector].name)} · ${esc(d.client_name)} · ${esc(d.uf)}</span></div>
      ${statusBadge}<button class="icon-btn" data-es="copy-link" data-id="${d.id}" title="Copiar link" aria-label="Copiar link">${icon('link')}</button>
      ${S.me.role === 'admin' ? `<button class="icon-btn" data-es="delete" data-id="${d.id}" title="Excluir demanda" aria-label="Excluir demanda">${icon('trash')}</button>` : ''}
      <button class="icon-btn" data-close aria-label="Fechar">${icon('x')}</button></div>
    <div class="es-ficha-scroll"><div class="es-ficha-main">
      <form data-es-form class="es-form">
        <div class="field"><label for="f-title">Pedido</label><input class="input es-title" id="f-title" name="title" value="${esc(d.title)}" required></div>
        <div class="field"><label for="f-desc">Descrição do pedido</label><textarea class="textarea" id="f-desc" name="description" rows="4" placeholder="O pedido como o cliente escreveu">${esc(d.description)}</textarea></div>
        <div class="es-grid">
          <div class="field"><label for="f-client">Cliente</label><select class="select input" id="f-client" name="client_id">${E.cfg.clients.filter((c) => c.active || c.id === d.client_id).map((c) => `<option value="${c.id}" ${c.id === d.client_id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>
          <div class="field"><label for="f-req">Solicitante</label><input class="input" id="f-req" name="requester" value="${esc(d.requester)}" placeholder="Quem pediu"></div>
          <div class="field"><label for="f-qty">Quantidade</label><input class="input" id="f-qty" name="quantity" value="${esc(d.quantity)}"></div>
          <div class="field"><label for="f-uf">UF</label><select class="select input" id="f-uf" name="uf">${E.cfg.ufs.map((u) => `<option ${u === d.uf ? 'selected' : ''}>${u}</option>`).join('')}</select></div>
          <div class="field"><label for="f-city">Cidade</label><input class="input" id="f-city" name="city" value="${esc(d.city)}"></div>
          <div class="field"><label for="f-place">Loja ou local</label><input class="input" id="f-place" name="place" value="${esc(d.place)}"></div>
          <div class="field"><label for="f-reqat">Data do pedido</label><input class="input" id="f-reqat" name="requested_at" type="date" value="${esc(d.requested_at)}" required></div>
          <div class="field"><label for="f-deadline">Prazo do cliente</label><input class="input" id="f-deadline" name="client_deadline" type="date" value="${esc(d.client_deadline)}" required></div>
          <div class="field"><label for="f-exec">Data da execução</label><input class="input" id="f-exec" name="execution_date" type="date" value="${esc(d.execution_date || '')}"></div>
          <div class="field"><label for="f-owner">Responsável</label><select class="select input" id="f-owner" name="owner_id"><option value="">Sem responsável</option>${S.users.filter((u) => u.active !== 0 || u.id === d.owner_id).map((u) => `<option value="${u.id}" ${u.id === d.owner_id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></div>
          <div class="field"><label>Já tem arte?</label>${yesNo('has_art', d.has_art)}</div>
          ${d.sector === 'producao' ? `<div class="field"><label>Visita técnica</label>${outside ? `<select class="select input" name="needs_visit" disabled><option>Obrigatória (fora de ${esc(E.cfg.base_uf)})</option></select>` : yesNo('needs_visit', d.needs_visit, ['Precisa', 'Não precisa'])}</div>` : ''}
          <div class="field"><label for="f-row">Linha na Produção 360º</label><input class="input" id="f-row" name="sheet_row" value="${esc(d.sheet_row)}" placeholder="Referência da planilha"></div>
        </div>
        <div class="es-save" data-es-save hidden><span class="caption muted">Alterações não salvas</span><button class="btn btn-primary btn-sm" type="submit">Salvar ficha</button></div>
      </form>
      <section class="es-steps-sec"><h3 class="h-card es-sec">Etapas e prazos</h3>
        <div class="es-steps">${sts.map((s, i) => {
    const skipped = s.id === 'visita' && d.needs_visit === 0;
    const state = d.status === 'done' || i < idx ? 'past' : i === idx ? 'now' : 'next';
    return `<div class="es-step ${state} ${skipped ? 'skipped' : ''}" style="--c:${esc(s.color)}"><span class="es-step-dot">${state === 'past' && !skipped ? icon('check', 'sm') : i + 1}</span>
      <div style="min-width:0;flex:1"><b>${esc(s.name)}</b><span class="caption muted" style="display:block">${skipped ? 'Sem visita técnica nesta demanda' : `${esc(s.owner)} · ${esc(s.artifact)}`}</span></div>
      <input class="date-input ${dayState(state === 'now' && open ? d.deadlines[s.id] : '')}" type="date" value="${esc(d.deadlines[s.id] || '')}" data-es-deadline="${s.id}" aria-label="Prazo de ${esc(s.name)}" ${skipped ? 'disabled' : ''}></div>`;
  }).join('')}</div>
        ${open ? `<p class="caption muted es-gate">Para sair de ${esc(st.name)}: ${esc(st.gate)}.</p>` : ''}
        ${d.status === 'rejected' ? `<p class="es-reject">Motivo da recusa: ${esc(d.reject_reason || '')}</p>` : ''}
        <div class="es-actions">
          ${open ? `<button class="btn btn-primary" data-es="advance" data-id="${d.id}">${last ? 'Concluir entrega' : `Avançar para ${esc(nextStage(d)?.name || '')}`}</button>
            ${idx > 0 ? `<button class="btn btn-ghost" data-es="back" data-id="${d.id}">Voltar etapa</button>` : ''}
            ${canReject ? `<button class="btn btn-danger" data-es="reject" data-id="${d.id}">Orçamento não aprovado</button>` : ''}`
    : `<button class="btn btn-primary" data-es="reopen" data-id="${d.id}">Reabrir demanda</button>`}
        </div></section>
      ${acaoFichaHtml(d, E.cfg)}
      ${quoteHtml(d, E.cfg)}
      ${prodFichaHtml(d, E.cfg)}
      ${driveLinkHtml(d)}${filesHtml(d, E.cfg)}
    </div>
    <aside class="es-ficha-side"><h3 class="h-card es-sec">Histórico</h3>
      <form data-es-note class="es-note-form"><textarea class="textarea" name="text" rows="2" placeholder="Anotar andamento, combinado com cliente ou fornecedor" aria-label="Anotação"></textarea><button class="btn btn-ghost btn-sm" type="submit">Anotar</button></form>
      <div class="es-feed">${d.events.map((e) => `<div class="es-ev ${e.type}">${avatar(userById(e.user_id), 'sm')}<div style="min-width:0"><div><b>${esc(firstName(e.user_id) || 'Sistema')}</b> <span class="muted">${esc(eventLine(e, d))}</span></div><span class="caption faint">${timeAgo(e.created_at)}</span></div></div>`).join('')}</div>
    </aside></div>`;
}
function nextStage(d) {
  const sts = E.cfg.sectors[d.sector].stages;
  let i = sts.findIndex((s) => s.id === d.stage) + 1;
  if (sts[i]?.id === 'visita' && d.needs_visit === 0) i++;
  return sts[i];
}
const FIELD_LABELS = { title: 'o pedido', description: 'a descrição', quantity: 'a quantidade', requester: 'o solicitante', uf: 'a UF', city: 'a cidade', place: 'o local', client_id: 'o cliente',
  owner_id: 'o responsável', execution_date: 'a data da execução', client_deadline: 'o prazo do cliente', has_art: 'a arte', needs_visit: 'a visita técnica', sheet_row: 'a linha da planilha', requested_at: 'a data do pedido' };
function eventLine(e, d) {
  if (e.type === 'fields') {
    const keys = Object.keys(e.data.changes || {});
    const one = keys.length === 1 ? e.data.changes[keys[0]] : null;
    const val = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? short(v) : v);
    return `alterou ${keys.map((k) => FIELD_LABELS[k] || k).join(', ')}${one && typeof one.to === 'string' && one.to.length < 60 ? ` para ${val(one.to)}` : ''}`;
  }
  if (e.type === 'note') return `anotou: ${e.data.text}`;
  const t = eventText(e, d);
  return t.charAt(0).toLowerCase() + t.slice(1);
}

function bindFicha(m, d) {
  bindQuote(m, d, async () => { await load(true); rerender(); await openFicha(d.id, true); });
  const form = m.querySelector('[data-es-form]'), save = m.querySelector('[data-es-save]');
  const dirty = () => { save.hidden = false; };
  form.addEventListener('input', dirty);
  form.addEventListener('change', dirty);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = form.elements, tri = (v) => (v === '' ? null : v === '1');
    const body = { title: f.title.value, description: f.description.value, client_id: f.client_id.value, requester: f.requester.value, quantity: f.quantity.value, uf: f.uf.value, city: f.city.value, place: f.place.value,
      requested_at: f.requested_at.value, client_deadline: f.client_deadline.value, execution_date: f.execution_date.value || null, owner_id: f.owner_id.value || null, has_art: tri(f.has_art.value), sheet_row: f.sheet_row.value };
    if (f.needs_visit && !f.needs_visit.disabled) body.needs_visit = tri(f.needs_visit.value);
    try { await api('PATCH', '/api/demands/' + d.id, body); toast('Ficha salva'); await load(true); rerender(); openFicha(d.id, true); } catch (ex) { fail(ex); }
  });
  m.querySelectorAll('[data-es-deadline]').forEach((inp) => inp.addEventListener('change', async () => {
    try { await api('PATCH', '/api/demands/' + d.id, { deadlines: { [inp.dataset.esDeadline]: inp.value || null } }); await load(true); rerender(); if (save.hidden) openFicha(d.id, true); } catch (ex) { fail(ex); }
  }));
  m.querySelector('[data-es-note]').addEventListener('submit', async (e) => {
    e.preventDefault();
    const ta = e.target.elements.text;
    if (!ta.value.trim()) return;
    try { await api('POST', `/api/demands/${d.id}/notes`, { text: ta.value }); ta.value = ''; await load(true); rerender(); if (save.hidden) openFicha(d.id, true); } catch (ex) { fail(ex); }
  });
}

// ---------- diálogos ----------
function ask(title, label, { ok = 'Confirmar', danger = false, placeholder = '' } = {}) {
  return new Promise((resolve) => {
    let done = false;
    dialog(`<h2 class="h-section">${esc(title)}</h2><form style="display:flex;flex-direction:column;gap:16px"><div class="field"><label for="es-ask">${esc(label)}</label>
      <textarea class="textarea" id="es-ask" rows="3" required placeholder="${esc(placeholder)}"></textarea></div>
      <div style="display:flex;gap:8px;justify-content:flex-end"><button type="button" class="btn btn-text" data-close>Cancelar</button><button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" type="submit">${esc(ok)}</button></div></form>`, (m, close) => {
      m.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); const v = m.querySelector('textarea').value.trim(); if (!v) return; done = true; close(); resolve(v); });
      const obs = new MutationObserver(() => { if (!document.body.contains(m)) { obs.disconnect(); if (!done) resolve(null); } });
      obs.observe(document.body, { childList: true, subtree: true });
    });
  });
}

// Lê um pedido colado do WhatsApp no formato "Campo: valor"
function parsePedido(text) {
  const out = {}, rest = [];
  const norm = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[*_]/g, '').trim();
  const date = (v) => {
    const m = /(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?/.exec(v);
    if (!m) return null;
    let y = m[3] ? Number(m[3].length === 2 ? '20' + m[3] : m[3]) : new Date().getFullYear();
    const mk = (yy) => `${yy}-${String(m[2]).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
    if (!m[3] && mk(y) < addDays(today(), -60)) y += 1;
    return mk(y);
  };
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*[*_]*([^:]{2,70}?)[*_]*\s*:\s*(.*)$/.exec(line);
    if (!m) { if (/pedido de (\w+)/i.test(line)) { const k = norm(line); out.sector = k.includes('acao') ? 'acoes' : k.includes('manutenc') ? 'manutencao' : 'producao'; } continue; }
    const k = norm(m[1]), v = m[2].replace(/[*_]/g, '').trim();
    if (!v) continue;
    if (k === 'cliente') out.client = v;
    else if (k.startsWith('quem pediu') || k === 'solicitante') out.requester = v;
    else if (k.startsWith('o que') || k === 'pedido' || k.startsWith('tipo de acao')) out.title = out.title ? `${out.title}, ${v}` : v;
    else if (k.startsWith('quantidade') && !out.quantity) out.quantity = v;
    else if (k.startsWith('uf')) {
      const uf = E.cfg.ufs.find((u) => new RegExp(`(^|[^A-Za-z])${u}([^A-Za-z]|$)`).test(v.toUpperCase()));
      if (uf) out.uf = uf;
      const city = v.replace(new RegExp(`\\b${uf || '~'}\\b`, 'i'), '').replace(/^[\s,/e-]+|[\s,/-]+$/g, '').replace(/^e\s+/i, '');
      if (city) out.city = city;
    } else if (k.startsWith('loja') || k.startsWith('local')) out.place = v;
    else if (k.startsWith('data desejada') || k === 'prazo') out.client_deadline = date(v);
    else if (k === 'data') { out.execution_date = date(v); out.client_deadline ||= out.execution_date; }
    else if (k.startsWith('ja tem arte')) out.has_art = /^s/i.test(v) ? 1 : /^n/i.test(v) ? 0 : null;
    else rest.push(`${m[1].replace(/[*_]/g, '').trim()}: ${v}`);
  }
  out.description = text.trim();
  void rest;
  return out;
}

function newDemandDialog(preset = {}) {
  const active = E.cfg.clients.filter((c) => c.active);
  if (!active.length) { toast('Cadastre o primeiro cliente para criar demandas'); clientDialog(null, () => newDemandDialog(preset)); return; }
  dialog(`<h2 class="h-section">Nova demanda</h2>
    <form class="es-new" style="display:flex;flex-direction:column;gap:16px">
      <details class="es-paste"><summary>Colar pedido do WhatsApp</summary>
        <textarea class="textarea" rows="5" data-es-paste placeholder="Cole aqui o modelo preenchido pelo cliente"></textarea>
        <button type="button" class="btn btn-ghost btn-sm" data-es-parse>Preencher com o texto</button></details>
      <div class="es-grid">
        <div class="field"><label for="n-sector">Setor</label><select class="select input" id="n-sector" name="sector">${Object.entries(E.cfg.sectors).map(([id, s]) => `<option value="${id}" ${id === E.sector ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></div>
        <div class="field"><label for="n-client">Cliente</label><select class="select input" id="n-client" name="client_id" required><option value="">Escolha</option>${active.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></div>
      </div>
      <div class="field"><label for="n-title">O que é o pedido</label><input class="input" id="n-title" name="title" required placeholder="Ex.: Adesivo de vidro para 2 lojas"></div>
      <div class="field"><label for="n-desc">Descrição</label><textarea class="textarea" id="n-desc" name="description" rows="3" required placeholder="O pedido como o cliente escreveu"></textarea></div>
      <div class="es-grid">
        <div class="field"><label for="n-req">Quem pediu</label><input class="input" id="n-req" name="requester"></div>
        <div class="field"><label for="n-qty">Quantidade</label><input class="input" id="n-qty" name="quantity"></div>
        <div class="field"><label for="n-uf">UF</label><select class="select input" id="n-uf" name="uf" required><option value="">Escolha</option>${E.cfg.ufs.map((u) => `<option>${u}</option>`).join('')}</select></div>
        <div class="field"><label for="n-city">Cidade</label><input class="input" id="n-city" name="city"></div>
        <div class="field" style="grid-column:1/-1"><label for="n-place">Loja ou local</label><input class="input" id="n-place" name="place"></div>
        <div class="field"><label for="n-deadline">Prazo do cliente</label><input class="input" id="n-deadline" name="client_deadline" type="date" required></div>
        <div class="field"><label for="n-exec">Data da execução</label><input class="input" id="n-exec" name="execution_date" type="date"></div>
        <div class="field"><label for="n-owner">Responsável</label><select class="select input" id="n-owner" name="owner_id">${S.users.filter((u) => u.active !== 0).map((u) => `<option value="${u.id}" ${u.id === S.me.id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></div>
        <div class="field"><label for="n-art">Já tem arte?</label><select class="select input" id="n-art" name="has_art"><option value="">Não sei</option><option value="1">Sim</option><option value="0">Não</option></select></div>
      </div>
      <details class="es-paste"><summary>Demanda que já está em andamento</summary>
        <div class="es-grid"><div class="field"><label for="n-code">Código que ela já tem</label><input class="input" id="n-code" name="code" placeholder="Em branco, o sistema gera"></div>
        <div class="field"><label for="n-stage">Etapa em que está</label><select class="select input" id="n-stage" name="stage"></select></div></div></details>
      <p class="form-error" data-es-err hidden></p>
      <div style="display:flex;gap:8px;justify-content:flex-end"><button type="button" class="btn btn-text" data-close>Cancelar</button><button class="btn btn-primary" type="submit">Criar demanda</button></div>
    </form>`, (m, close) => {
    m.style.maxWidth = '640px';
    const form = m.querySelector('form'), f = form.elements;
    const fillStages = () => { f.stage.innerHTML = stages(f.sector.value).map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join(''); };
    fillStages();
    f.sector.addEventListener('change', fillStages);
    const apply = (p) => {
      if (p.sector) { f.sector.value = p.sector; fillStages(); }
      if (p.client) { const n = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); const c = active.find((x) => n(x.name) === n(p.client)) || active.find((x) => n(x.name).includes(n(p.client)) || n(p.client).includes(n(x.name))); if (c) f.client_id.value = c.id; }
      for (const k of ['title', 'description', 'requester', 'quantity', 'city', 'place', 'client_deadline', 'execution_date', 'uf']) if (p[k]) f[k].value = p[k];
      if (p.has_art === 1 || p.has_art === 0) f.has_art.value = String(p.has_art);
    };
    apply(preset);
    m.querySelector('[data-es-parse]').addEventListener('click', () => {
      const text = m.querySelector('[data-es-paste]').value;
      if (!text.trim()) return;
      const p = parsePedido(text);
      apply(p);
      const lack = [!f.client_id.value && 'cliente', !f.title.value && 'o que é', !f.uf.value && 'UF', !f.client_deadline.value && 'prazo do cliente'].filter(Boolean);
      toast(lack.length ? `Preenchi o que encontrei. Falta: ${lack.join(', ')}.` : 'Pedido preenchido. Confira antes de criar.');
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = m.querySelector('[data-es-err]');
      err.hidden = true;
      const body = { sector: f.sector.value, client_id: f.client_id.value, title: f.title.value, description: f.description.value, requester: f.requester.value, quantity: f.quantity.value, uf: f.uf.value, city: f.city.value, place: f.place.value,
        client_deadline: f.client_deadline.value, execution_date: f.execution_date.value || null, owner_id: f.owner_id.value || null, has_art: f.has_art.value === '' ? null : f.has_art.value === '1' };
      if (f.code.value.trim()) { body.code = f.code.value.trim(); body.stage = f.stage.value; }
      try {
        const d = await api('POST', '/api/demands', body);
        close();
        if (E.sector !== d.sector) { E.sector = d.sector; store.set('sector', d.sector); }
        await load(true);
        toast(`Demanda ${d.code} criada`);
        if (route().name !== 'esteira') go('#/esteira/quadro?demanda=' + d.id); else { rerender(); openDemand(d.id); }
      } catch (ex) { err.textContent = ex.message; err.hidden = false; }
    });
  });
}

function clientDialog(c, after) {
  const admin = S.me.role === 'admin';
  dialog(`<h2 class="h-section">${c ? 'Editar cliente' : 'Novo cliente'}</h2><form style="display:flex;flex-direction:column;gap:16px">
    <div class="field"><label for="c-name">Nome</label><input class="input" id="c-name" name="name" required value="${esc(c?.name || '')}" placeholder="Ex.: Ambev"></div>
    <div class="field"><label for="c-wa">Grupo de WhatsApp (nome, para referência)</label><input class="input" id="c-wa" name="wa_group" value="${esc(c?.wa_group || '')}"></div>
    ${admin ? `<div class="field"><label for="c-rate">Taxa do cliente, em % (em branco usa a padrão)</label><input class="input" id="c-rate" name="rate" inputmode="decimal" value="${c?.rate === null || c?.rate === undefined ? '' : String(c.rate).replace('.', ',')}" placeholder="20,37"></div>` : ''}
    ${c && admin ? `<label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="active" ${c.active ? 'checked' : ''}> Cliente ativo</label>` : ''}
    <p class="form-error" data-es-err hidden></p>
    <div style="display:flex;gap:8px;justify-content:flex-end"><button type="button" class="btn btn-text" data-close>Cancelar</button><button class="btn btn-primary" type="submit">Salvar</button></div></form>`, (m, close) => {
    m.querySelector('form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target.elements;
      const body = { name: f.name.value, wa_group: f.wa_group.value };
      if (f.rate) body.rate = f.rate.value.trim() || null;
      if (f.active) body.active = f.active.checked;
      try { await (c ? api('PATCH', '/api/clients/' + c.id, body) : api('POST', '/api/clients', body)); close(); await load(true); rerender(); after?.(); }
      catch (ex) { const err = m.querySelector('[data-es-err]'); err.textContent = ex.message; err.hidden = false; }
    });
  });
}

async function copy(text, msg) {
  try { await navigator.clipboard.writeText(text); toast(msg); }
  catch { dialog(`<h2 class="h-section">Copie o texto</h2><textarea class="textarea" rows="10" readonly>${esc(text)}</textarea><div style="display:flex;justify-content:flex-end"><button class="btn btn-primary" data-close>Fechar</button></div>`, (m) => m.querySelector('textarea').select()); }
}

// ---------- ações ----------
async function act(fn) { try { await fn(); await load(true); rerender(); if (E.ficha) openFicha(E.ficha, true); } catch (e) { fail(e); } }
async function moveTo(id, to) {
  const d = E.open.find((x) => x.id === id);
  if (!d) return;
  const sts = E.cfg.sectors[d.sector].stages;
  const from = sts.findIndex((s) => s.id === d.stage), target = to === 'prev' ? from - 1 : to === 'next' ? from + 1 : sts.findIndex((s) => s.id === to);
  let reason;
  if (target < from) {
    reason = await ask('Voltar etapa', `Por que a demanda ${d.code} está voltando?`, { ok: 'Voltar etapa', placeholder: 'Ex.: cliente pediu ajuste no orçamento' });
    if (!reason) return;
  }
  await act(() => api('POST', `/api/demands/${id}/move`, { to, reason }));
}
const ACTIONS = {
  new: () => newDemandDialog(),
  sector: (el) => { E.sector = el.dataset.id; store.set('sector', E.sector); E.f.uf = ''; E.f.owner = ''; rerender(); },
  cal: (el) => { const n = Number(el.dataset.d); if (!n) { const d = new Date(); d.setDate(1); E.calMonth = d; } else E.calMonth = new Date(E.calMonth.getFullYear(), E.calMonth.getMonth() + n, 1); rerender(); },
  mine: (el) => { E.mine = el.dataset.v === '1'; store.set('mine', E.mine); rerender(); },
  advance: (el) => moveTo(el.dataset.id, 'next'),
  back: (el) => moveTo(el.dataset.id, 'prev'),
  reject: async (el) => {
    const reason = await ask('Orçamento não aprovado', 'Qual foi o motivo? A demanda sai do quadro e fica guardada em Não aprovados.', { ok: 'Mover para Não aprovados', danger: true, placeholder: 'Ex.: cliente achou o valor alto' });
    if (reason) await act(() => api('POST', `/api/demands/${el.dataset.id}/reject`, { reason }));
  },
  reopen: (el) => act(() => api('POST', `/api/demands/${el.dataset.id}/reopen`, {})),
  delete: async (el) => {
    if (!await confirmDialog('Excluir demanda', 'A demanda e todo o histórico dela são apagados e não voltam. Para um orçamento recusado, prefira Não aprovados.', { ok: 'Excluir', danger: true })) return;
    try { await api('DELETE', '/api/demands/' + el.dataset.id); closeFichaNow(); go(route().base); await load(true); rerender(); toast('Demanda excluída'); } catch (e) { fail(e); }
  },
  'copy-link': (el) => copy(`${location.origin}/#/esteira/quadro?demanda=${el.dataset.id}`, 'Link copiado'),
  'copy-summary': (el) => { const c = clientById(el.dataset.id); copy(summaryText(c, E.open.filter((d) => d.client_id === c.id)), `Resumo de ${c.name} copiado. Cole no grupo do cliente.`); },
  'copy-pauta': () => copy(pautaText(), 'Pauta copiada'),
  'copy-tpl': (el) => copy(TEMPLATES[Number(el.dataset.id)][2], 'Modelo copiado. Cole na conversa com o cliente.'),
  'note-new': async (el) => {
    const c = el.dataset.id ? clientById(el.dataset.id) : null;
    const body = await ask(c ? `Recado sobre ${c.name}` : 'Recado para o time', 'Recado', { ok: 'Publicar' });
    if (body) await act(() => api('POST', '/api/mural/notes', { body, client_id: c?.id || null }));
  },
  'note-del': (el) => act(() => api('DELETE', '/api/mural/notes/' + el.dataset.id)),
  'client-new': () => clientDialog(null),
  'client-edit': (el) => clientDialog(clientById(el.dataset.id)),
};

function bind() {
  const hooks = { cfg: () => E.cfg, refresh: async () => { await load(true); rerender(); if (E.ficha) await openFicha(E.ficha, true); } };
  initProd(hooks); initAcoes(hooks); initPainel({ rerender: () => rerender() });
  document.addEventListener('click', (e) => {
    const a = e.target.closest('[data-es]');
    if (a) { e.preventDefault(); ACTIONS[a.dataset.es]?.(a, e); return; }
    if (e.target.closest('a, button, input, select, textarea, label')) return;
    const d = e.target.closest('[data-demand]');
    if (d && document.querySelector('.content')?.contains(d)) openDemand(d.dataset.demand);
  });
  document.addEventListener('click', (e) => { const b = e.target.closest('button[data-demand]'); if (b) openDemand(b.dataset.demand); });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !e.target.matches?.('[data-demand]')) return;
    openDemand(e.target.dataset.demand);
  });
  let qTimer;
  document.addEventListener('input', (e) => {
    if (!e.target.matches?.('[data-es-q]')) return;
    E.f.q = e.target.value;
    clearTimeout(qTimer);
    qTimer = setTimeout(rerender, 120);
  });
  document.addEventListener('change', (e) => { if (e.target.matches?.('[data-es-filter]')) { E.f[e.target.dataset.esFilter] = e.target.value; rerender(); } });
  document.addEventListener('submit', async (e) => {
    if (e.target.matches?.('[data-oq-rules]')) { e.preventDefault(); await act(() => saveRules(e.target)); toast('Regras do orçamento salvas'); return; }
    if (!e.target.matches?.('[data-es-settings]')) return;
    e.preventDefault();
    const f = e.target.elements;
    await act(() => api('PATCH', '/api/esteira/settings', { base_uf: f.base_uf.value, alert_days: Number(f.alert_days.value) }));
    toast('Regras salvas');
  });
  // arrastar cartões entre etapas
  let dragId = null;
  document.addEventListener('dragstart', (e) => {
    const card = e.target.closest?.('.es-card');
    if (!card) return;
    dragId = card.dataset.demand;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragId);
    requestAnimationFrame(() => card.classList.add('dragging'));
  });
  document.addEventListener('dragend', () => { dragId = null; document.querySelectorAll('.es-card.dragging, .column.drop').forEach((el) => el.classList.remove('dragging', 'drop')); });
  document.addEventListener('dragover', (e) => {
    if (!dragId) return;
    const col = e.target.closest?.('[data-es-drop]');
    document.querySelectorAll('.column.drop').forEach((el) => { if (el !== col) el.classList.remove('drop'); });
    if (!col) return;
    e.preventDefault();
    col.classList.add('drop');
  });
  document.addEventListener('drop', (e) => {
    const col = e.target.closest?.('[data-es-drop]');
    if (!dragId || !col) return;
    e.preventDefault();
    const id = dragId, d = E.open.find((x) => x.id === id);
    if (d && d.stage !== col.dataset.esDrop) moveTo(id, col.dataset.esDrop);
  });
}
