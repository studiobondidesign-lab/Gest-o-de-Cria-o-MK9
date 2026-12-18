// Orçamento na ficha da demanda: cotações, cálculo, aprovação interna, envio para aceite e arquivos.
import { esc, icon, api, toast, fail, dialog, fmtDate, fmtSize, timeAgo } from './ui.js';
import { S, userById } from './app.js';

export const brl = (n) => (n === null || n === undefined ? '' : Number(n).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));
const pctText = (n) => `${String(n).replace('.', ',')}%`;
const first = (id) => (userById(id)?.name || '').split(' ')[0] || 'Alguém';
const short = (d) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '');
const when = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '');
const qty = (n) => String(n).replace('.', ',');
const SCOPE = {}; // texto do escopo em edição, por demanda (a ficha é redesenhada a cada alteração)

const STATUS = { pending: ['Aguardando aprovação', 'var(--warning)'], returned: ['Devolvido para ajuste', 'var(--danger)'], approved: ['Aprovado internamente', 'var(--success)'],
  sent: ['Com o cliente', 'var(--mk9-sky)'], accepted: ['Aceito pelo cliente', 'var(--success)'], refused: ['Recusado pelo cliente', 'var(--danger)'], adjust: ['Cliente pediu ajuste', 'var(--warning)'] };
const pill = (st) => `<span class="status-pill" style="--c:${STATUS[st]?.[1] || 'var(--text-faint)'}"><span class="dot"></span>${esc(STATUS[st]?.[0] || st)}</span>`;

export const QUOTE_EVENTS = {
  quote_submitted: (e) => `Orçamento v${e.data.version} enviado para aprovação (${brl(e.data.total)})`,
  quote_approved: (e) => `Orçamento v${e.data.version} aprovado${e.data.note ? `: ${e.data.note}` : ''}`,
  quote_returned: (e) => `Orçamento v${e.data.version} devolvido${e.data.note ? `: ${e.data.note}` : ''}`,
  quote_sent: (e) => `Orçamento v${e.data.version} enviado ao cliente para aceite`,
  quote_unsent: (e) => `Envio do orçamento v${e.data.version} ao cliente cancelado`,
  quote_accepted: (e) => `Cliente aceitou o orçamento v${e.data.version} (${e.data.name}, ${e.data.role})`,
  quote_refused: (e) => `Cliente recusou o orçamento v${e.data.version}: ${e.data.comment}`,
  quote_adjust: (e) => `Cliente pediu ajuste no orçamento v${e.data.version}: ${e.data.comment}`,
  file: (e) => `Anexou ${e.data.filename}`, file_removed: (e) => `Removeu o arquivo ${e.data.filename}`,
};

function totalsHtml(calc, cfg) {
  const rows = [['Custo com fornecedores', brl(calc.cost)]];
  if (cfg.sees_margin && calc.rate !== undefined) {
    rows.push([`Taxa do cliente (${pctText(calc.rate)})`, brl(calc.tax)], [`Gordura aplicada`, pctText(calc.fat)], ['Líquido (preço menos taxa)', brl(calc.net)],
      ['Margem', `${brl(calc.margin)} · ${pctText(calc.margin_pct)}`]);
  }
  return `<div class="oq-totals">${rows.map(([k, v]) => `<div><span class="muted">${esc(k)}</span><span>${esc(v)}</span></div>`).join('')}
    <div class="oq-total"><span>Preço para o cliente</span><span>${brl(calc.total)}</span></div></div>`;
}
function linesTable(calc) {
  return `<div class="oq-lines"><div class="oq-line oq-lh"><span>Item</span><span>Qtd</span><span>Custo un.</span><span>Preço un.</span><span>Total</span></div>
    ${calc.lines.map((l) => `<div class="oq-line"><span style="min-width:0"><b class="ellipsis" style="display:block">${esc(l.description)}</b><span class="caption muted ellipsis" style="display:block">${esc(l.supplier || 'Sem cotação escolhida')}${l.lead_time ? ' · ' + esc(l.lead_time) : ''}</span></span>
      <span>${qty(l.quantity)}</span><span>${brl(l.unit_cost)}</span><span>${brl(l.unit_price)}</span><span><b>${brl(l.total)}</b></span></div>`).join('')}
    ${calc.extras.map((e) => `<div class="oq-line"><span><b>${esc(e.label)}</b>${e.description ? ` <span class="muted">${esc(e.description)}</span>` : ''}</span><span></span><span>${brl(e.cost)}</span><span></span><span><b>${brl(e.total)}</b></span></div>`).join('')}</div>`;
}

