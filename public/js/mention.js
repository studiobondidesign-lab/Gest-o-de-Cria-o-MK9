// Sugestão de pessoas ao digitar @ num comentário.
// bindMentions(root, getGroups): escuta todos os <textarea> dentro de root.
// getGroups() devolve [{ label, people: [{ user, hint }] }], já na ordem em que devem aparecer.
import { esc } from './ui.js';
import { avatar } from './app.js';

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const firstName = (u) => u.name.trim().split(/\s+/)[0];

let open = null; // { ta, pop, start, items, active }

export function closeMentions() {
  if (!open) return;
  open.ta.removeAttribute('aria-activedescendant');
  open.ta.setAttribute('aria-expanded', 'false');
  open.pop.remove();
  open = null;
}

// O trecho "@nom" que termina no cursor, se houver
function tokenAt(ta) {
  if (ta.selectionStart !== ta.selectionEnd) return null;
  const before = ta.value.slice(0, ta.selectionStart);
  const m = before.match(/(^|[\s(])@([\p{L}\p{N}._-]{0,30})$/u);
  return m ? { start: before.length - m[2].length - 1, query: m[2] } : null;
}

function place(pop, ta) {
  const r = ta.getBoundingClientRect();
  const vh = window.innerHeight;
  const above = r.top - 8, below = vh - r.bottom - 8;
  const width = Math.min(Math.max(r.width, 240), 320, window.innerWidth - 16);
  pop.style.width = width + 'px';
  pop.style.left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8)) + 'px';
  // Abre para o lado com mais espaço; o campo de comentário fica embaixo, então quase sempre para cima
  if (above >= 180 || above >= below) { pop.style.bottom = (vh - r.top + 6) + 'px'; pop.style.top = 'auto'; pop.style.maxHeight = Math.min(300, above) + 'px'; pop.dataset.side = 'top'; }
  else { pop.style.top = (r.bottom + 6) + 'px'; pop.style.bottom = 'auto'; pop.style.maxHeight = Math.min(300, below) + 'px'; pop.dataset.side = 'bottom'; }
}

function setActive(i) {
  if (!open) return;
  open.active = (i + open.items.length) % open.items.length;
  open.pop.querySelectorAll('[role=option]').forEach((el, n) => {
    const on = n === open.active;
    el.classList.toggle('active', on);
    el.setAttribute('aria-selected', on);
    if (on) { el.scrollIntoView({ block: 'nearest' }); open.ta.setAttribute('aria-activedescendant', el.id); }
  });
}

function pick(i) {
  if (!open) return;
  const { ta, start } = open;
  const u = open.items[i];
  if (!u) return;
  const end = ta.selectionStart;
  const text = '@' + firstName(u) + ' ';
  const after = ta.value.slice(end).replace(/^ /, '');
  ta.value = ta.value.slice(0, start) + text + after;
  const pos = start + text.length;
  ta.setSelectionRange(pos, pos);
  closeMentions();
  ta.dispatchEvent(new Event('input', { bubbles: true }));
}

function update(ta, getGroups) {
  const tok = tokenAt(ta);
  if (!tok) return closeMentions();
  const q = norm(tok.query);
  const seen = new Set();
  const groups = getGroups().map((g) => ({
    label: g.label,
    people: g.people.filter(({ user }) => {
      if (!user || seen.has(user.id)) return false;
      const parts = norm(user.name).split(/\s+/);
      if (q && !parts.some((p) => p.startsWith(q)) && !norm(user.name).startsWith(q)) return false;
      seen.add(user.id);
      return true;
    }),
  })).filter((g) => g.people.length);
  if (!groups.length) return closeMentions();

  if (!open || open.ta !== ta) {
    closeMentions();
    const pop = document.createElement('div');
    pop.className = 'popover mention-pop';
    pop.id = 'mention-pop';
    pop.setAttribute('role', 'listbox');
    pop.setAttribute('aria-label', 'Pessoas para mencionar');
    // mousedown/touch não podem tirar o foco do campo
    pop.addEventListener('pointerdown', (e) => e.preventDefault());
    pop.addEventListener('click', (e) => { const el = e.target.closest('[data-i]'); if (el) pick(+el.dataset.i); });
    document.body.append(pop);
    ta.setAttribute('aria-controls', 'mention-pop');
    ta.setAttribute('aria-autocomplete', 'list');
    open = { ta, pop, start: tok.start, items: [], active: 0 };
  }
  open.start = tok.start;
  open.items = groups.flatMap((g) => g.people.map((p) => p.user));
  let i = 0;
  open.pop.innerHTML = groups.map((g) => `<div class="menu-label">${esc(g.label)}</div>${g.people.map(({ user, hint }) => {
    const n = i++;
    return `<div class="menu-item" role="option" id="mention-opt-${n}" data-i="${n}" aria-selected="false">${avatar(user)}<span class="ellipsis">${esc(user.name)}</span>${hint ? `<span class="hint">${esc(hint)}</span>` : ''}</div>`;
  }).join('')}`).join('');
  ta.setAttribute('aria-expanded', 'true');
  place(open.pop, ta);
  setActive(0);
}

export function bindMentions(root, getGroups) {
  const isField = (el) => el instanceof HTMLTextAreaElement && !el.matches('.desc, .task-title');
  root.addEventListener('input', (e) => { if (isField(e.target)) update(e.target, getGroups); });
  root.addEventListener('click', (e) => { if (isField(e.target)) update(e.target, getGroups); });
  root.addEventListener('focusout', (e) => { if (open && e.target === open.ta) closeMentions(); });
  root.addEventListener('scroll', () => { if (open) place(open.pop, open.ta); }, true);
  // Na captura: as teclas da lista vêm antes do "Enter para enviar" e do "Esc para fechar a tarefa"
  root.addEventListener('keydown', (e) => {
    if (!open || e.target !== open.ta || e.isComposing) return;
    const k = e.key;
    if (k === 'ArrowDown' || k === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); setActive(open.active + (k === 'ArrowDown' ? 1 : -1)); }
    else if ((k === 'Enter' && !e.ctrlKey && !e.metaKey) || k === 'Tab') { e.preventDefault(); e.stopPropagation(); pick(open.active); }
    else if (k === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMentions(); }
  }, true);
  root.addEventListener('keyup', (e) => {
    if (isField(e.target) && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) update(e.target, getGroups);
  });
}
