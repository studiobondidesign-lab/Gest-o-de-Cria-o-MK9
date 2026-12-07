// Peça "Novo colaborador": story 9:16 (1080×1920) desenhado em canvas, pronto para baixar ou compartilhar.
// Tudo acontece no navegador: a foto não sai do aparelho.
import { esc, icon, toast } from './ui.js';

const W = 1080, H = 1920;
const FONT = "'Inter', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";

// Paletas a partir do design system (tokens.css). O cobalto é o único destaque.
const THEMES = {
  onyx: {
    label: 'Ônix', bg: '#171721', glow: 'rgba(82, 102, 235, 0.34)', glow2: 'rgba(82, 102, 235, 0.10)',
    text: '#ededf3', muted: '#c3c3cc', faint: '#8f8f9c', strap: '#5266eb', strapInk: 'rgba(255,255,255,0.55)', hairline: 'rgba(226,227,237,0.14)', dot: '#5266eb',
  },
  cobalt: {
    label: 'Cobalto', bg: '#3f52d6', bg2: '#5266eb', glow: 'rgba(255, 255, 255, 0.16)', glow2: 'rgba(23, 23, 33, 0.28)',
    text: '#ffffff', muted: 'rgba(255,255,255,0.82)', faint: 'rgba(255,255,255,0.64)', strap: '#171721', strapInk: 'rgba(237,237,243,0.5)', hairline: 'rgba(255,255,255,0.22)', dot: '#ffffff',
  },
};
const CARD = { fill: '#1e1e2a', edge: 'rgba(226,227,237,0.12)', text: '#ededf3', muted: '#c3c3cc', faint: '#8f8f9c', well: '#272735', accent: '#5266eb' };

const GREET = { a: 'Seja muito bem-vinda', o: 'Seja muito bem-vindo', e: 'Boas-vindas' };
const MONTHS = ['jan.', 'fev.', 'mar.', 'abr.', 'maio', 'jun.', 'jul.', 'ago.', 'set.', 'out.', 'nov.', 'dez.'];

const st = {
  name: '', role: '', unit: '', gender: 'a', theme: 'onyx',
  since: (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; })(),
  img: null, zoom: 1, px: 0.5, py: 0.38, fromUser: null,
};

export function welcomeView(users) {
  const people = users.filter((u) => u.active);
  return `<div class="page-narrow welcome">
    <header class="welcome-head">
      <div class="eyebrow">Peças</div>
      <h1 class="h-display">Novo colaborador</h1>
      <p class="muted">Story de boas-vindas no tamanho do Instagram (1080 × 1920). Preencha, ajuste a foto e baixe.</p>
    </header>
    <div class="welcome-grid">
      <form class="panel welcome-form" data-welcome-form autocomplete="off">
        <div class="field">
          <span class="label">Foto</span>
          <label class="welcome-drop" data-drop>
            <span class="welcome-drop-thumb" data-thumb>${icon('user')}</span>
            <span class="welcome-drop-text"><b data-drop-title>Escolher foto</b><span class="caption faint">JPG, PNG ou WebP. Fundo liso fica melhor.</span></span>
            <input type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/*" class="sr-only" data-photo aria-label="Escolher foto">
          </label>
          <div class="welcome-zoom" data-zoom-row hidden>
            <span class="caption faint">Zoom</span>
            <input type="range" min="1" max="3" step="0.01" value="1" data-zoom aria-label="Zoom da foto">
          </div>
          <p class="caption faint" data-drag-hint hidden>Arraste a foto na prévia para enquadrar o rosto.</p>
        </div>
        ${people.length ? `<div class="field"><label for="w-user">Preencher com alguém da equipe</label>
          <select class="input select" id="w-user" data-user><option value="">Ninguém</option>${people.map((u) => `<option value="${esc(u.id)}">${esc(u.name)}</option>`).join('')}</select></div>` : ''}
        <div class="field"><label for="w-name">Nome no crachá</label><input class="input" id="w-name" data-k="name" maxlength="40" placeholder="Deisiane" value="${esc(st.name)}"></div>
        <div class="field"><label for="w-role">Cargo</label><input class="input" id="w-role" data-k="role" maxlength="60" placeholder="Auxiliar administrativa" value="${esc(st.role)}"></div>
        <div class="field"><label for="w-unit">Unidade</label><input class="input" id="w-unit" data-k="unit" maxlength="40" placeholder="Goiânia" value="${esc(st.unit)}"></div>
        <div class="welcome-row">
          <div class="field"><label for="w-since">No time desde</label><input class="input" type="month" id="w-since" data-k="since" value="${esc(st.since)}"></div>
        </div>
        <div class="field"><span class="label">Chamada</span>
          <div class="theme-pick" role="group" aria-label="Chamada">
            ${[['a', 'Bem-vinda'], ['o', 'Bem-vindo'], ['e', 'Boas-vindas']].map(([v, l]) => `<button type="button" data-gender="${v}" aria-pressed="${st.gender === v}">${l}</button>`).join('')}
          </div></div>
        <div class="field"><span class="label">Fundo</span>
          <div class="theme-pick" role="group" aria-label="Fundo">
            ${Object.entries(THEMES).map(([v, t]) => `<button type="button" data-bg="${v}" aria-pressed="${st.theme === v}"><span class="welcome-sw" style="background:${t.bg2 || t.bg}"></span>${t.label}</button>`).join('')}
          </div></div>
      </form>
      <div class="welcome-stage">
        <div class="welcome-frame"><canvas width="${W}" height="${H}" data-canvas role="img" aria-label="Prévia da peça de boas-vindas"></canvas></div>
        <div class="welcome-actions">
          <button class="btn btn-primary" type="button" data-download>${icon('download', 'sm')}Baixar PNG</button>
          <button class="btn btn-ghost" type="button" data-share hidden>${icon('share', 'sm')}Compartilhar</button>
        </div>
      </div>
    </div>
  </div>`;
}

