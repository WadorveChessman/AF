import { r2, SYM, daysBetween } from './finance.js';

export const THEME_KEY = 'ayf_theme';
export const $ = s => document.querySelector(s);
export const $$ = s => Array.from(document.querySelectorAll(s));

export const esc = s =>
  String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));

export const iso = d => new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
export const today = () => iso(new Date());

let CURRENT_CUR = 'G';
export function setCurrency(devise) {
  CURRENT_CUR = SYM[devise] || 'G';
}
export function getCurrency() {
  return CURRENT_CUR;
}
export const money = n => r2(n || 0).toLocaleString('fr-FR', { minimumFractionDigits: 0, maximumFractionDigits: 2 }) + ' ' + CURRENT_CUR;

export const fd = d => (d ? String(d).slice(0, 10).split('-').reverse().join('/') : '');
export const fdt = d => {
  if (!d) return '';
  const x = new Date(d);
  return x.toLocaleDateString('fr-FR') + ' ' + x.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
};

export const empty = m => `<div class="empty">${m}</div>`;
export const ini = s => String(s || '?').trim().slice(0, 2).toUpperCase();
export const daysLate = e => daysBetween(e.date_echeance, today());

export function uuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function dl(filename, content, mime) {
  const a = document.createElement('a');
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportCsv(filename, rows) {
  const csv = '\ufeff' + rows.map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(';')).join('\n');
  dl(filename, csv, 'text/csv;charset=utf-8');
}

export function exportExcelHtml(filename, title, headers, rows, entreprise) {
  const inst = entreprise ? `${esc(entreprise.nom || 'AYIFIN')} (${esc(entreprise.devise || 'HTG')})` : 'AYIFIN';
  const html = `<!doctype html><html><head><meta charset="utf-8"></head><body>
    <h3>${inst} — ${esc(title)}</h3>
    <p>Généré le ${fd(today())}</p>
    <table border="1">
      <thead><tr>${headers.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead>
      <tbody>${rows.map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody>
    </table></body></html>`;
  dl(filename, '\ufeff' + html, 'application/vnd.ms-excel;charset=utf-8');
}

export function errMsg(e) {
  const m = String(e?.message || e || '');
  const c = e?.code || '';
  if (c === '23505') {
    if (/telephone/.test(m)) return 'Ce numéro de téléphone existe déjà.';
    if (/nif_cin/.test(m)) return 'Ce NIF/CIN existe déjà.';
    return 'Cette valeur existe déjà.';
  }
  if (c === '23503') return 'Suppression impossible : des données y sont liées.';
  if (c === '42501' || /row-level security|permission denied/i.test(m)) {
    return 'Action non autorisée pour votre rôle, ou accès suspendu.';
  }
  if (/Invalid login credentials/i.test(m)) return 'Email ou mot de passe incorrect.';
  if (/Email not confirmed/i.test(m)) return 'Email non confirmé : désactivez « Confirm email » dans Supabase → Authentication.';
  if (/already registered|already been registered/i.test(m)) return 'Cet email est déjà utilisé.';
  if (/Failed to fetch|NetworkError|network/i.test(m)) return 'Problème de connexion internet (mode hors ligne actif).';
  return m || 'Erreur inconnue';
}

export function toast(m, isErr = false) {
  const t = $('#toast');
  if (!t) return;
  t.textContent = m;
  t.className = isErr ? 'err show' : 'show';
  clearTimeout(toast._t);
  toast._t = setTimeout(() => {
    t.className = '';
  }, 4500);
}

export function modal(html, wide = false) {
  const m = $('#modal');
  if (!m) return;
  m.innerHTML = `<div class="sheet${wide ? ' wide' : ''}">${html}</div>`;
  m.hidden = false;
}

export function closeM() {
  const m = $('#modal');
  if (m) {
    m.hidden = true;
    m.innerHTML = '';
  }
}

export function confirmDialog(title, message, confirmLabel = 'Confirmer', danger = false) {
  return new Promise(resolve => {
    const id = 'dlg_' + Math.random().toString(36).slice(2);
    modal(`<h2>${esc(title)}</h2>
      <p style="margin:8px 0 16px;color:var(--tx)">${esc(message)}</p>
      <div class="acts" style="justify-content:flex-end">
        <button type="button" class="btn alt" id="${id}_no">Annuler</button>
        <button type="button" class="btn ${danger ? 'del' : ''}" id="${id}_yes">${esc(confirmLabel)}</button>
      </div>`);
    const finish = val => {
      closeM();
      resolve(val);
    };
    $(`#${id}_no`)?.addEventListener('click', () => finish(false));
    $(`#${id}_yes`)?.addEventListener('click', () => finish(true));
  });
}