function bannerHtml(d, v, cfg) {
  if (!v) return '';
  const me = S.me, mine = v.created_by === me.id;
  const head = `<div class="oq-banner-head"><b>Orçamento v${v.version}</b>${pill(v.status)}<span class="spacer" style="flex:1"></span><b>${brl(v.total)}</b></div>`;
  let body = '', actions = '';
  if (v.status === 'pending') {
    const canDecide = cfg.can_approve && (!v.needs_direction || me.role === 'admin');
    body = `<p>Enviado por ${esc(first(v.created_by))} ${timeAgo(v.created_at)}.${v.needs_direction ? ` Precisa da direção${v.doubt ? ', porque foi marcado como dúvida' : ', porque passa do limite de aprovação'}.` : ''}</p>`;
    actions = `${canDecide ? `<button class="btn btn-primary btn-sm" data-oq="approve" data-id="${v.id}">Aprovar</button><button class="btn btn-ghost btn-sm" data-oq="return" data-id="${v.id}">Devolver para ajuste</button>` : ''}
      ${mine || me.role === 'admin' ? `<button class="btn btn-text btn-sm" data-oq="withdraw" data-id="${v.id}">Retirar da aprovação</button>` : ''}`;
  } else if (v.status === 'returned') body = `<p>${esc(first(v.decided_by))} devolveu: ${esc(v.decision_note || '')}. Ajuste abaixo e envie uma nova versão.</p>`;
  else if (v.status === 'approved') {
    body = `<p>Aprovado por ${esc(first(v.decided_by))} ${timeAgo(v.decided_at)}${v.decision_note ? `: ${esc(v.decision_note)}` : ''}. Válido até ${short(v.valid_until)}.</p>`;
    actions = d.status === 'open' ? `<button class="btn btn-primary btn-sm" data-oq="send" data-id="${v.id}">Gerar link de aceite</button>` : '';
  } else if (v.status === 'sent') {
    const link = `${cfg.public_url || location.origin}/aceite/${v.token}`;
    body = `<p>Aguardando o cliente desde ${when(v.sent_at)}. O link vale até ${short(v.valid_until)}.</p>
      <div class="cal-link"><input class="input" readonly value="${esc(link)}" aria-label="Link de aceite"><button class="btn btn-primary" type="button" data-oq="copy-link" data-link="${esc(link)}">Copiar link</button></div>`;
    actions = `<button class="btn btn-ghost btn-sm" data-oq="copy-msg" data-link="${esc(link)}" data-code="${esc(d.code)}" data-until="${short(v.valid_until)}">Copiar mensagem para o cliente</button>
      <button class="btn btn-text btn-sm" data-oq="withdraw" data-id="${v.id}">Cancelar envio</button>`;
  } else if (v.status === 'accepted') {
    const a = v.acceptance;
    body = `<p>Aceito por <b>${esc(a.name)}</b> (${esc(a.role)}, ${esc(a.email)}) em ${when(a.at)}. ${a.email_verified ? 'E-mail confirmado por código.' : 'E-mail informado, sem confirmação por código.'}</p>
      <p class="caption muted oq-hash">Impressão digital do orçamento aceito: ${esc(v.hash)}</p>`;
    actions = `<button class="btn btn-ghost btn-sm" data-oq="receipt" data-id="${v.id}">Ver comprovante</button>`;
  } else if (v.status === 'refused' || v.status === 'adjust') body = `<p>${esc(v.client_comment || '')}</p><p class="muted">Ajuste abaixo e envie uma nova versão, ou mova a demanda para Não aprovados.</p>`;
  return `<div class="oq-banner ${v.status}">${head}${body}${actions ? `<div class="oq-banner-actions">${actions}</div>` : ''}</div>`;
}