export function bindWelcome(c, users) {
  const canvas = c.querySelector('[data-canvas]');
  const ctx = canvas.getContext('2d');
  const form = c.querySelector('[data-welcome-form]');
  let raf = 0;
  const draw = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => render(ctx)); };
  const ready = Promise.all(['400', '420', '480', '530', '600'].map((w) => document.fonts?.load(`${w} 40px Inter`).catch(() => {}))).catch(() => {});
  ready.then(draw);
  draw();

  form.addEventListener('input', (e) => {
    const k = e.target.dataset.k;
    if (k) { st[k] = e.target.value; draw(); }
    if (e.target.matches('[data-zoom]')) { st.zoom = +e.target.value; draw(); }
  });
  form.addEventListener('submit', (e) => e.preventDefault());
  form.addEventListener('click', (e) => {
    const g = e.target.closest('[data-gender]'), b = e.target.closest('[data-bg]');
    if (g) { st.gender = g.dataset.gender; pressOnly(form, '[data-gender]', g); draw(); }
    if (b) { st.theme = b.dataset.bg; pressOnly(form, '[data-bg]', b); draw(); }
  });

  const photoUI = () => {
    const img = st.img;
    if (!img) return;
    form.querySelector('[data-zoom]').value = st.zoom;
    form.querySelector('[data-zoom-row]').hidden = false;
    form.querySelector('[data-drag-hint]').hidden = false;
    form.querySelector('[data-drop-title]').textContent = 'Trocar foto';
    const thumb = form.querySelector('[data-thumb]');
    const t = document.createElement('canvas'); t.width = t.height = 96;
    const tc = t.getContext('2d'); const s = Math.min(img.width, img.height);
    tc.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, 96, 96);
    thumb.replaceChildren(t);
    canvas.classList.add('has-photo');
  };
  const setPhoto = async (src, fromUser = null) => {
    st.img = await loadImage(src);
    st.zoom = 1; st.px = 0.5; st.py = 0.38; st.fromUser = fromUser;
    photoUI();
    draw();
  };
  photoUI();
  form.querySelector('[data-photo]').addEventListener('change', async (e) => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    try { await setPhoto(file); } catch (err) { toast(err.message, { error: true }); }
  });
  form.querySelector('[data-user]')?.addEventListener('change', async (e) => {
    const u = users.find((x) => x.id === e.target.value);
    if (!u) return;
    st.name = u.name.split(/\s+/)[0];
    form.querySelector('[data-k=name]').value = st.name;
    draw();
    // A foto do perfil é pequena (256 px): só entra se ainda não há uma foto enviada
    if (u.avatar && (!st.img || st.fromUser)) {
      try { await setPhoto(u.avatar, u.id); toast('Foto do perfil aplicada. Para mais nitidez, envie a original.'); } catch { /* sem foto */ }
    }
  });

  // Arrastar na prévia move a foto dentro da moldura, 1:1 com o dedo
  let drag = null;
  canvas.addEventListener('pointerdown', (e) => {
    if (!st.img) return;
    canvas.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, y: e.clientY, px: st.px, py: st.py, scale: W / canvas.getBoundingClientRect().width };
    canvas.classList.add('dragging');
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const s = coverScale(PHOTO.w, PHOTO.h) * st.zoom;
    const dx = (e.clientX - drag.x) * drag.scale, dy = (e.clientY - drag.y) * drag.scale;
    // Quanto da imagem sobra além da moldura, em pixels da peça
    const spareX = Math.max(1, st.img.width * s - PHOTO.w), spareY = Math.max(1, st.img.height * s - PHOTO.h);
    st.px = clamp(drag.px - dx / spareX, 0, 1);
    st.py = clamp(drag.py - dy / spareY, 0, 1);
    draw();
  });
  const end = () => { drag = null; canvas.classList.remove('dragging'); };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('wheel', (e) => {
    if (!st.img) return;
    e.preventDefault();
    st.zoom = clamp(st.zoom * Math.exp(-e.deltaY * 0.0015), 1, 3);
    form.querySelector('[data-zoom]').value = st.zoom;
    draw();
  }, { passive: false });

  const fileName = () => `boas-vindas-${slug(st.name) || 'mk9'}.png`;
  const toBlob = async () => { await ready; render(ctx); return new Promise((ok) => canvas.toBlob(ok, 'image/png')); };
  c.querySelector('[data-download]').addEventListener('click', async () => {
    const blob = await toBlob();
    if (!blob) { toast('Não foi possível gerar a imagem', { error: true }); return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = fileName();
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast('Peça baixada');
  });
  const shareBtn = c.querySelector('[data-share]');
  const probe = new File([new Blob()], 'x.png', { type: 'image/png' });
  if (navigator.canShare?.({ files: [probe] })) {
    shareBtn.hidden = false;
    shareBtn.addEventListener('click', async () => {
      const blob = await toBlob();
      try { await navigator.share({ files: [new File([blob], fileName(), { type: 'image/png' })] }); }
      catch (err) { if (err.name !== 'AbortError') toast('Não foi possível compartilhar', { error: true }); }
    });
  }
}