export function promptDialog(title, label, defaultVal = '', required = true, placeholder = '') {
  return new Promise(resolve => {
    const id = 'pdlg_' + Math.random().toString(36).slice(2);
    modal(`<h2>${esc(title)}</h2>
      <form id="${id}_f" class="form">
        <label>${esc(label)}<input id="${id}_in" value="${esc(defaultVal)}" placeholder="${esc(placeholder)}" ${required ? 'required' : ''}></label>
        <div class="acts" style="justify-content:flex-end">
          <button type="button" class="btn alt" id="${id}_no">Annuler</button>
          <button type="submit" class="btn">Valider</button>
        </div>
      </form>`);
    setTimeout(() => $(`#${id}_in`)?.focus(), 40);
    $(`#${id}_no`)?.addEventListener('click', () => {
      closeM();
      resolve(null);
    });
    $(`#${id}_f`)?.addEventListener('submit', e => {
      e.preventDefault();
      const val = $(`#${id}_in`)?.value ?? '';
      closeM();
      resolve(val);
    });
  });
}

export function theme() {
  try {
    const t = localStorage.getItem(THEME_KEY) || 'auto';
    const dark = t === 'dark' || (t === 'auto' && window.matchMedia('(prefers-color-scheme:dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  } catch { /* ignore */ }
}

export function applyEnterpriseBranding(ent) {
  const root = document.documentElement;
  if (ent && ent.couleur && /^#[0-9a-fA-F]{6}$/.test(ent.couleur)) {
    root.style.setProperty('--pr', ent.couleur);
    root.style.setProperty('--nv', ent.couleur);
  } else {
    root.style.removeProperty('--pr');
    root.style.removeProperty('--nv');
  }
}

export const ICONS = {
  home: 'M3 11l9-8 9 8v10a1 1 0 01-1 1h-5v-7H9v7H4a1 1 0 01-1-1z',
  users: 'M17 21v-2a4 4 0 00-4-4H7a4 4 0 00-4 4v2M10 11a4 4 0 100-8 4 4 0 000 8zM21 21v-2a4 4 0 00-3-3.9',
  card: 'M3 7h16a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2zM3 7l14-3v3M16 14h2',
  plus: 'M12 5v14M5 12h14',
  money: 'M12 1v22M17 5H9.5a3.5 3.5 0 100 7h5a3.5 3.5 0 110 7H6',
  clock: 'M12 22a10 10 0 100-20 10 10 0 000 20zM12 6v6l4 2',
  chart: 'M4 20V10M10 20V4M16 20v-8M22 20H2',
  gear: 'M12 15a3 3 0 100-6 3 3 0 000 6zM19 12h2M3 12h2M12 3v2M12 19v2M5.6 5.6L7 7M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4',
  bell: 'M18 8a6 6 0 10-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 01-3.4 0',
  building: 'M3 21h18M5 21V7l7-4 7 4v14M9 9h1M9 13h1M9 17h1M14 9h1M14 13h1M14 17h1',
  list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
  shield: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z',
  search: 'M11 19a8 8 0 100-16 8 8 0 000 16zM21 21l-4.35-4.35',
  doc: 'M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8zM14 2v6h6M16 13H8M16 17H8M10 9H8',
  download: 'M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3',
};

export const ico = (n, size = 20) =>
  `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${ICONS[n] || ''}"/></svg>`;

export function statutBadge(s) {
  const map = {
    ACTIF: 'green', SUSPENDU: 'or', FERME: 'red',
    EN_COURS: 'blue', RETARD: 'red', REMBOURSE: 'green',
    DEMANDE: 'or', APPROUVE: 'blue', REJETE: 'red',
    PAYE: 'green', EN_ATTENTE: 'or', ANNULE: 'red', EXPIRE: 'red',
    PROVISOIRE: 'or', SYNCHRONISE: 'green', CONFLIT: 'red',
  };
  const k = String(s || '');
  return `<span class="badge ${map[k] || ''}">${esc(k)}</span>`;
}

export const logoHtml = (e, s = 36) =>
  e && e.logo_url
    ? `<img src="${esc(e.logo_url)}" alt="logo" class="ava sq" style="width:${s}px;height:${s}px">`
    : `<div class="ava sq" style="width:${s}px;height:${s}px;font-size:${Math.round(s * 0.38)}px">${esc(ini((e && e.nom) || 'AY'))}</div>`;

export const avatarHtml = (u, s = 40) =>
  u && (u.avatar_url || u.photo_url)
    ? `<img src="${esc(u.avatar_url || u.photo_url)}" alt="" class="ava" style="width:${s}px;height:${s}px">`
    : `<div class="ava" style="width:${s}px;height:${s}px;font-size:${Math.round(s * 0.38)}px">${esc(ini(u && (u.nom_complet || u.username)))}</div>`;