function editorHtml(d, q, cfg) {
  const items = q.draft.items;
  return `${items.map((i) => {
    const few = i.options.length > 0 && i.options.length < 3;
    return `<div class="oq-item"><div class="oq-item-head"><input class="input input-sm" value="${esc(i.description)}" data-oq-item="${i.id}" data-f="description" aria-label="Descrição do item">
        <label class="caption muted">Qtd<input class="input input-sm oq-qty" value="${qty(i.quantity)}" inputmode="decimal" data-oq-item="${i.id}" data-f="quantity" aria-label="Quantidade"></label>
        <button class="icon-btn" data-oq="item-del" data-id="${i.id}" aria-label="Remover item" title="Remover item">${icon('trash', 'sm')}</button></div>
      ${i.options.length ? `<div class="oq-opts" role="radiogroup" aria-label="Cotações de ${esc(i.description)}">${i.options.map((o) => `<label class="oq-opt ${o.id === i.chosen_id ? 'on' : ''}">
        <input type="radio" name="ch-${i.id}" ${o.id === i.chosen_id ? 'checked' : ''} data-oq-choose="${i.id}" value="${o.id}">
        <span style="min-width:0"><b class="ellipsis" style="display:block">${esc(o.supplier)}</b><span class="caption muted ellipsis" style="display:block">${[o.lead_time && 'Prazo: ' + o.lead_time, o.payment && 'Pagamento: ' + o.payment, o.note].filter(Boolean).map(esc).join(' · ') || 'Sem prazo e condição informados'}</span></span>
        <b>${brl(o.unit_cost)}</b><button class="icon-btn" type="button" data-oq="opt-del" data-id="${o.id}" aria-label="Remover cotação">${icon('x', 'sm')}</button></label>`).join('')}</div>` : ''}
      ${few ? `<div class="field"><label>Menos de três cotações. Por quê?</label><input class="input input-sm" value="${esc(i.justification)}" data-oq-item="${i.id}" data-f="justification" placeholder="Ex.: só dois fornecedores atendem esta UF"></div>` : ''}
      <form class="oq-add" data-oq-form="option" data-id="${i.id}"><input class="input input-sm" name="supplier" placeholder="Fornecedor" required aria-label="Fornecedor">
        <input class="input input-sm" name="unit_cost" placeholder="Valor unitário" inputmode="decimal" required aria-label="Valor unitário">
        <input class="input input-sm" name="lead_time" placeholder="Prazo" aria-label="Prazo"><input class="input input-sm" name="payment" placeholder="Pagamento" aria-label="Condição de pagamento">
        <button class="btn btn-ghost btn-sm" type="submit">${icon('plus', 'sm')}Cotação</button></form></div>`;
  }).join('')}
    <form class="oq-add oq-add-item" data-oq-form="item"><input class="input input-sm" name="description" placeholder="Novo item do orçamento, ex.: Adesivo de vidro 2x1 m" required aria-label="Novo item">
      <input class="input input-sm oq-qty" name="quantity" placeholder="Qtd" inputmode="decimal" value="1" aria-label="Quantidade"><button class="btn btn-ghost btn-sm" type="submit">${icon('plus', 'sm')}Item</button></form>
    <div class="oq-extras">${q.draft.extras.map((e) => `<div class="oq-extra"><span><b>${esc(cfg.extra_kinds[e.kind] || 'Outro')}</b> <span class="muted">${esc(e.description)}</span></span><b>${brl(e.value)}</b>
      <button class="icon-btn" data-oq="extra-del" data-id="${e.id}" aria-label="Remover">${icon('x', 'sm')}</button></div>`).join('')}
      <form class="oq-add" data-oq-form="extra"><select class="select input input-sm" name="kind" aria-label="Tipo">${Object.entries(cfg.extra_kinds).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select>
        <input class="input input-sm" name="description" placeholder="Descrição" aria-label="Descrição"><input class="input input-sm" name="value" placeholder="Custo" inputmode="decimal" required aria-label="Custo">
        <button class="btn btn-ghost btn-sm" type="submit">${icon('plus', 'sm')}Frete ou deslocamento</button></form></div>
    ${items.length ? totalsHtml(q.calc, cfg) : ''}
    ${items.length ? `<form class="oq-submit" data-oq-form="submit"><div class="field"><label for="oq-scope">Escopo e observações para o cliente</label><textarea class="textarea" id="oq-scope" name="scope" rows="3" placeholder="O que está incluso, prazo de produção, condições">${esc(SCOPE[d.id] ?? q.versions[0]?.scope ?? '')}</textarea></div>
      <div class="oq-submit-row"><div class="field"><label for="oq-valid">Válido até</label><input class="input input-sm" id="oq-valid" name="valid_until" type="date"></div>
        <label class="oq-check"><input type="checkbox" name="doubt"> Tenho dúvida neste orçamento: enviar para a direção</label><span class="spacer" style="flex:1"></span>
        <button class="btn btn-primary" type="submit" ${q.problems.length || d.stage !== 'orcamento' ? 'disabled' : ''}>Enviar para aprovação</button></div>
      ${q.problems.length ? `<ul class="oq-problems">${q.problems.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>` : d.stage !== 'orcamento' ? '<p class="caption muted" style="margin:0">A demanda precisa estar na etapa Orçamento para enviar à aprovação.</p>' : ''}</form>` : ''}`;
}