function pressOnly(root, sel, on) { root.querySelectorAll(sel).forEach((b) => b.setAttribute('aria-pressed', String(b === on))); }
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const slug = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

async function loadImage(src) {
  if (src instanceof Blob) {
    try { return await createImageBitmap(src, { imageOrientation: 'from-image' }); } catch { src = URL.createObjectURL(src); }
  }
  return new Promise((ok, no) => {
    const i = new Image();
    i.onload = () => ok(i);
    i.onerror = () => no(new Error('Não foi possível ler essa imagem. Use JPG, PNG ou WebP.'));
    i.src = src;
  });
}

// ---------- layout da peça ----------
const M = 96; // margem externa
const BADGE = { w: 620, h: 900, r: 44, cx: 560, top: 650, tilt: -2.5 * Math.PI / 180 };
const PHOTO = { x: 48, y: 196, w: 524, h: 420, r: 28 };
const coverScale = (fw, fh) => Math.max(fw / st.img.width, fh / st.img.height);

function render(ctx) {
  const T = THEMES[st.theme];
  ctx.save();
  ctx.clearRect(0, 0, W, H);
  ctx.textBaseline = 'alphabetic';
  background(ctx, T);
  headline(ctx, T);
  strap(ctx, T);
  badge(ctx);
  footer(ctx, T);
  ctx.restore();
}

