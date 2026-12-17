// Painel da operação (Fase 6): farol por setor, indicadores do mês, gargalos por etapa, atrasadas, clientes, pessoas e dinheiro.
import { esc, api, MONTHS_FULL } from './ui.js';
import { userById, avatar } from './app.js';
import { brl } from './orcamento.js';

export const PAINEL_ROUTES = ['painel'];
let month = '';
const short = (d) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}` : '');
const monthName = (m) => `${MONTHS_FULL[Number(m.slice(5, 7)) - 1]} de ${m.slice(0, 4)}`;
const monthShort = (m) => MONTHS_FULL[Number(m.slice(5, 7)) - 1].slice(0, 3).toLowerCase();
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const stat = (label, value, sub = '', cls = '') => `<div class="stat ${cls}"><div class="caption muted">${esc(label)}</div><div class="v">${esc(value)}</div>${sub ? `<div class="caption muted pn-sub">${esc(sub)}</div>` : ''}</div>`;
const panel = (title, body, sub = '') => `<section class="panel"><div class="panel-head"><div><h2 class="h-card">${esc(title)}</h2>${sub ? `<span class="caption muted">${esc(sub)}</span>` : ''}</div></div>${body}</section>`;

function farol(s) {
  const seg = (n, cls) => (n ? `<span class="${cls}" style="flex:${n}"></span>` : '');
  const light = s.late ? 'late' : s.soon ? 'soon' : 'ok';
  const word = { ok: 'No prazo', soon: 'Atenção', late: 'Atrasos' }[light];
  return `<div class="pn-farol"><div class="pn-farol-head"><b>${esc(s.name)}</b><span class="pn-light ${s.total ? light : 'none'}">${s.total ? word : 'Sem demandas'}</span></div>
    <div class="pn-big">${s.total}<span class="caption muted"> em andamento</span></div>
    <div class="pn-bar" role="img" aria-label="${s.ok} no prazo, ${s.soon} vencem em breve, ${s.late} atrasadas">${s.total ? seg(s.ok, 'ok') + seg(s.soon, 'soon') + seg(s.late, 'late') : ''}</div>
    <div class="caption muted">${s.ok} no prazo · ${s.soon} vencem em breve · <span class="${s.late ? 'pn-late' : ''}">${plural(s.late, 'atrasada', 'atrasadas')}</span></div></div>`;
}
function stagesHtml(sectors) {
  const used = sectors.filter((s) => s.total);
  if (!used.length) return '<p class="muted" style="margin:0">Nenhuma demanda em andamento.</p>';
  return used.map((s) => { const max = Math.max(...s.stages.map((x) => x.count), 1); return `<div class="pn-stages"><span class="eyebrow">${esc(s.name)}</span>${s.stages.map((st) => `<div class="pn-stage ${st.count ? '' : 'zero'}">
      <span class="ellipsis">${esc(st.name)}</span><span class="pn-track"><span style="width:${(st.count / max) * 100}%;background:${esc(st.color)}"></span></span>
      <b>${st.count}</b><span class="caption muted">${st.count ? `${plural(st.avg_days, 'dia', 'dias')} em média${st.late ? ` · <span class="pn-late">${plural(st.late, 'atrasada', 'atrasadas')}</span>` : ''}` : ''}</span></div>`).join('')}</div>`; }).join('');
}
function seriesHtml(d) {
  const max = Math.max(...d.series.flatMap((m) => [m.created, m.delivered]), 1);
  return `<div class="pn-legend"><span><i class="a"></i>Pedidos</span><span><i class="b"></i>Entregues</span></div>
    <div class="pn-cols">${d.series.map((m) => `<div class="pn-col ${m.month === d.month ? 'on' : ''}"><div class="pn-col-bars">
      <span class="a" style="height:${(m.created / max) * 100}%" title="${m.created} pedidos"><em>${m.created || ''}</em></span><span class="b" style="height:${(m.delivered / max) * 100}%" title="${m.delivered} entregues"><em>${m.delivered || ''}</em></span></div>
      <span class="caption muted">${monthShort(m.month)}</span>${m.sold !== undefined ? `<span class="caption pn-sold">${m.sold ? brl(m.sold).replace(/,\d\d$/, '') : ''}</span>` : ''}</div>`).join('')}</div>`;
}

export async function painelPage(name, cfg) {
  const d = await api('GET', '/api/esteira/dashboard' + (month ? `?month=${month}` : ''));
  month = d.month;
  const k = d.kpis, f = d.finance, o = d.ops;
  const sectorName = (id) => cfg.sectors[id]?.name || id, stageName = (x) => cfg.sectors[x.sector]?.stages.find((s) => s.id === x.stage)?.name || x.stage;
  return `<div class="page-narrow pn"><div class="es-head pn-head" style="padding-inline:0"><div style="min-width:0;flex:1"><h1 class="h-display">Painel da operação</h1><p class="muted" style="margin:6px 0 0">A esteira inteira em números. O farol mostra o que está em andamento agora; os indicadores são de ${esc(monthName(d.month))}.</p></div>
      <select class="select input input-sm" data-pn-month aria-label="Mês dos indicadores" style="width:190px">${[...d.months].reverse().map((m) => `<option value="${m}" ${m === d.month ? 'selected' : ''}>${esc(monthName(m))}</option>`).join('')}</select></div>
    <div class="pn-farois">${d.sectors.map(farol).join('')}</div>
    <div class="stats pn-stats">${stat('Pedidos no mês', String(k.created))}${stat('Entregues no mês', String(k.delivered))}
      ${stat('Entregues no prazo', k.on_time_pct === null ? '—' : `${k.on_time_pct}%`, k.lead_days === null ? 'Sem entregas no mês' : `Do pedido à entrega: ${plural(k.lead_days, 'dia', 'dias')} em média`, k.on_time_pct !== null && k.on_time_pct < 80 ? 'bad' : '')}
      ${stat('Orçamentos aceitos', k.accept_pct === null ? '—' : `${k.accept_pct}%`, `${plural(k.quotes_answered, 'resposta', 'respostas')} de clientes${k.rejected ? ` · ${plural(k.rejected, 'não aprovada', 'não aprovadas')}` : ''}`)}</div>
    ${f ? `<div class="stats pn-stats">${stat('Vendido', brl(f.sold), plural(f.demands, 'demanda aceita', 'demandas aceitas'))}${stat('Impostos', brl(f.tax))}${stat('Custos', brl(f.cost), 'Itens, logística, diárias e caixa')}${stat('Margem', brl(f.margin), `${String(f.margin_pct).replace('.', ',')}% do vendido`, f.margin < 0 ? 'bad' : '')}</div>` : ''}
    ${panel('Onde as demandas estão', stagesHtml(d.sectors), 'Quantas demandas em cada etapa e há quantos dias, em média, estão paradas nela.')}
    ${panel('Atrasadas', d.late.length ? `<div class="pr-pays">${d.late.map((x) => `<div class="pr-pay late" data-demand="${x.id}" tabindex="0"><span class="pr-pay-due"><b>${short(x.due)}</b><span class="caption">prazo</span></span>
      <span style="min-width:0"><b class="ellipsis" style="display:block">${esc(x.title)}</b><span class="caption muted ellipsis" style="display:block"><span class="es-mono">${esc(x.code)}</span> · ${esc(x.client_name)} · ${esc(sectorName(x.sector))} · ${esc(stageName(x))}</span></span>
      <span></span><span class="pr-pay-act">${avatar(userById(x.owner_id), 'sm')}</span></div>`).join('')}</div>` : '<p class="muted" style="margin:0">Nenhuma demanda atrasada.</p>', d.open.late > d.late.length ? `Mostrando as ${d.late.length} mais antigas de ${d.open.late}.` : '')}
    <div class="pn-two">${panel('Últimos seis meses', seriesHtml(d), f ? 'Pedidos e entregas por mês, com o valor vendido.' : 'Pedidos e entregas por mês.')}
      ${panel('Operação em aberto', `<div class="pn-ops"><a href="#/pagamentos"><span>Pagamentos a fornecedores</span><b>${brl(o.payments_pending)}</b><span class="caption ${o.payments_late ? 'pn-late' : 'muted'}">${o.payments_late ? `${brl(o.payments_late)} em atraso` : 'nada em atraso'}</span></a>
        <a href="#/logistica"><span>Entregas e recolhas</span><b>${o.logistics_pending}</b><span class="caption ${o.logistics_late ? 'pn-late' : 'muted'}">${o.logistics_late ? plural(o.logistics_late, 'atrasada', 'atrasadas') : 'nenhuma atrasada'}${o.in_field ? ` · ${o.in_field} em campo` : ''}</span></a>
        <a href="#/promotoras"><span>Diárias a pagar</span><b>${brl(o.shifts_pending)}</b><span class="caption muted">promotoras</span></a></div>`)}</div>
    <div class="pn-two">${panel('Por cliente', d.clients.length ? `<div class="pn-table"><div class="pn-tr h"><span>Cliente</span><span>Em andamento</span><span>Atrasadas</span><span>Entregues</span>${f ? '<span>Vendido</span>' : ''}</div>
        ${d.clients.map((c) => `<div class="pn-tr"><b class="ellipsis">${esc(c.name)}</b><span>${c.open}</span><span class="${c.late ? 'pn-late' : ''}">${c.late}</span><span>${c.delivered}</span>${f ? `<span>${brl(c.sold)}</span>` : ''}</div>`).join('')}</div>` : '<p class="muted" style="margin:0">Sem movimento.</p>')}
      ${panel('Por pessoa', d.owners.length ? `<div class="pn-table three"><div class="pn-tr h"><span>Responsável</span><span>Em andamento</span><span>Vencem em breve</span><span>Atrasadas</span></div>
        ${d.owners.map((w) => `<div class="pn-tr"><b class="ellipsis">${esc(userById(w.id)?.name || 'Sem responsável')}</b><span>${w.total}</span><span>${w.soon}</span><span class="${w.late ? 'pn-late' : ''}">${w.late}</span></div>`).join('')}</div>` : '<p class="muted" style="margin:0">Nenhuma demanda em andamento.</p>')}</div>
  </div>`;
}
export function initPainel(c) {
  document.addEventListener('change', (e) => { if (e.target.matches?.('[data-pn-month]')) { month = e.target.value; c.rerender(); } });
}