export function quoteHtml(d, cfg) {
  const q = d.quote;
  if (!q || !cfg.sectors[d.sector].stages.some((s) => s.id === 'orcamento')) return '';
  const v = q.versions[0];
  const locked = d.status !== 'open' || (v && ['pending', 'sent', 'approved', 'accepted'].includes(v.status));
  const older = q.versions.slice(1);
  return `<section class="oq"><h3 class="h-card es-sec">Orçamento</h3>
    ${bannerHtml(d, v, cfg)}
    ${locked ? (v ? `${linesTable(v.calc)}${totalsHtml(v.calc, cfg)}${v.scope ? `<p class="oq-scope"><span class="caption muted">Escopo</span>${esc(v.scope)}</p>` : ''}
      ${['approved'].includes(v.status) && d.status === 'open' ? `<button class="btn btn-text btn-sm" data-oq="revise">Fazer nova versão</button>` : ''}` : '<p class="muted" style="margin:0">Sem orçamento nesta demanda.</p>')
    : editorHtml(d, q, cfg)}
    ${older.length ? `<details class="oq-old"><summary>Versões anteriores (${older.length})</summary>${older.map((o) => `<div class="oq-old-row"><b>v${o.version}</b>${pill(o.status)}<span class="muted">${when(o.created_at)}</span><span class="spacer" style="flex:1"></span><b>${brl(o.total)}</b></div>`).join('')}</details>` : ''}
  </section>`;
}

export function filesHtml(d, cfg) {
  const files = d.files || [];
  return `<section class="oq-files"><h3 class="h-card es-sec">Arquivos <span class="faint caption">${files.length}</span></h3>
    ${files.length ? `<div class="oq-file-list">${files.map((f) => {
    const img = /^image\/(png|jpe?g|gif|webp)$/.test(f.mime);
    return `<div class="oq-file"><a class="oq-thumb" href="/api/demand-files/${f.id}${img ? '?inline=1' : ''}" target="_blank" rel="noopener" aria-label="Abrir ${esc(f.filename)}">${img ? `<img src="/api/demand-files/${f.id}?inline=1" alt="" loading="lazy">` : icon('file', 'lg')}</a>
      <span style="min-width:0;flex:1"><b class="ellipsis" style="display:block">${esc(f.filename)}</b><span class="caption muted">${esc(cfg.file_kinds[f.kind] || 'Outro')} · ${fmtSize(f.size)} · ${esc(first(f.user_id))} · ${esc(fmtDate(f.created_at.slice(0, 10)))}</span></span>
      ${f.user_id === S.me.id || S.me.role === 'admin' ? `<button class="icon-btn" data-oq="file-del" data-id="${f.id}" aria-label="Remover arquivo">${icon('trash', 'sm')}</button>` : ''}</div>`;
  }).join('')}</div>` : ''}
    <div class="oq-upload"><select class="select input input-sm" data-oq-kind aria-label="Tipo de arquivo">${Object.entries(cfg.file_kinds).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select>
      <label class="btn btn-ghost btn-sm">${icon('paperclip', 'sm')}Anexar arquivo<input type="file" multiple hidden data-oq-file></label>
      <span class="caption muted">O mockup anexado aqui aparece para o cliente no link de aceite.</span></div>
  </section>`;
}