function background(ctx, T) {
  if (T.bg2) {
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, T.bg2); g.addColorStop(1, T.bg);
    ctx.fillStyle = g;
  } else ctx.fillStyle = T.bg;
  ctx.fillRect(0, 0, W, H);
  // Luz de "hora azul" atrás do crachá
  radial(ctx, BADGE.cx + 40, BADGE.top + 420, 980, T.glow);
  radial(ctx, W + 80, -60, 760, T.glow2);
  grain(ctx);
}
function radial(ctx, x, y, r, color) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, color); g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
}
let grainTile = null;
function grain(ctx) {
  if (!grainTile) {
    grainTile = document.createElement('canvas'); grainTile.width = grainTile.height = 180;
    const g = grainTile.getContext('2d'), d = g.createImageData(180, 180);
    for (let i = 0; i < d.data.length; i += 4) { const v = Math.random() * 255; d.data[i] = d.data[i + 1] = d.data[i + 2] = v; d.data[i + 3] = 255; }
    g.putImageData(d, 0, 0);
  }
  ctx.save(); ctx.globalAlpha = 0.035; ctx.globalCompositeOperation = 'overlay';
  ctx.fillStyle = ctx.createPattern(grainTile, 'repeat'); ctx.fillRect(0, 0, W, H);
  ctx.restore();
}

function font(weight, size) { return `${weight} ${size}px ${FONT}`; }
function spacing(ctx, em, size) { if ('letterSpacing' in ctx) ctx.letterSpacing = `${(em * size).toFixed(2)}px`; }
function text(ctx, s, x, y, { weight = 400, size = 32, color = '#fff', track = 0, align = 'left' } = {}) {
  ctx.font = font(weight, size); spacing(ctx, track, size); ctx.fillStyle = color; ctx.textAlign = align;
  ctx.fillText(s, x, y);
  const w = ctx.measureText(s).width;
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
  return w;
}
function fitSize(ctx, s, weight, max, maxW, track = 0, min = 28) {
  let size = max;
  for (; size > min; size -= 2) { ctx.font = font(weight, size); spacing(ctx, track, size); if (ctx.measureText(s).width <= maxW) break; }
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
  return size;
}
function wrap(ctx, s, weight, size, maxW, track = 0) {
  ctx.font = font(weight, size); spacing(ctx, track, size);
  const words = s.split(/\s+/).filter(Boolean), lines = [];
  let line = '';
  for (const w of words) {
    const t = line ? line + ' ' + w : w;
    if (ctx.measureText(t).width > maxW && line) { lines.push(line); line = w; } else line = t;
  }
  if (line) lines.push(line);
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
  return lines;
}
function rrect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
  else { ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }
}

function headline(ctx, T) {
  // Selo pequeno + manchete em três linhas, peso 480 como pede o design system
  ctx.fillStyle = T.dot; ctx.beginPath(); ctx.arc(M + 8, 210, 8, 0, Math.PI * 2); ctx.fill();
  text(ctx, 'BOAS-VINDAS AO TIME', M + 30, 220, { weight: 480, size: 26, color: T.muted, track: 0.16 });
  const size = 84, lh = 94, y0 = 322;
  text(ctx, 'Nosso time', M, y0, { weight: 420, size, color: T.text, track: 0.005 });
  text(ctx, 'está cada vez', M, y0 + lh, { weight: 420, size, color: T.text, track: 0.005 });
  text(ctx, 'mais forte.', M, y0 + lh * 2, { weight: 600, size, color: T.text, track: 0.005 });
}

// Pontos do cordão: sai do alto à direita e desce até o prendedor do crachá
const STRAP = { x0: 930, x1: 760, y1: BADGE.top - 70, w: 58 };
function strap(ctx, T) {
  const { x0, x1, y1, w } = STRAP;
  const ang = Math.atan2(y1 + 40, x1 - x0); // direção do cordão
  const len = Math.hypot(x1 - x0, y1 + 40);
  ctx.save();
  ctx.translate(x0, -40); ctx.rotate(ang);
  // Sombra suave do cordão sobre o fundo
  ctx.fillStyle = 'rgba(0,0,0,0.22)'; ctx.filter = 'blur(14px)';
  ctx.fillRect(0, -w / 2 + 14, len, w); ctx.filter = 'none';
  const g = ctx.createLinearGradient(0, -w / 2, 0, w / 2);
  g.addColorStop(0, shade(T.strap, 0.12)); g.addColorStop(0.5, T.strap); g.addColorStop(1, shade(T.strap, -0.18));
  ctx.fillStyle = g; ctx.fillRect(0, -w / 2, len, w);
  // Marca tecida no cordão
  ctx.font = font(600, 22); spacing(ctx, 0.3, 22); ctx.fillStyle = T.strapInk; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  for (let x = 40; x < len - 120; x += 210) ctx.fillText('MK9', x, 1);
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
  ctx.textBaseline = 'alphabetic';
  // Costura
  ctx.strokeStyle = 'rgba(255,255,255,0.14)'; ctx.setLineDash([10, 8]); ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(0, -w / 2 + 6); ctx.lineTo(len, -w / 2 + 6); ctx.moveTo(0, w / 2 - 6); ctx.lineTo(len, w / 2 - 6); ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();
}
function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const f = (c) => Math.round(clamp(amt >= 0 ? c + (255 - c) * amt : c * (1 + amt), 0, 255));
  return `rgb(${f(n >> 16)}, ${f((n >> 8) & 255)}, ${f(n & 255)})`;
}

