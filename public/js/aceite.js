// Página pública do aceite: o cliente confere o orçamento e o mockup, e aceita, pede ajuste ou recusa.
const token = location.pathname.split('/').filter(Boolean)[1] || '';
const app = document.getElementById('app');
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const brl = (n) => Number(n).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const day = (d) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '');
const when = (iso) => new Date(iso).toLocaleString('pt-BR', { dateStyle: 'long', timeStyle: 'short' });
const qty = (n) => String(n).replace('.', ',');
const base = `/api/public/quotes/${encodeURIComponent(token)}`;
const MARK = { ok: '<path d="m5 12.5 4.5 4.5L19 7.5"/>', warn: '<path d="M12 7v6M12 17h.01"/>', bad: '<path d="M7 7l10 10M17 7 7 17"/>' };

async function call(method, path, body) {
  const res = await fetch(base + path, { method, headers: { 'X-Requested-With': 'mk9', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let data = null;
  try { data = await res.json(); } catch { /* sem corpo */ }
  if (!res.ok) throw new Error(data?.error || 'Não foi possível concluir. Tente de novo em instantes.');
  return data;
}

const state = (kind, title, text, extra = '') => `<section class="card state ${kind === 'ok' ? '' : kind} enter"><div class="mark"><svg viewBox="0 0 24 24" aria-hidden="true">${MARK[kind]}</svg></div><h1>${esc(title)}</h1><p>${text}</p>${extra}</section>`;

function quoteCards(v) {
  const q = v.quote;
  return `<section class="card enter"><p class="kicker">Orçamento ${esc(q.code)} · versão ${q.version}</p><h1>${esc(q.title)}</h1>
      <p class="meta">${[q.client, q.place, [q.city, q.uf].filter(Boolean).join(' · ')].filter(Boolean).map(esc).join(' · ')}</p></section>
    ${v.mockups.length ? `<section class="card enter"><h2>Mockup</h2><div class="mock">${v.mockups.map((m) => `<a href="${base}/files/${encodeURIComponent(m.id)}" target="_blank" rel="noopener">
      ${m.image ? `<img src="${base}/files/${encodeURIComponent(m.id)}" alt="Mockup: ${esc(m.filename)}" loading="lazy">` : `<span class="doc">${esc(m.filename)}</span>`}</a>`).join('')}</div></section>` : ''}
    <section class="card enter"><h2>Itens e valores</h2>
      <table class="lines"><thead><tr><th>Item</th><th>Qtd</th><th>Unitário</th><th>Total</th></tr></thead><tbody>
        ${q.lines.map((l) => `<tr><td>${esc(l.description)}<span class="sub">${qty(l.quantity)} × ${brl(l.unit_price)}${l.lead_time ? ` · prazo ${esc(l.lead_time)}` : ''}</span></td><td>${qty(l.quantity)}</td><td>${brl(l.unit_price)}</td><td>${brl(l.total)}</td></tr>`).join('')}
        ${q.extras.map((e) => `<tr><td>${esc(e.label)}${e.description ? `<span class="sub">${esc(e.description)}</span>` : ''}</td><td></td><td></td><td>${brl(e.total)}</td></tr>`).join('')}
      </tbody></table>
      <div class="total"><span>Total</span><span>${brl(q.total)}</span></div>
      <p class="valid">Orçamento válido até ${day(q.valid_until)}.</p></section>
    ${q.scope ? `<section class="card enter"><h2>Escopo e condições</h2><p class="scope">${esc(q.scope)}</p></section>` : ''}`;
}

function proof(v) {
  const a = v.acceptance;
  return `<dl class="proof"><dt>Aceito por</dt><dd>${esc(a.name)}, ${esc(a.role)} · ${esc(a.email)}</dd><dt>Data e hora</dt><dd>${when(a.at)}</dd>
    <dt>Orçamento</dt><dd>${esc(v.quote.code)}, versão ${v.quote.version} · ${brl(v.quote.total)}</dd><dt>Impressão digital do conteúdo aceito (SHA-256)</dt><dd class="mono">${esc(v.hash)}</dd></dl>`;
}

function render(v) {
  document.title = `Orçamento ${v.quote.code} · MK9`;
  if (v.status === 'accepted') { app.innerHTML = state('ok', 'Orçamento aceito', 'Obrigado. A MK9 já foi avisada e segue com a produção. Guarde esta página como comprovante.', proof(v)) + quoteCards(v); return; }
  if (v.status === 'adjust') { app.innerHTML = state('warn', 'Pedido de ajuste enviado', 'A MK9 recebeu o seu pedido e vai enviar um novo link com o orçamento revisado.'); return; }
  if (v.status === 'refused') { app.innerHTML = state('bad', 'Orçamento recusado', 'A MK9 foi avisada da recusa. Se mudar de ideia, fale com o seu contato na MK9.'); return; }
  if (v.status === 'expired') { app.innerHTML = state('warn', 'A validade deste orçamento venceu', `Ele valia até ${day(v.quote.valid_until)}. Peça um orçamento atualizado ao seu contato na MK9.`) + quoteCards(v); return; }
  if (v.status !== 'sent') { app.innerHTML = state('warn', 'Este orçamento está em revisão', 'A MK9 está atualizando este orçamento e vai enviar um novo link.'); return; }
  const mail = v.verification === 'email';
  app.innerHTML = `${quoteCards(v)}
    <section class="card enter" id="answer"><h2>Aceitar este orçamento</h2>
      <form id="accept" novalidate>
        <div class="grid"><div class="field"><label for="a-name">Nome completo</label><input type="text" id="a-name" name="name" autocomplete="name" required></div>
          <div class="field"><label for="a-role">Cargo</label><input type="text" id="a-role" name="role" autocomplete="organization-title" required></div></div>
        <div class="field"><label for="a-email">E-mail corporativo</label>
          ${mail ? `<div class="code-row"><input type="email" id="a-email" name="email" autocomplete="email" inputmode="email" required><button class="btn btn-ghost btn-sm" type="button" id="send-code">Enviar código</button></div>
            <span class="hint" id="code-hint">Enviamos um código de 6 dígitos para confirmar que o e-mail é seu.</span>` : '<input type="email" id="a-email" name="email" autocomplete="email" inputmode="email" required>'}</div>
        ${mail ? '<div class="field"><label for="a-code">Código recebido por e-mail</label><input type="text" id="a-code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required></div>' : ''}
        <label class="agree"><input type="checkbox" name="agree" required><span>Li o orçamento ${esc(v.quote.code)} (versão ${v.quote.version}), confiro os itens, o mockup e o valor total de <b>${brl(v.quote.total)}</b>, e aceito em nome de ${esc(v.quote.client)}.</span></label>
        <p class="err" id="accept-err" role="alert"></p>
        <button class="btn btn-primary" type="submit">Aceitar orçamento</button>
        <p class="note">Ao aceitar, registramos seu nome, cargo, e-mail, data, hora e endereço de rede, junto da impressão digital deste orçamento.</p>
      </form>
      <div class="others"><button class="btn btn-link" type="button" data-other="adjust">Pedir um ajuste</button><button class="btn btn-link" type="button" data-other="refuse">Recusar o orçamento</button></div>
      <form id="other" hidden novalidate><h2 id="other-title"></h2>
        <div class="field"><label for="o-name">Seu nome</label><input type="text" id="o-name" name="name" autocomplete="name" required></div>
        <div class="field"><label for="o-comment" id="o-label"></label><textarea id="o-comment" name="comment" required></textarea></div>
        <p class="err" id="other-err" role="alert"></p>
        <div class="others" style="justify-content:flex-start"><button class="btn btn-primary" type="submit" id="other-send"></button><button class="btn btn-link" type="button" id="other-cancel">Voltar</button></div>
      </form></section>`;
  bind();
}

function bind() {
  const accept = document.getElementById('accept'), other = document.getElementById('other'), others = app.querySelector('#answer > .others');
  const busy = (btn, on, label) => { btn.disabled = on; if (label) btn.textContent = label; };
  document.getElementById('send-code')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget, err = document.getElementById('accept-err');
    err.textContent = '';
    busy(btn, true, 'Enviando…');
    try {
      await call('POST', '/code', { email: accept.elements.email.value.trim() });
      document.getElementById('code-hint').textContent = 'Código enviado. Ele vale por 15 minutos. Confira também a caixa de spam.';
      document.getElementById('a-code').focus();
      busy(btn, false, 'Enviar de novo');
    } catch (ex) { err.textContent = ex.message; busy(btn, false, 'Enviar código'); }
  });
  accept.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = accept.elements, err = document.getElementById('accept-err'), btn = accept.querySelector('[type=submit]');
    err.textContent = '';
    busy(btn, true, 'Registrando o aceite…');
    try { render(await call('POST', '/accept', { name: f.name.value, role: f.role.value, email: f.email.value, code: f.code?.value, agree: f.agree.checked })); scrollTo({ top: 0 }); }
    catch (ex) { err.textContent = ex.message; busy(btn, false, 'Aceitar orçamento'); }
  });
  let action = 'adjust';
  app.querySelectorAll('[data-other]').forEach((b) => b.addEventListener('click', () => {
    action = b.dataset.other;
    const refuse = action === 'refuse';
    document.getElementById('other-title').textContent = refuse ? 'Recusar o orçamento' : 'Pedir um ajuste';
    document.getElementById('o-label').textContent = refuse ? 'Qual o motivo da recusa?' : 'O que precisa mudar?';
    document.getElementById('other-send').textContent = refuse ? 'Confirmar recusa' : 'Enviar pedido de ajuste';
    if (!other.elements.name.value) other.elements.name.value = accept.elements.name.value;
    accept.hidden = true; others.hidden = true; other.hidden = false;
    (other.elements.name.value ? other.elements.comment : other.elements.name).focus();
  }));
  document.getElementById('other-cancel').addEventListener('click', () => { other.hidden = true; accept.hidden = false; others.hidden = false; });
  other.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = document.getElementById('other-err'), btn = document.getElementById('other-send'), label = btn.textContent;
    err.textContent = '';
    busy(btn, true, 'Enviando…');
    try { render(await call('POST', '/respond', { action, name: other.elements.name.value, comment: other.elements.comment.value })); scrollTo({ top: 0 }); }
    catch (ex) { err.textContent = ex.message; busy(btn, false, label); }
  });
}

call('GET', '').then(render).catch((e) => { app.innerHTML = state('bad', 'Link não encontrado', esc(e.message)); });