function ask(title, label, { ok = 'Confirmar', required = true } = {}) {
  return new Promise((resolve) => {
    let done = false;
    dialog(`<h2 class="h-section">${esc(title)}</h2><form style="display:flex;flex-direction:column;gap:16px"><div class="field"><label for="oq-ask">${esc(label)}</label>
      <textarea class="textarea" id="oq-ask" rows="3" ${required ? 'required' : ''}></textarea></div>
      <div style="display:flex;gap:8px;justify-content:flex-end"><button type="button" class="btn btn-text" data-close>Cancelar</button><button class="btn btn-primary" type="submit">${esc(ok)}</button></div></form>`, (m, close) => {
      m.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); done = true; const v = m.querySelector('textarea').value.trim(); close(); resolve(v); });
      const obs = new MutationObserver(() => { if (!document.body.contains(m)) { obs.disconnect(); if (!done) resolve(null); } });
      obs.observe(document.body, { childList: true, subtree: true });
    });
  });
}
async function copy(text, msg) { try { await navigator.clipboard.writeText(text); toast(msg); } catch { toast('Não consegui copiar. Selecione o texto e copie.', { error: true }); } }

function receiptWindow(r) {
  const q = r.quote, a = r.acceptance;
  const row = (l) => `<tr><td>${esc(l.description || l.label + (l.description ? ' ' + l.description : ''))}</td><td>${l.quantity !== undefined ? qty(l.quantity) : ''}</td><td>${l.unit_price !== undefined ? brl(l.unit_price) : ''}</td><td>${brl(l.total)}</td></tr>`;
  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Aceite ${esc(q.code)} v${q.version}</title><style>
    body{font:14px/1.5 system-ui,sans-serif;color:#111;max-width:760px;margin:32px auto;padding:0 24px}h1{font-size:22px;margin:0 0 4px}h2{font-size:15px;margin:28px 0 8px}
    table{width:100%;border-collapse:collapse}td,th{padding:8px 6px;border-bottom:1px solid #ddd;text-align:left}td:nth-child(n+2),th:nth-child(n+2){text-align:right;white-space:nowrap}
    .tot{font-weight:700;font-size:16px}.box{border:1px solid #bbb;border-radius:8px;padding:14px 16px}.mono{font-family:ui-monospace,monospace;font-size:12px;word-break:break-all}.muted{color:#555}
    @media print{button{display:none}}</style></head><body>
    <img src="${location.origin}/img/mk9-logo-cor.png" alt="MK9" style="height:36px"><h1>Comprovante de aceite de orçamento</h1>
    <p class="muted">Orçamento ${esc(q.code)}, versão ${q.version} · ${esc(q.client)}</p>
    <h2>${esc(q.title)}</h2><p class="muted">${[q.place, q.city, q.uf].filter(Boolean).map(esc).join(' · ')}</p>
    <table><tr><th>Item</th><th>Qtd</th><th>Unitário</th><th>Total</th></tr>${q.lines.map(row).join('')}${q.extras.map((e) => row({ description: `${e.label}${e.description ? ' · ' + e.description : ''}`, total: e.total })).join('')}
      <tr class="tot"><td>Total</td><td></td><td></td><td>${brl(q.total)}</td></tr></table>
    ${q.scope ? `<h2>Escopo</h2><p style="white-space:pre-wrap">${esc(q.scope)}</p>` : ''}
    <h2>Aceite</h2><div class="box"><p><b>${esc(a.name)}</b>, ${esc(a.role)}<br>${esc(a.email)} (${a.email_verified ? 'e-mail confirmado por código' : 'e-mail informado, sem confirmação por código'})</p>
      <p>Data e hora: ${new Date(a.at).toLocaleString('pt-BR', { dateStyle: 'long', timeStyle: 'long' })}<br>Endereço de rede: ${esc(a.ip || '')}<br><span class="muted">${esc(a.user_agent || '')}</span></p>
      <p>Impressão digital (SHA-256) do conteúdo aceito:<br><span class="mono">${esc(r.hash)}</span><br>${r.hash_ok ? 'Conferida: o orçamento guardado é idêntico ao que foi aceito.' : 'ATENÇÃO: o conteúdo guardado não confere com a impressão digital.'}</p></div>
    <p style="margin-top:24px"><button onclick="print()">Imprimir ou salvar em PDF</button></p></body></html>`;
  const w = window.open('', '_blank');
  if (!w) { toast('O navegador bloqueou a janela do comprovante. Permita pop-ups para este site.', { error: true }); return; }
  w.document.write(html); w.document.close();
}

// Liga os controles do orçamento dentro da ficha. "refresh" redesenha a ficha com os dados novos.
export function bindQuote(m, d, refresh) {
  const run = async (fn, msg) => { try { await fn(); if (msg) toast(msg); await refresh(); } catch (e) { fail(e); } };
  const ACT = {
    'item-del': (el) => run(() => api('DELETE', '/api/quote/items/' + el.dataset.id)),
    'opt-del': (el) => run(() => api('DELETE', '/api/quote/options/' + el.dataset.id)),
    'extra-del': (el) => run(() => api('DELETE', '/api/quote/extras/' + el.dataset.id)),
    'file-del': (el) => run(() => api('DELETE', '/api/demand-files/' + el.dataset.id)),
    approve: (el) => run(() => api('POST', `/api/quotes/${el.dataset.id}/decide`, { decision: 'approve' }), 'Orçamento aprovado'),
    return: async (el) => { const note = await ask('Devolver orçamento', 'O que precisa ser ajustado?', { ok: 'Devolver' }); if (note) run(() => api('POST', `/api/quotes/${el.dataset.id}/decide`, { decision: 'return', note })); },
    withdraw: (el) => run(() => api('POST', `/api/quotes/${el.dataset.id}/withdraw`, {})),
    send: (el) => run(async () => { const r = await api('POST', `/api/quotes/${el.dataset.id}/send`, {}); await copy(r.link, 'Link de aceite gerado e copiado'); }),
    'copy-link': (el) => copy(el.dataset.link, 'Link copiado'),
    'copy-msg': (el) => copy(`Olá! Segue o orçamento *${el.dataset.code}* da MK9 para sua aprovação.\n\nÉ só abrir o link, conferir os valores e o mockup, e confirmar o aceite:\n${el.dataset.link}\n\nO link vale até ${el.dataset.until}. Qualquer ajuste, pode pedir pelo próprio link.`, 'Mensagem copiada. Cole na conversa com o cliente.'),
    receipt: async (el) => { try { receiptWindow(await api('GET', `/api/quotes/${el.dataset.id}/receipt`)); } catch (e) { fail(e); } },
    // Nova versão de um orçamento já aprovado: volta a edição marcando o atual como devolvido
    revise: () => run(async () => { const v = d.quote.versions[0]; await api('POST', `/api/quotes/${v.id}/reopen`, {}); }),
  };
  m.querySelectorAll('[data-oq]').forEach((el) => el.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); ACT[el.dataset.oq]?.(el); }));
  m.querySelectorAll('[data-oq-item]').forEach((inp) => inp.addEventListener('change', () => run(() => api('PATCH', '/api/quote/items/' + inp.dataset.oqItem, { [inp.dataset.f]: inp.value }))));
  m.querySelectorAll('[data-oq-choose]').forEach((r) => r.addEventListener('change', () => run(() => api('PATCH', '/api/quote/items/' + r.dataset.oqChoose, { chosen_id: r.value }))));
  m.querySelectorAll('[data-oq-form]').forEach((form) => form.addEventListener('submit', (e) => {
    e.preventDefault(); e.stopPropagation();
    const f = Object.fromEntries(new FormData(form)), kind = form.dataset.oqForm;
    if (kind === 'item') run(() => api('POST', `/api/demands/${d.id}/quote/items`, f));
    else if (kind === 'option') run(() => api('POST', `/api/quote/items/${form.dataset.id}/options`, f));
    else if (kind === 'extra') run(() => api('POST', `/api/demands/${d.id}/quote/extras`, f));
    else if (kind === 'submit') run(async () => { delete SCOPE[d.id]; await api('POST', `/api/demands/${d.id}/quote/submit`, { scope: f.scope, valid_until: f.valid_until || undefined, doubt: !!f.doubt }); }, 'Orçamento enviado para aprovação');
  }));
  // os formulários do orçamento não marcam a ficha como "não salva"
  m.querySelectorAll('.oq, .oq-files').forEach((sec) => { for (const ev of ['input', 'change']) sec.addEventListener(ev, (e) => e.stopPropagation()); });
  m.querySelector('#oq-scope')?.addEventListener('input', (e) => { SCOPE[d.id] = e.target.value; });
  const fileInput = m.querySelector('[data-oq-file]');
  fileInput?.addEventListener('change', () => run(async () => {
    const kind = m.querySelector('[data-oq-kind]').value;
    for (const file of fileInput.files) {
      if (file.size > 25 * 1024 * 1024) { toast(`${file.name} passa de 25 MB`, { error: true }); continue; }
      await api('POST', `/api/demands/${d.id}/files?kind=${kind}`, file, { headers: { 'X-Filename': encodeURIComponent(file.name) } });
    }
  }, 'Arquivo anexado'));
}

// ---------- regras do orçamento (direção), na tela de Modelos e clientes ----------
export function rulesHtml(cfg) {
  const r = cfg.quote_rules;
  if (S.me.role !== 'admin' || !r || r.fat === undefined) return '';
  return `<section class="panel"><div class="panel-head"><div><h2 class="h-card">Regras do orçamento</h2>
    <span class="caption muted">Preço do item = custo do fornecedor ÷ (1 − taxa do cliente) × (1 + gordura). Frete e deslocamento são repassados só com a taxa.</span></div></div>
    <form data-oq-rules class="oq-rules"><div class="es-grid">
      <div class="field"><label for="qr-rate">Taxa padrão (%)</label><input class="input" id="qr-rate" name="default_rate" inputmode="decimal" value="${String(r.default_rate).replace('.', ',')}"></div>
      <div class="field"><label for="qr-fat">Gordura (%)</label><input class="input" id="qr-fat" name="fat" inputmode="decimal" value="${String(r.fat).replace('.', ',')}"></div>
      <div class="field"><label for="qr-limit">Acima deste valor, só a direção aprova (R$)</label><input class="input" id="qr-limit" name="approval_limit" inputmode="decimal" value="${r.approval_limit ?? ''}" placeholder="Sem limite"></div>
      <div class="field"><label for="qr-days">Validade do orçamento (dias)</label><input class="input" id="qr-days" name="validity_days" type="number" min="1" max="180" value="${r.validity_days}"></div></div>
      <div class="field"><label>Quem aprova orçamentos, além dos administradores</label><div class="who-pick">${S.users.filter((u) => u.active !== 0 && u.role !== 'admin').map((u) => `<label class="oq-check"><input type="checkbox" name="approver" value="${u.id}" ${r.approvers.includes(u.id) ? 'checked' : ''}> ${esc(u.name)}</label>`).join('') || '<span class="caption muted">Não há outras pessoas cadastradas.</span>'}</div></div>
      <label class="oq-check"><input type="checkbox" name="hide_margin" ${r.hide_margin ? 'checked' : ''}> Taxa, gordura e margem aparecem só para quem aprova</label>
      <label class="oq-check"><input type="checkbox" name="enforce_gates" ${r.enforce_gates ? 'checked' : ''}> Exigir orçamento aprovado e aceite do cliente para avançar de etapa</label>
      <p class="caption muted" style="margin:0">${cfg.mailer ? 'O código de confirmação do aceite é enviado por e-mail.' : 'Sem serviço de e-mail configurado: o aceite registra nome, cargo, e-mail, data, endereço de rede e impressão digital, mas o e-mail não é confirmado por código.'}</p>
      <div><button class="btn btn-ghost" type="submit">Salvar regras</button></div></form></section>`;
}
export async function saveRules(form) {
  const f = form.elements;
  return api('PATCH', '/api/esteira/quote-rules', { default_rate: f.default_rate.value, fat: f.fat.value, approval_limit: f.approval_limit.value.trim() || null, validity_days: Number(f.validity_days.value),
    hide_margin: f.hide_margin.checked, enforce_gates: f.enforce_gates.checked, approvers: [...form.querySelectorAll('[name=approver]:checked')].map((c) => c.value) });
}