function badge(ctx) {
  const { w, h, r, cx, top, tilt } = BADGE;
  const { x1, y1 } = STRAP;
  ctx.save();
  // Gira em torno do prendedor, como um crachá pendurado
  ctx.translate(x1, y1); ctx.rotate(tilt); ctx.translate(-x1, -y1);
  const x = cx - w / 2;

  // Prendedor (metal escuro) ligando o cordão ao furo do crachá
  const clipX = x1 - 36;
  ctx.fillStyle = '#2d2d3b'; rrect(ctx, clipX, y1 - 30, 72, 64, 14); ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.16)'; ctx.lineWidth = 2; rrect(ctx, clipX + 1, y1 - 29, 70, 62, 13); ctx.stroke();
  ctx.strokeStyle = '#3a3a4a'; ctx.lineWidth = 10; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(x1, y1 + 30); ctx.lineTo(x1, top + 34); ctx.stroke();

  // Sombra projetada (o crachá flutua sobre a luz)
  ctx.save();
  ctx.shadowColor = 'rgba(5,5,12,0.55)'; ctx.shadowBlur = 90; ctx.shadowOffsetY = 40;
  ctx.fillStyle = CARD.fill; rrect(ctx, x, top, w, h, r); ctx.fill();
  ctx.restore();

  // Corpo: grafite com leve brilho no topo
  ctx.save();
  rrect(ctx, x, top, w, h, r); ctx.clip();
  ctx.fillStyle = CARD.fill; ctx.fillRect(x, top, w, h);
  const sheen = ctx.createLinearGradient(x, top, x + w * 0.6, top + h * 0.5);
  sheen.addColorStop(0, 'rgba(255,255,255,0.07)'); sheen.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = sheen; ctx.fillRect(x, top, w, h);
  // Faixa cobalto discreta na base, assinatura do crachá
  ctx.fillStyle = CARD.accent; ctx.fillRect(x, top + h - 14, w, 14);
  ctx.restore();
  ctx.strokeStyle = CARD.edge; ctx.lineWidth = 2; rrect(ctx, x + 1, top + 1, w - 2, h - 2, r - 1); ctx.stroke();

  // Furo do prendedor
  ctx.fillStyle = '#12121a'; rrect(ctx, x1 - 50, top + 22, 100, 22, 11); ctx.fill();

  const px = x + PHOTO.x, py = top + PHOTO.y;
  // Cabeçalho: marca + "no time desde"
  text(ctx, 'MK9', px, top + 118, { weight: 600, size: 50, color: CARD.text, track: 0.04 });
  text(ctx, 'TRADE MARKETING', px, top + 150, { weight: 480, size: 15, color: CARD.faint, track: 0.32 });
  text(ctx, 'NO TIME DESDE', px + PHOTO.w, top + 112, { weight: 480, size: 15, color: CARD.faint, track: 0.2, align: 'right' });
  text(ctx, sinceLabel(), px + PHOTO.w, top + 146, { weight: 480, size: 26, color: CARD.text, track: 0.02, align: 'right' });

  // Foto
  ctx.save();
  rrect(ctx, px, py, PHOTO.w, PHOTO.h, PHOTO.r); ctx.clip();
  if (st.img) {
    const s = coverScale(PHOTO.w, PHOTO.h) * st.zoom;
    const iw = st.img.width * s, ih = st.img.height * s;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(st.img, px - (iw - PHOTO.w) * st.px, py - (ih - PHOTO.h) * st.py, iw, ih);
  } else {
    ctx.fillStyle = CARD.well; ctx.fillRect(px, py, PHOTO.w, PHOTO.h);
    ctx.strokeStyle = 'rgba(237,237,243,0.28)'; ctx.lineWidth = 6; ctx.lineCap = 'round';
    const ccx = px + PHOTO.w / 2, ccy = py + PHOTO.h / 2 - 30;
    ctx.beginPath(); ctx.arc(ccx, ccy - 20, 46, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.arc(ccx, ccy + 120, 92, Math.PI * 1.15, Math.PI * 1.85); ctx.stroke();
    text(ctx, 'Envie a foto', ccx, py + PHOTO.h - 56, { weight: 420, size: 24, color: CARD.faint, align: 'center' });
  }
  ctx.restore();
  ctx.strokeStyle = 'rgba(255,255,255,0.08)'; ctx.lineWidth = 2; rrect(ctx, px + 1, py + 1, PHOTO.w - 2, PHOTO.h - 2, PHOTO.r - 1); ctx.stroke();

  // Nome, cargo e unidade
  const name = (st.name.trim() || 'Seu nome').toUpperCase();
  const ns = fitSize(ctx, name, 600, 76, PHOTO.w, 0.02, 36);
  const nameY = py + PHOTO.h + 40 + ns * 0.78;
  text(ctx, name, px, nameY, { weight: 600, size: ns, color: st.name.trim() ? CARD.text : CARD.faint, track: 0.02 });

  // Cargo: cabe numa linha diminuindo a letra; se ainda for longo, quebra em duas
  const role = st.role.trim() || 'Cargo';
  const roleColor = st.role.trim() ? CARD.muted : CARD.faint;
  let rs = fitSize(ctx, role, 420, 30, PHOTO.w, 0, 24);
  let lines = [role];
  ctx.font = font(420, rs);
  if (ctx.measureText(role).width > PHOTO.w) { rs = 24; lines = wrap(ctx, role, 420, rs, PHOTO.w).slice(0, 2); }
  let y = nameY + 22 + rs;
  for (const l of lines) { text(ctx, l, px, y, { weight: 420, size: rs, color: roleColor }); y += rs * 1.25; }

  // Unidade em pílula, como as tags do app
  const unit = st.unit.trim() || 'Unidade';
  ctx.font = font(480, 22); spacing(ctx, 0.06, 22);
  const tw = ctx.measureText(unit.toUpperCase()).width;
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
  const pillH = 48, pillY = Math.min(y - rs * 0.25 + 18, top + h - 14 - 28 - pillH), pillW = tw + 30 + 40;
  ctx.strokeStyle = 'rgba(226,227,237,0.22)'; ctx.lineWidth = 2; rrect(ctx, px, pillY, pillW, pillH, pillH / 2); ctx.stroke();
  pin(ctx, px + 26, pillY + pillH / 2, CARD.accent);
  text(ctx, unit.toUpperCase(), px + 46, pillY + 32, { weight: 480, size: 22, color: st.unit.trim() ? CARD.text : CARD.faint, track: 0.06 });
  ctx.restore();
}
function pin(ctx, x, y, color) {
  ctx.fillStyle = color; ctx.beginPath();
  ctx.arc(x, y - 4, 8, Math.PI, 0); ctx.lineTo(x, y + 10); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#1e1e2a'; ctx.beginPath(); ctx.arc(x, y - 4, 3, 0, Math.PI * 2); ctx.fill();
}
function sinceLabel() {
  const [y, m] = (st.since || '').split('-').map(Number);
  if (!y || !m) return '';
  return `${MONTHS[m - 1]} ${y}`;
}

function footer(ctx, T) {
  const y = 1690;
  ctx.fillStyle = T.hairline; ctx.fillRect(M, y - 74, W - M * 2, 2);
  const hello = GREET[st.gender];
  const first = st.name.trim().split(/\s+/)[0];
  const line1 = first ? `${hello},` : `${hello}!`;
  text(ctx, line1, M, y, { weight: 420, size: 46, color: T.muted, track: 0.005 });
  if (first) {
    const fs = fitSize(ctx, first + '.', 600, 46, 560, 0.005, 30);
    text(ctx, first + '.', M, y + 58, { weight: 600, size: fs, color: T.text, track: 0.005 });
  }
  // Assinatura da marca à direita
  text(ctx, 'MK9', W - M, y + 30, { weight: 600, size: 64, color: T.text, track: 0.04, align: 'right' });
  text(ctx, 'TRADE MARKETING', W - M, y + 66, { weight: 480, size: 17, color: T.faint, track: 0.32, align: 'right' });
}
