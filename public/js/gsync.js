// Ligação com o Google Drive e as planilhas (MK9 360, fase 3). Painel do administrador em Modelos e clientes.
import { esc, icon, api, toast, fail, confirmDialog, timeAgo } from './ui.js';

const KIND = { folder: 'Pasta', files: 'Arquivos', proof: 'Comprovante do aceite', controle: 'CONTROLE 360°', andamento: 'Demandas em andamento', orcamento: 'Orçamentos', producao: 'Aba de faturamento', pagamentos: 'Pagamentos', logistica: 'Logística', programacao: 'Programação de Eventos' };
let G = null;

function link(url, text) { return url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(text)}</a>` : ''; }

function panelHtml(s) {
  if (!s.configured) {
    return `<p class="muted" style="margin:0">Falta cadastrar no servidor as chaves do Google (GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET). No Google Cloud, ative as APIs do Drive e do Sheets e inclua este endereço de retorno autorizado no cliente OAuth:</p>
      <p class="mono caption" style="margin:8px 0 0;word-break:break-all">${esc(s.redirect_uri)}</p>`;
  }
  if (!s.connected) {
    return `<p class="muted" style="margin:0 0 12px">Conecte a conta Google da empresa (a dona das planilhas e da pasta). Ela é usada só pelo sistema, para criar as pastas das demandas, guardar os arquivos e o comprovante do aceite, e preencher as planilhas.</p>
      <a class="btn btn-primary" href="/api/gsync/connect">${icon('link', 'sm')}Conectar conta Google da empresa</a>`;
  }
  const errs = s.errors || [];
  return `<div class="gs-acc"><span>Conectado como <b>${esc(s.email || 'conta Google')}</b>${s.connected_at ? ` <span class="caption muted">desde ${esc(timeAgo(s.connected_at))}</span>` : ''}</span>
      <button class="btn btn-text btn-sm" data-gs="disconnect">Desconectar</button></div>
    ${s.account_error ? `<p class="gs-warn">${esc(s.account_error)}</p>` : ''}
    <form data-gs-form class="gs-form">
      <div class="field"><label for="gs-root">Pasta raiz do Drive ${link(s.root_url, 'abrir')}</label><input class="input" id="gs-root" name="root" value="${esc(s.root_url || '')}" placeholder="Cole o link da pasta"></div>
      <div class="field"><label for="gs-ctl">Planilha CONTROLE 360° ${link(s.controle_url, 'abrir')}</label><input class="input" id="gs-ctl" name="controle" value="${esc(s.controle_url || '')}" placeholder="Cole o link da planilha"></div>
      <div class="field"><label for="gs-prd">Planilha PRODUÇÃO 360º ${link(s.producao_url, 'abrir')}</label><input class="input" id="gs-prd" name="producao" value="${esc(s.producao_url || '')}" placeholder="Cole o link da planilha"></div>
      <div class="field"><label for="gs-prg">Planilha PROGRAMAÇÃO EVENTOS ${link(s.programacao_url, 'abrir')}</label><input class="input" id="gs-prg" name="programacao" value="${esc(s.programacao_url || '')}" placeholder="Cole o link da planilha (convertida para Google Planilhas)"></div>
      <div class="field"><label for="gs-pag">Planilha de prioridade de pagamentos ${link(s.pagamentos_url, 'abrir')}</label><input class="input" id="gs-pag" name="pagamentos" value="${esc(s.pagamentos_url || '')}" placeholder="Cole o link da planilha (convertida para Google Planilhas)"></div>
      <div class="field"><label for="gs-log">Planilha LOGÍSTICA MK9 ${link(s.logistica_url, 'abrir')}</label><input class="input" id="gs-log" name="logistica" value="${esc(s.logistica_url || '')}" placeholder="Cole o link da planilha (convertida para Google Planilhas)"></div>
      <details class="gs-more"><summary>Abas e subpastas</summary>
        <div class="gs-grid">
          ${[['tab_cronograma', 'Aba do CONTROLE'], ['tab_andamento', 'Demandas em andamento ({ano} vira o ano do pedido)'], ['tab_orcamentos', 'Orçamentos'], ['tab_producao', 'Faturamento de Produção'], ['tab_acoes_ambev', 'Faturamento de Ações Ambev'], ['tab_acoes', 'Faturamento de outras Ações'], ['tab_solicitacoes', 'Solicitações de pagamento (PRODUÇÃO 360º)'], ['tab_logistica', 'Aba da Logística ({ano} vira o ano da entrega; se não existir, usa a última aba)']]
    .map(([k, l]) => `<div class="field"><label for="gs-${k}">${esc(l)}</label><input class="input input-sm" id="gs-${k}" name="${k}" value="${esc(s[k] || '')}"></div>`).join('')}
        </div>
        <div class="field"><label for="gs-subs">Subpastas de cada demanda (uma por linha)</label><textarea class="textarea" id="gs-subs" name="subfolders" rows="5">${esc((s.subfolders || []).join('\n'))}</textarea></div>
      </details>
      <label class="gs-on"><input type="checkbox" name="on" ${s.on ? 'checked' : ''}> Ligação ativa (envia para o Google automaticamente)</label>
      <div><button class="btn btn-ghost" type="submit">Salvar</button></div>
    </form>
    <div class="gs-status">
      <span><b>${s.synced.folders}</b> pastas · <b>${s.synced.files}</b> arquivos · <b>${s.synced.rows}</b> linhas de planilha</span>
      <span class="${s.pending ? 'gs-pend' : 'muted'}">${s.pending ? `${s.pending} envio(s) na fila` : 'Nada na fila'}</span>
      <span style="flex:1"></span>
      <button class="btn btn-ghost btn-sm" data-gs="all">Enviar demandas abertas</button>
      ${s.pending ? '<button class="btn btn-ghost btn-sm" data-gs="retry">Tentar de novo agora</button>' : ''}
    </div>
    ${errs.length ? `<div class="gs-errs"><b class="caption">Com erro (o sistema tenta de novo sozinho)</b>${errs.map((e) => `<div class="gs-err"><span><b>${esc(e.code)}</b> ${esc(KIND[e.kind] || e.kind)} · ${e.attempts} tentativa(s)</span><span class="caption muted">${esc(e.last_error || '')}</span></div>`).join('')}</div>` : ''}`;
}

export async function mountGsync(root) {
  const box = root.querySelector('[data-gs-panel]');
  if (!box) return;
  try { G = await api('GET', '/api/gsync'); } catch (e) { box.innerHTML = `<p class="muted">${esc(e.message)}</p>`; return; }
  const q = new URLSearchParams(location.hash.split('?')[1] || '').get('google');
  if (q) {
    const msg = { ok: 'Conta Google conectada', cancelado: 'Conexão cancelada', expirou: 'O pedido expirou. Tente de novo.', permissao: 'Faltou marcar as permissões do Drive e das Planilhas. Tente de novo e marque todas.', erro: 'O Google não concluiu a conexão. Tente de novo.' }[q];
    if (msg) toast(msg, { error: q !== 'ok' });
    history.replaceState(null, '', location.hash.replace(/\?google=\w+/, ''));
  }
  box.innerHTML = panelHtml(G);
}

async function act(fn, msg) {
  const box = document.querySelector('[data-gs-panel]');
  try { G = await fn(); if (msg) toast(msg); if (box) box.innerHTML = panelHtml(G); } catch (e) { fail(e); }
}

document.addEventListener('submit', (e) => {
  const f = e.target.closest?.('[data-gs-form]');
  if (!f) return;
  e.preventDefault();
  const v = Object.fromEntries(new FormData(f));
  const body = { root: v.root || '', controle: v.controle || '', producao: v.producao || '', programacao: v.programacao || '', pagamentos: v.pagamentos || '', logistica: v.logistica || '', on: !!v.on };
  for (const k of ['tab_cronograma', 'tab_andamento', 'tab_orcamentos', 'tab_producao', 'tab_acoes_ambev', 'tab_acoes', 'tab_solicitacoes', 'tab_logistica']) if (v[k] !== undefined) body[k] = v[k];
  if (v.subfolders !== undefined) body.subfolders = String(v.subfolders).split('\n').map((s) => s.trim()).filter(Boolean);
  act(() => api('PATCH', '/api/gsync', body), 'Ligação salva');
});
document.addEventListener('click', async (e) => {
  const b = e.target.closest?.('[data-gs]');
  if (!b) return;
  const a = b.dataset.gs;
  if (a === 'disconnect') {
    if (!(await confirmDialog('Desconectar a conta Google?', 'O sistema para de enviar pastas, arquivos e linhas para o Google. O que já foi enviado continua lá.', { ok: 'Desconectar', danger: true }))) return;
    act(() => api('DELETE', '/api/gsync'), 'Conta desconectada');
  } else if (a === 'all') act(() => api('POST', '/api/gsync/sync-all', {}), 'Demandas abertas na fila de envio');
  else if (a === 'retry') act(() => api('POST', '/api/gsync/retry', {}), 'Tentando de novo');
});

// Linha na ficha da demanda
export function driveLinkHtml(d) {
  const g = d.drive;
  if (!g || (!g.url && !g.on)) return '';
  return `<div class="gs-ficha">${g.url ? `<a class="btn btn-ghost btn-sm" href="${esc(g.url)}" target="_blank" rel="noopener">${icon('folder', 'sm')}Pasta no Drive</a>` : '<span class="caption muted">Pasta no Drive sendo criada…</span>'}
    ${g.pending ? `<span class="caption muted">${g.pending} envio(s) para o Google na fila</span>` : g.url ? '<span class="caption muted">Arquivos e planilhas em dia</span>' : ''}</div>`;
}
