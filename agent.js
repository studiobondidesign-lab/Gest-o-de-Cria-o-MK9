// API para agentes (Muse da Meta, ChatGPT, Claude etc.)
// - Cada pessoa gera um token pessoal em Meu perfil › Agentes. O agente age como essa pessoa.
// - REST simples em /api/v1 (descrita em /api/v1/openapi.json) e servidor MCP em /api/mcp, com as mesmas ferramentas.
// - Aceita nomes em vez de ids: lista "Projetos", status "em revisão", pessoa "Giovanna" ou e-mail, prioridade "alta".
// Tudo passa pelas rotas normais do app, então avisos, atividade e tempo real funcionam igual ao uso pelo navegador.
import crypto from 'node:crypto';

const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');
const flat = (v) => String(v ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const today = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10); // horário de Brasília
const addDays = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const PRIORITY_IN = { urgent: 'urgent', urgente: 'urgent', high: 'high', alta: 'high', normal: 'normal', media: 'normal', low: 'low', baixa: 'low', none: null, nenhuma: null, sem: null };
const PRIORITY_OUT = { urgent: 'urgente', high: 'alta', normal: 'normal', low: 'baixa' };

export function setupAgent({ db, route, invoke, now, HttpError, readJson, publicUrl, extraTools = [] }) {
  const bad = (m) => { throw new HttpError(400, m); };

  // ---------- tokens ----------
  function userFromToken(raw) {
    if (!raw || !raw.startsWith('mk9_')) return null;
    const row = db.prepare(`SELECT u.*, k.id token_id, k.name token_name FROM api_tokens k JOIN users u ON u.id = k.user_id
      WHERE k.token_hash = ? AND u.active = 1`).get(sha256(raw));
    if (!row) return null;
    const t = now();
    // grava o último uso no máximo uma vez por minuto
    db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at < ?)')
      .run(t, row.token_id, new Date(Date.now() - 60_000).toISOString());
    return row;
  }
  const tokenRow = (k) => ({ id: k.id, name: k.name, hint: k.hint, created_at: k.created_at, last_used_at: k.last_used_at });
  route('GET', '/api/me/tokens', ({ user }) => db.prepare('SELECT * FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC').all(user.id).map(tokenRow));
  route('POST', '/api/me/tokens', async ({ req, user }) => {
    if (user.token_id) throw new HttpError(403, 'Um agente não pode criar outro token');
    const b = await readJson(req);
    const name = (typeof b.name === 'string' && b.name.trim().slice(0, 60)) || 'Muse';
    if (db.prepare('SELECT COUNT(*) n FROM api_tokens WHERE user_id = ?').get(user.id).n >= 10) bad('Você já tem 10 tokens. Revogue um antes de criar outro.');
    const token = 'mk9_' + crypto.randomBytes(30).toString('base64url');
    const id = crypto.randomBytes(9).toString('base64url');
    db.prepare('INSERT INTO api_tokens (id, user_id, name, token_hash, hint, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, user.id, name, sha256(token), token.slice(0, 8) + '…' + token.slice(-4), now());
    return { ...tokenRow(db.prepare('SELECT * FROM api_tokens WHERE id = ?').get(id)), token };
  });
  route('DELETE', '/api/me/tokens/:id', ({ params, user }) => {
    if (user.token_id) throw new HttpError(403, 'Um agente não pode revogar tokens');
    db.prepare('DELETE FROM api_tokens WHERE id = ? AND user_id = ?').run(params.id, user.id);
    return { ok: true };
  });

  // ---------- leitura da estrutura ----------
  const users = () => db.prepare('SELECT id, name, email FROM users WHERE active = 1 ORDER BY name').all();
  const lists = () => db.prepare(`SELECT l.*, s.name space_name, f.name folder_name FROM lists l JOIN spaces s ON s.id = l.space_id
    LEFT JOIN folders f ON f.id = l.folder_id AND f.archived = 0
    WHERE l.archived = 0 AND s.archived = 0 ORDER BY s.position, l.position`).all().map((l) => ({ ...l, statuses: JSON.parse(l.statuses) }));
  const listLabel = (l) => `${l.space_name} › ${l.folder_name ? l.folder_name + ' › ' : ''}${l.name}`;

  function findList(ref) {
    const all = lists();
    const byId = all.find((l) => l.id === ref);
    if (byId) return byId;
    const q = flat(ref).replace(/\s*(›|>|\/)\s*/g, '›');
    const full = all.filter((l) => flat(listLabel(l)).replace(/\s*›\s*/g, '›') === q || flat(`${l.space_name}›${l.name}`) === q);
    if (full.length === 1) return full[0];
    let hit = all.filter((l) => flat(l.name) === q);
    if (!hit.length) hit = all.filter((l) => flat(l.space_name) === q && l.name === 'Geral');
    if (!hit.length) hit = all.filter((l) => flat(l.space_name) === q);
    if (!hit.length) hit = all.filter((l) => flat(listLabel(l)).includes(q));
    if (hit.length === 1) return hit[0];
    const options = (hit.length ? hit : all).map(listLabel).join('; ');
    bad(hit.length ? `Mais de uma lista combina com "${ref}": ${options}. Diga qual.` : `Lista "${ref}" não encontrada. Listas: ${options}`);
  }
  function findStatus(list, ref) {
    const q = flat(ref);
    const s = list.statuses.find((x) => x.id === ref || flat(x.name) === q)
      || list.statuses.find((x) => flat(x.name).startsWith(q) || flat(x.name).includes(q))
      || (['concluido', 'concluida', 'feito', 'feita', 'done', 'pronto', 'pronta'].includes(q) && list.statuses.find((x) => x.type === 'done'));
    return s || bad(`Status "${ref}" não existe na lista ${list.name}. Opções: ${list.statuses.map((x) => x.name).join(', ')}`);
  }
  function findPeople(refs, me) {
    if (refs === undefined || refs === null) return [];
    const arr = Array.isArray(refs) ? refs : String(refs).split(/[,;]| e /);
    const all = users();
    return [...new Set(arr.map((r) => String(r).trim()).filter(Boolean).map((r) => {
      const q = flat(r).replace(/^@/, '');
      if (['eu', 'me', 'mim', 'myself'].includes(q)) return me.id;
      const exact = all.find((u) => u.id === r || flat(u.email) === q || flat(u.name) === q);
      if (exact) return exact.id;
      const hit = all.filter((u) => flat(u.name).split(/\s+/)[0] === q || flat(u.name).startsWith(q) || flat(u.email).split('@')[0] === q);
      if (hit.length === 1) return hit[0].id;
      bad(hit.length ? `Mais de uma pessoa combina com "${r}": ${hit.map((u) => u.name).join(', ')}` : `Pessoa "${r}" não encontrada. Equipe: ${all.map((u) => u.name).join(', ')}`);
    }))];
  }
  function parseDate(v) {
    if (v === undefined) return undefined;
    if (v === null || v === '') return null;
    const s = flat(v);
    if (s === 'hoje' || s === 'today') return today();
    if (s === 'amanha' || s === 'tomorrow') return addDays(today(), 1);
    if (s === 'ontem' || s === 'yesterday') return addDays(today(), -1);
    let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    m = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/.exec(s);
    if (m) {
      const t = today();
      let y = m[3] ? (m[3].length === 2 ? '20' + m[3] : m[3]) : t.slice(0, 4);
      let d = `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
      if (!m[3] && d < addDays(t, -60)) d = `${Number(y) + 1}${d.slice(4)}`;
      return d;
    }
    bad(`Data "${v}" inválida. Use AAAA-MM-DD (ex.: 2026-12-16)`);
  }
  function parsePriority(v) {
    if (v === undefined) return undefined;
    if (v === null || v === '') return null;
    const p = PRIORITY_IN[flat(v)];
    return p !== undefined ? p : bad('Prioridade inválida. Use urgente, alta, normal ou baixa');
  }

  // ---------- formato das respostas ----------
  function shape(req, t, extra = {}) {
    const list = lists().find((l) => l.id === t.list_id);
    const st = list?.statuses.find((s) => s.id === t.status);
    const names = Object.fromEntries(users().map((u) => [u.id, u.name]));
    const done = !!t.completed_at;
    return {
      id: t.id, title: t.title, status: st?.name || t.status, done,
      list: list?.name, space: list?.space_name, list_id: t.list_id,
      priority: t.priority ? PRIORITY_OUT[t.priority] : null,
      start_date: t.start_date || null, due_date: t.due_date || null,
      overdue: !done && !!t.due_date && t.due_date < today(),
      assignees: (t.assignees || []).map((id) => names[id] || id),
      parent_id: t.parent_id || null,
      comments: t.comment_count, subtasks: t.subtasks?.total ? `${t.subtasks.done}/${t.subtasks.total}` : undefined,
      url: `${publicUrl(req)}/#/lista/${t.list_id}/lista?tarefa=${t.id}`,
      ...extra,
    };
  }

  // ---------- ferramentas (as mesmas no REST e no MCP) ----------
  async function listTasks(ctx, a = {}) {
    const p = new URLSearchParams({ top: a.include_subtasks ? '0' : '1' });
    if (a.list) p.set('list_id', findList(a.list).id);
    if (a.q) p.set('q', String(a.q).slice(0, 100));
    if (!a.include_done) p.set('open', '1');
    let rows = await invoke('GET', '/api/tasks?' + p, ctx.user);
    if (a.mine === true || a.mine === 'true' || a.mine === '1') rows = rows.filter((t) => t.assignees.includes(ctx.user.id));
    if (a.assignee) { const ids = findPeople(a.assignee, ctx.user); rows = rows.filter((t) => ids.some((i) => t.assignees.includes(i))); }
    if (a.status) {
      const q = flat(a.status);
      const ls = Object.fromEntries(lists().map((l) => [l.id, l]));
      rows = rows.filter((t) => { const s = ls[t.list_id]?.statuses.find((x) => x.id === t.status); return s && (s.id === a.status || flat(s.name).includes(q)); });
    }
    if (a.overdue === true || a.overdue === 'true' || a.overdue === '1') rows = rows.filter((t) => !t.completed_at && t.due_date && t.due_date < today());
    const before = parseDate(a.due_before), after = parseDate(a.due_after);
    if (before) rows = rows.filter((t) => t.due_date && t.due_date <= before);
    if (after) rows = rows.filter((t) => t.due_date && t.due_date >= after);
    rows.sort((x, y) => (x.due_date || '9999').localeCompare(y.due_date || '9999'));
    const limit = Math.min(Math.max(Number(a.limit) || 50, 1), 200);
    return { total: rows.length, tasks: rows.slice(0, limit).map((t) => shape(ctx.req, t)) };
  }

  async function getTask(ctx, a) {
    if (!a?.id) bad('Informe o id da tarefa');
    const d = await invoke('GET', `/api/tasks/${encodeURIComponent(a.id)}`, ctx.user);
    const names = Object.fromEntries(users().map((u) => [u.id, u.name]));
    return shape(ctx.req, d.task, {
      description: d.task.description || '',
      comment_list: d.comments.slice(-30).map((c) => ({ id: c.id, author: names[c.user_id] || '?', text: c.body, at: c.created_at })),
      subtask_list: d.subtasks.map((s) => ({ id: s.id, title: s.title, done: !!s.completed_at })),
      checklist: d.checklist.map((c) => ({ text: c.text, done: !!c.done })),
      attachments: d.attachments.map((f) => f.filename),
      watchers: d.watchers.map((id) => names[id] || id),
      statuses_available: d.list?.statuses.map((s) => s.name),
    });
  }

  async function createTask(ctx, a = {}) {
    if (!a.title) bad('Informe o título da tarefa');
    let list = null;
    if (!a.parent_id) list = a.list ? findList(a.list) : bad(`Informe a lista. Listas: ${lists().map(listLabel).join('; ')}`);
    const body = { title: String(a.title), description: a.description ? String(a.description) : '', list_id: list?.id, parent_id: a.parent_id || undefined };
    if (a.status && list) body.status = findStatus(list, a.status).id;
    if (a.priority !== undefined) body.priority = parsePriority(a.priority);
    if (a.due_date !== undefined) body.due_date = parseDate(a.due_date);
    if (a.start_date !== undefined) body.start_date = parseDate(a.start_date);
    body.assignees = findPeople(a.assignees, ctx.user);
    const t = await invoke('POST', '/api/tasks', ctx.user, body);
    return shape(ctx.req, t, { created: true });
  }

  async function updateTask(ctx, a = {}) {
    if (!a.id) bad('Informe o id da tarefa');
    const cur = (await invoke('GET', `/api/tasks/${encodeURIComponent(a.id)}`, ctx.user)).task;
    const body = {};
    let list = lists().find((l) => l.id === cur.list_id);
    if (a.list !== undefined) { list = findList(a.list); body.list_id = list.id; }
    if (a.title !== undefined) body.title = String(a.title);
    if (a.description !== undefined) body.description = String(a.description ?? '');
    if (a.append_description) body.description = (cur.description ? cur.description + '\n\n' : '') + String(a.append_description);
    if (a.status !== undefined) body.status = findStatus(list, a.status).id;
    if (a.priority !== undefined) body.priority = parsePriority(a.priority);
    if (a.due_date !== undefined) body.due_date = parseDate(a.due_date);
    if (a.start_date !== undefined) body.start_date = parseDate(a.start_date);
    if (a.assignees !== undefined || a.add_assignees !== undefined || a.remove_assignees !== undefined) {
      let set = a.assignees !== undefined ? findPeople(a.assignees, ctx.user) : [...cur.assignees];
      for (const id of findPeople(a.add_assignees, ctx.user)) if (!set.includes(id)) set.push(id);
      const rm = findPeople(a.remove_assignees, ctx.user);
      body.assignees = set.filter((id) => !rm.includes(id));
    }
    if (a.force) body.force = true;
    if (!Object.keys(body).length) bad('Nada para alterar');
    const t = await invoke('PATCH', `/api/tasks/${encodeURIComponent(a.id)}`, ctx.user, body);
    return shape(ctx.req, t, { updated: true });
  }

  async function addComment(ctx, a = {}) {
    if (!a.id) bad('Informe o id da tarefa');
    const text = String(a.text || '').trim() || bad('Comentário vazio');
    const c = await invoke('POST', `/api/tasks/${encodeURIComponent(a.id)}/comments`, ctx.user, { body: text });
    return { ok: true, comment_id: c.id, task_id: c.task_id, text: c.body };
  }

  function people() { return users().map((u) => ({ id: u.id, name: u.name, email: u.email })); }
  function listLists() {
    return lists().map((l) => ({ id: l.id, name: l.name, space: l.space_name, folder: l.folder_name || undefined, path: listLabel(l), statuses: l.statuses.map((s) => s.name) }));
  }
  async function notifications(ctx, a = {}) {
    let rows = await invoke('GET', '/api/notifications', ctx.user);
    const names = Object.fromEntries(users().map((u) => [u.id, u.name]));
    if (a.unread_only !== false && a.unread_only !== 'false') rows = rows.filter((n) => !n.read);
    return rows.slice(0, Math.min(Number(a.limit) || 30, 100)).map((n) => ({
      id: n.id, text: `${names[n.actor_id] || 'Alguém'} ${n.text}`, task_id: n.task_id, task: n.task_title, read: !!n.read, at: n.created_at,
    }));
  }
  async function markRead(ctx, a = {}) {
    await invoke('POST', '/api/notifications/read', ctx.user, a.id ? { id: a.id } : {});
    return { ok: true };
  }
  async function summary(ctx) {
    const { tasks } = await listTasks(ctx, { mine: true, limit: 200 });
    const t0 = today(), week = addDays(t0, 7);
    const unread = await notifications(ctx, { unread_only: true, limit: 20 });
    return {
      person: ctx.user.name, today: t0,
      overdue: tasks.filter((t) => t.overdue),
      due_today: tasks.filter((t) => t.due_date === t0),
      next_7_days: tasks.filter((t) => t.due_date > t0 && t.due_date <= week),
      no_due_date: tasks.filter((t) => !t.due_date).length,
      open_total: tasks.length,
      unread_notifications: unread,
    };
  }
  const whoami = (ctx) => ({ id: ctx.user.id, name: ctx.user.name, email: ctx.user.email, via: ctx.user.token_name || 'sessão' });

  const S = (props, required = []) => ({ type: 'object', properties: props, required, additionalProperties: false });
  const people_ = { description: 'Nomes, primeiros nomes, e-mails ou ids. "eu" = a pessoa dona do token.', anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'string' }] };
  const date_ = (d) => ({ type: ['string', 'null'], description: d + ' AAAA-MM-DD (aceita também DD/MM, "hoje", "amanhã"). null apaga.' });
  const TOOLS = [
    { name: 'resumo_do_dia', title: 'Resumo do dia', run: summary, readOnly: true,
      description: 'Resumo das tarefas da pessoa: atrasadas, que vencem hoje, dos próximos 7 dias e avisos não lidos. Use para avisar a pessoa do que precisa de atenção.',
      inputSchema: S({}) },
    { name: 'listar_tarefas', title: 'Listar tarefas', run: listTasks, readOnly: true,
      description: 'Busca tarefas abertas (ordenadas por prazo). Filtre por lista, responsável, status, atraso, prazo ou texto.',
      inputSchema: S({
        mine: { type: 'boolean', description: 'Só tarefas da pessoa dona do token' },
        assignee: { type: 'string', description: 'Só tarefas desta pessoa (nome ou e-mail)' },
        list: { type: 'string', description: 'Nome ou id da lista (ou "Espaço › Lista")' },
        status: { type: 'string', description: 'Nome do status, ex.: "Em revisão"' },
        q: { type: 'string', description: 'Texto no título ou na descrição' },
        overdue: { type: 'boolean', description: 'Só atrasadas' },
        due_before: date_('Prazo até'), due_after: date_('Prazo a partir de'),
        include_done: { type: 'boolean', description: 'Incluir concluídas' },
        include_subtasks: { type: 'boolean', description: 'Incluir subtarefas' },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      }) },
    { name: 'ver_tarefa', title: 'Ver tarefa', run: getTask, readOnly: true,
      description: 'Detalhes de uma tarefa: descrição, comentários, subtarefas, checklist, anexos, quem acompanha e status disponíveis.',
      inputSchema: S({ id: { type: 'string', description: 'id da tarefa' } }, ['id']) },
    { name: 'criar_tarefa', title: 'Criar tarefa', run: createTask,
      description: 'Cria uma tarefa (pedido) numa lista. Os responsáveis recebem aviso no app.',
      inputSchema: S({
        title: { type: 'string' }, list: { type: 'string', description: 'Nome ou id da lista. Veja listar_listas.' },
        description: { type: 'string' }, status: { type: 'string', description: 'Padrão: o primeiro status da lista' },
        priority: { type: ['string', 'null'], enum: ['urgente', 'alta', 'normal', 'baixa', null] },
        due_date: date_('Prazo.'), start_date: date_('Início.'), assignees: people_,
        parent_id: { type: 'string', description: 'Para criar como subtarefa de outra tarefa' },
      }, ['title']) },
    { name: 'alterar_tarefa', title: 'Alterar tarefa', run: updateTask,
      description: 'Altera uma tarefa: título, descrição, status, prioridade, datas, lista e responsáveis. Envie só o que muda.',
      inputSchema: S({
        id: { type: 'string' }, title: { type: 'string' }, description: { type: 'string', description: 'Substitui a descrição inteira' },
        append_description: { type: 'string', description: 'Acrescenta ao fim da descrição' },
        status: { type: 'string' }, priority: { type: ['string', 'null'], enum: ['urgente', 'alta', 'normal', 'baixa', null] },
        due_date: date_('Prazo.'), start_date: date_('Início.'), list: { type: 'string', description: 'Move para outra lista' },
        assignees: { ...people_, description: 'Substitui todos os responsáveis' },
        add_assignees: { ...people_, description: 'Acrescenta responsáveis' }, remove_assignees: { ...people_, description: 'Tira responsáveis' },
        force: { type: 'boolean', description: 'Concluir mesmo com subtarefas abertas ou dependências pendentes' },
      }, ['id']) },
    { name: 'comentar', title: 'Comentar', run: addComment,
      description: 'Escreve um comentário na tarefa, em nome da pessoa. Use @Nome para mencionar alguém (a pessoa é avisada).',
      inputSchema: S({ id: { type: 'string', description: 'id da tarefa' }, text: { type: 'string' } }, ['id', 'text']) },
    { name: 'listar_pessoas', title: 'Listar pessoas', run: people, readOnly: true,
      description: 'Pessoas da equipe que podem ser responsáveis ou mencionadas.', inputSchema: S({}) },
    { name: 'listar_listas', title: 'Listar listas', run: listLists, readOnly: true,
      description: 'Espaços, pastas e listas, com os status de cada lista.', inputSchema: S({}) },
    { name: 'ver_avisos', title: 'Ver avisos', run: notifications, readOnly: true,
      description: 'Avisos da caixa de entrada: atribuições, menções, comentários e mudanças de status.',
      inputSchema: S({ unread_only: { type: 'boolean', description: 'Padrão true' }, limit: { type: 'integer', minimum: 1, maximum: 100 } }) },
    { name: 'marcar_avisos_lidos', title: 'Marcar avisos como lidos', run: markRead,
      description: 'Marca um aviso (id) ou todos como lidos.', inputSchema: S({ id: { type: 'string' } }) },
    ...extraTools,
  ];
  const tool = Object.fromEntries(TOOLS.map((t) => [t.name, t]));

  // ---------- REST /api/v1 ----------
  const q = (url) => Object.fromEntries(url.searchParams);
  const run = (name, pick) => async ({ req, url, params, user }) => tool[name].run({ req, user }, await pick({ req, url, params }));
  const json = async ({ req }) => readJson(req);
  route('GET', '/api/v1/me', ({ req, user }) => whoami({ req, user }));
  route('GET', '/api/v1/summary', run('resumo_do_dia', () => ({})));
  route('GET', '/api/v1/people', run('listar_pessoas', () => ({})));
  route('GET', '/api/v1/lists', run('listar_listas', () => ({})));
  route('GET', '/api/v1/tasks', run('listar_tarefas', ({ url }) => q(url)));
  route('POST', '/api/v1/tasks', run('criar_tarefa', json));
  route('GET', '/api/v1/tasks/:id', run('ver_tarefa', ({ params }) => ({ id: params.id })));
  route('PATCH', '/api/v1/tasks/:id', run('alterar_tarefa', async (c) => ({ ...(await json(c)), id: c.params.id })));
  route('POST', '/api/v1/tasks/:id/comments', run('comentar', async (c) => ({ ...(await json(c)), id: c.params.id })));
  route('GET', '/api/v1/notifications', run('ver_avisos', ({ url }) => q(url)));
  route('POST', '/api/v1/notifications/read', run('marcar_avisos_lidos', json));
  // Ferramentas de outros módulos (esteira): GET lê a query, os demais leem o corpo; ":id" do endereço vira o campo id
  for (const t of extraTools) {
    if (!t.rest) continue;
    const [method, path] = t.rest;
    route(method, path, run(t.name, async (c) => ({ ...(method === 'GET' ? q(c.url) : await json(c)), ...(c.params.id ? { id: c.params.id } : {}) })));
  }
  route('GET', '/api/v1/openapi.json', ({ req }) => openapi(publicUrl(req)), { auth: false });

  // ---------- MCP (Streamable HTTP, sem estado, respostas em JSON) ----------
  async function rpc(msg, ctx) {
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return { jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32600, message: 'Invalid Request' } };
    const isNote = msg.id === undefined || msg.id === null;
    const ok = (result) => (isNote ? null : { jsonrpc: '2.0', id: msg.id, result });
    const err = (code, message) => (isNote ? null : { jsonrpc: '2.0', id: msg.id, error: { code, message } });
    switch (msg.method) {
      case 'initialize': {
        const v = msg.params?.protocolVersion;
        return ok({
          protocolVersion: PROTOCOLS.includes(v) ? v : PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'mk9-tarefas', title: 'MK9 Tarefas', version: '1.0.0' },
          instructions: `Gestão de tarefas da Criação MK9. Você age como ${ctx.user.name}. Use listar_listas e listar_pessoas para descobrir nomes; ` +
            'as ferramentas aceitam nomes em vez de ids. Datas em AAAA-MM-DD, fuso de Brasília. Sempre mande o link (url) da tarefa ao responder. ' +
            'Pedidos de clientes de Produção, Ações ou Manutenção (material, adesivagem, instalação, uniforme, brinde, ação promocional) são DEMANDAS da esteira MK9 360: use criar_demanda, ' +
            'que exige cliente, UF, prazo do cliente e descrição. Se faltar algo, pergunte à pessoa antes de criar. Para a pauta, use pauta_do_dia.',
        });
      }
      case 'ping': return ok({});
      case 'tools/list':
        return ok({ tools: TOOLS.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema,
          annotations: { readOnlyHint: !!t.readOnly, destructiveHint: false, openWorldHint: false } })) });
      case 'tools/call': {
        const t = tool[msg.params?.name];
        if (!t) return err(-32602, `Ferramenta desconhecida: ${msg.params?.name}`);
        try {
          const out = await t.run(ctx, msg.params.arguments || {});
          const data = Array.isArray(out) ? { items: out } : out;
          return ok({ content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data });
        } catch (e) {
          if (!(e instanceof HttpError)) console.error(e);
          return ok({ content: [{ type: 'text', text: e instanceof HttpError ? e.message : 'Erro interno' }], isError: true });
        }
      }
      case 'resources/list': return ok({ resources: [] });
      case 'prompts/list': return ok({ prompts: [] });
      default:
        if (msg.method.startsWith('notifications/')) return null;
        return err(-32601, `Método não suportado: ${msg.method}`);
    }
  }
  route('POST', '/api/mcp', async ({ req, res, user }) => {
    let body;
    try { body = JSON.parse((await readRaw(req)) || 'null'); } catch { body = undefined; }
    if (body === undefined) { reply(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); return undefined; }
    const ctx = { req, user };
    const out = Array.isArray(body) ? (await Promise.all(body.map((m) => rpc(m, ctx)))).filter(Boolean) : await rpc(body, ctx);
    if (!out || (Array.isArray(out) && !out.length)) { res.writeHead(202); res.end(); return undefined; }
    reply(res, 200, out);
    return undefined;
  });
  route('GET', '/api/mcp', ({ res }) => { res.writeHead(405, { Allow: 'POST' }); res.end(); return undefined; }, { auth: false });
  route('DELETE', '/api/mcp', ({ res }) => { res.writeHead(405, { Allow: 'POST' }); res.end(); return undefined; }, { auth: false });

  async function readRaw(req) {
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > 1024 * 1024) throw new HttpError(413, 'Muito grande'); chunks.push(c); }
    return Buffer.concat(chunks).toString('utf8');
  }
  function reply(res, status, data) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  }

  // ---------- OpenAPI ----------
  function openapi(base) {
    const op = (name, extra = {}) => ({ operationId: name, summary: tool[name].title, description: tool[name].description,
      responses: { 200: { description: 'OK' }, 400: { description: 'Dado inválido (a mensagem diz o que corrigir)' }, 401: { description: 'Token ausente ou inválido' } }, ...extra });
    const body = (name, omit = []) => {
      const s = structuredClone(tool[name].inputSchema);
      for (const k of omit) { delete s.properties[k]; s.required = (s.required || []).filter((x) => x !== k); }
      return { requestBody: { required: true, content: { 'application/json': { schema: s } } } };
    };
    const idParam = { name: 'id', in: 'path', required: true, schema: { type: 'string' } };
    const extraPaths = () => {
      const paths = {};
      for (const t of extraTools) {
        if (!t.rest) continue;
        const [method, path] = t.rest;
        const hasId = path.includes(':id');
        const params = hasId ? [idParam] : [];
        const extra = method === 'GET'
          ? { parameters: [...params, ...Object.entries(t.inputSchema.properties || {}).filter(([k]) => k !== 'id')
            .map(([name, s]) => ({ name, in: 'query', required: false, schema: { type: Array.isArray(s.type) ? 'string' : s.type }, description: s.description }))] }
          : { parameters: params, ...body(t.name, hasId ? ['id'] : []) };
        (paths[path.replace(':id', '{id}')] ||= {})[method.toLowerCase()] = op(t.name, extra);
      }
      return paths;
    };
    const listParams = Object.entries(tool.listar_tarefas.inputSchema.properties)
      .map(([name, s]) => ({ name, in: 'query', required: false, schema: { type: Array.isArray(s.type) ? 'string' : s.type }, description: s.description }));
    return {
      openapi: '3.1.0',
      info: { title: 'MK9 Tarefas', version: '1.0.0',
        description: 'API da gestão de tarefas da Criação MK9. Autentique com o token pessoal gerado em Meu perfil › Agentes: ' +
          'cabeçalho "Authorization: Bearer mk9_…". O agente age como a pessoa dona do token. Campos aceitam nomes (lista, status, pessoas, prioridade) em vez de ids. ' +
          `Também há um servidor MCP com as mesmas ferramentas em ${base}/api/mcp.` },
      servers: [{ url: base }],
      security: [{ bearer: [] }],
      components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } },
      paths: {
        '/api/v1/me': { get: { operationId: 'quem_sou_eu', summary: 'Pessoa dona do token', responses: { 200: { description: 'OK' } } } },
        '/api/v1/summary': { get: op('resumo_do_dia') },
        '/api/v1/tasks': { get: op('listar_tarefas', { parameters: listParams }), post: op('criar_tarefa', body('criar_tarefa')) },
        '/api/v1/tasks/{id}': { get: op('ver_tarefa', { parameters: [idParam] }), patch: op('alterar_tarefa', { parameters: [idParam], ...body('alterar_tarefa', ['id']) }) },
        '/api/v1/tasks/{id}/comments': { post: op('comentar', { parameters: [idParam], ...body('comentar', ['id']) }) },
        '/api/v1/people': { get: op('listar_pessoas') },
        '/api/v1/lists': { get: op('listar_listas') },
        '/api/v1/notifications': { get: op('ver_avisos', { parameters: [{ name: 'unread_only', in: 'query', schema: { type: 'boolean' } }, { name: 'limit', in: 'query', schema: { type: 'integer' } }] }) },
        '/api/v1/notifications/read': { post: op('marcar_avisos_lidos', body('marcar_avisos_lidos')) },
        ...extraPaths(),
      },
    };
  }

  return { userFromToken };
}
