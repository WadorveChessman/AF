import { r2 } from './finance.js';
import { esc, money } from './utils.js';

function monthKey(d) {
  return d ? String(d).slice(0, 7) : '';
}

function monthLabel(ym) {
  if (!ym || ym.length < 7) return ym;
  const [y, m] = ym.split('-');
  const names = ['Jan', 'Fév', 'Mar', 'Avr', 'Mai', 'Juin', 'Juil', 'Août', 'Sep', 'Oct', 'Nov', 'Déc'];
  return `${names[(+m || 1) - 1] || m} ${y.slice(2)}`;
}

function lastNMonths(n = 6, endDateIso) {
  const base = endDateIso ? new Date(endDateIso + 'T12:00:00Z') : new Date();
  const res = [];
  for (let i = n - 1; i >= 0; i--) {
    const dt = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() - i, 1));
    res.push(dt.toISOString().slice(0, 7));
  }
  return res;
}

function svgGroupedBars(title, labels, seriesA, seriesB, labelA, labelB, colorA = '#15803d', colorB = '#dc2626') {
  const W = 520, H = 200, padL = 48, padB = 30, padT = 16, padR = 12;
  const cw = W - padL - padR;
  const ch = H - padT - padB;
  const maxVal = Math.max(1, ...seriesA, ...seriesB);
  const slot = cw / Math.max(1, labels.length);
  const bw = Math.min(20, Math.max(8, slot * 0.32));

  const bars = labels.map((lbl, i) => {
    const x0 = padL + i * slot + slot / 2;
    const hA = Math.round((seriesA[i] / maxVal) * ch);
    const hB = Math.round((seriesB[i] / maxVal) * ch);
    return `
      <rect x="${x0 - bw - 1}" y="${padT + ch - hA}" width="${bw}" height="${hA}" rx="3" fill="${colorA}">
        <title>${esc(lbl)} · ${esc(labelA)}: ${money(seriesA[i])}</title>
      </rect>
      <rect x="${x0 + 1}" y="${padT + ch - hB}" width="${bw}" height="${hB}" rx="3" fill="${colorB}">
        <title>${esc(lbl)} · ${esc(labelB)}: ${money(seriesB[i])}</title>
      </rect>
      <text x="${x0}" y="${H - 8}" text-anchor="middle" font-size="10" fill="currentColor" opacity="0.7">${esc(lbl)}</text>`;
  }).join('');

  return `<div class="card">
    <h3 style="margin-top:0">${esc(title)}</h3>
    <div class="chart-box">
      <svg viewBox="0 0 ${W} ${H}" width="100%" style="min-width:320px;display:block">
        <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + ch}" stroke="currentColor" opacity="0.18"/>
        <line x1="${padL}" y1="${padT + ch}" x2="${W - padR}" y2="${padT + ch}" stroke="currentColor" opacity="0.22"/>
        <text x="${padL - 6}" y="${padT + 9}" text-anchor="end" font-size="9.5" fill="currentColor" opacity="0.6">${esc(r2(maxVal).toLocaleString('fr-FR'))}</text>
        <text x="${padL - 6}" y="${padT + ch}" text-anchor="end" font-size="9.5" fill="currentColor" opacity="0.6">0</text>
        ${bars}
      </svg>
    </div>
    <div class="chart-legend">
      <span><i style="background:${colorA}"></i>${esc(labelA)}</span>
      <span><i style="background:${colorB}"></i>${esc(labelB)}</span>
    </div>
  </div>`;
}

function svgAreaLine(title, labels, values, label, color = '#0b2559') {
  const W = 520, H = 200, padL = 48, padB = 30, padT = 18, padR = 14;
  const cw = W - padL - padR;
  const ch = H - padT - padB;
  const maxVal = Math.max(1, ...values);
  const step = labels.length > 1 ? cw / (labels.length - 1) : cw;

  const pts = values.map((v, i) => [
    Math.round(padL + i * step),
    Math.round(padT + ch - (v / maxVal) * ch),
  ]);
  const poly = pts.map(p => p.join(',')).join(' ');
  const area = `${padL},${padT + ch} ${poly} ${padL + (labels.length - 1) * step},${padT + ch}`;

  const dots = pts.map(([x, y], i) => `
    <circle cx="${x}" cy="${y}" r="4" fill="${color}" stroke="#fff" stroke-width="1.5">
      <title>${esc(labels[i])}: ${money(values[i])}</title>
    </circle>
    <text x="${x}" y="${H - 8}" text-anchor="middle" font-size="10" fill="currentColor" opacity="0.7">${esc(labels[i])}</text>`).join('');

  return `<div class="card">
    <h3 style="margin-top:0">${esc(title)}</h3>
    <div class="chart-box">
      <svg viewBox="0 0 ${W} ${H}" width="100%" style="min-width:320px;display:block">
        <line x1="${padL}" y1="${padT + ch}" x2="${W - padR}" y2="${padT + ch}" stroke="currentColor" opacity="0.22"/>
        <text x="${padL - 6}" y="${padT + 9}" text-anchor="end" font-size="9.5" fill="currentColor" opacity="0.6">${esc(r2(maxVal).toLocaleString('fr-FR'))}</text>
        <polygon points="${area}" fill="${color}" opacity="0.14"/>
        <polyline points="${poly}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linejoin="round"/>
        ${dots}
      </svg>
    </div>
    <div class="chart-legend"><span><i style="background:${color}"></i>${esc(label)}</span></div>
  </div>`;
}

function svgDonut(title, items, formatVal = v => String(v)) {
  const total = items.reduce((s, x) => s + (+x.value || 0), 0);
  if (!items.length || total <= 0) {
    return `<div class="card"><h3 style="margin-top:0">${esc(title)}</h3><small>Aucune donnée disponible</small></div>`;
  }
  const R = 58, C = 2 * Math.PI * R;
  let offset = 0;
  const segs = items.map(it => {
    const frac = it.value / total;
    const len = frac * C;
    const el = `<circle cx="80" cy="80" r="${R}" fill="none" stroke="${it.color}" stroke-width="20"
      stroke-dasharray="${len.toFixed(2)} ${(C - len).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}">
      <title>${esc(it.label)}: ${esc(formatVal(it.value))}</title>
    </circle>`;
    offset += len;
    return el;
  }).join('');

  return `<div class="card">
    <h3 style="margin-top:0">${esc(title)}</h3>
    <div style="display:flex;align-items:center;gap:16px;flex-wrap:wrap">
      <svg viewBox="0 0 160 160" width="140" height="140" style="transform:rotate(-90deg);flex:none">
        ${segs}
      </svg>
      <div style="flex:1;min-width:150px">
        ${items.map(it => `<div class="stat-row">
          <span class="k"><span style="display:inline-block;width:9px;height:9px;border-radius:2px;background:${it.color};margin-right:6px"></span>${esc(it.label)}</span>
          <span class="v">${esc(formatVal(it.value))} (${Math.round((it.value / total) * 100)}%)</span>
        </div>`).join('')}
      </div>
    </div>
  </div>`;
}

function svgHorizontalBars(title, rows) {
  if (!rows.length) {
    return `<div class="card"><h3 style="margin-top:0">${esc(title)}</h3><small>Aucune activité enregistrée</small></div>`;
  }
  const maxVal = Math.max(1, ...rows.map(r => r.value));
  return `<div class="card">
    <h3 style="margin-top:0">${esc(title)}</h3>
    ${rows.map(r => {
      const pct = Math.round((r.value / maxVal) * 100);
      return `<div style="margin-bottom:10px">
        <div style="display:flex;justify-content:space-between;font-size:0.83rem;margin-bottom:3px">
          <b>${esc(r.label)}</b>
          <span>${esc(r.extra)} · <b>${money(r.value)}</b></span>
        </div>
        <div class="meter"><i style="width:${pct}%;background:var(--pr)"></i></div>
      </div>`;
    }).join('')}
  </div>`;
}

export function renderDashboardCharts(db, endDateIso) {
  const months = lastNMonths(6, endDateIso);
  const labels = months.map(monthLabel);

  // 1. Dépôts vs Retraits
  const depM = months.map(m => r2(db.depots.filter(d => monthKey(d.date_operation || d.created_at) === m).reduce((s, d) => s + (+d.montant || 0), 0)));
  const retM = months.map(m => r2(db.retraits.filter(d => monthKey(d.date_operation || d.created_at) === m).reduce((s, d) => s + (+d.montant || 0), 0)));
  const c1 = svgGroupedBars('1. Évolution des dépôts et retraits (6 mois)', labels, depM, retM, 'Dépôts', 'Retraits');

  // 2. Évolution cumulée de l'épargne (flux nets mensuels cumulés jusqu'au solde actuel)
  const netBefore = r2(
    db.comptes.reduce((s, c) => s + (+c.solde || 0), 0)
    - depM.reduce((a, b) => a + b, 0)
    + retM.reduce((a, b) => a + b, 0)
  );
  let running = Math.max(0, netBefore);
  const epM = months.map((_, i) => {
    running = Math.max(0, r2(running + depM[i] - retM[i]));
    return running;
  });
  const c2 = svgAreaLine('2. Évolution de l\'épargne', labels, epM, 'Solde cumulé d\'épargne', '#1d4ed8');

  // 3. Évolution des crédits décaissés
  const decM = months.map(m =>
    r2(
      db.prets
        .filter(p => ['EN_COURS', 'RETARD', 'REMBOURSE'].includes(p.statut) && monthKey(p.date_decaissement || p.date_debut) === m)
        .reduce((s, p) => s + (+p.montant || 0), 0)
    )
  );
  const c3 = svgAreaLine('3. Évolution des crédits accordés', labels, decM, 'Montant décaissé', '#0b2559');

  // 4. Remboursements mensuels (Capital vs Intérêt)
  const capM = months.map(m => r2(db.paiements_pret.filter(p => monthKey(p.date_paiement || p.created_at) === m).reduce((s, p) => s + (+p.capital_rembourse || 0), 0)));
  const intM = months.map(m => r2(db.paiements_pret.filter(p => monthKey(p.date_paiement || p.created_at) === m).reduce((s, p) => s + (+p.interet_paye || 0), 0)));
  const c4 = svgGroupedBars('4. Remboursements mensuels (Capital & Intérêts)', labels, capM, intM, 'Capital remboursé', 'Intérêts perçus', '#0b2559', '#15803d');

  // 5. Répartition des produits financiers (épargne + prêts)
  const palette = ['#0b2559', '#15803d', '#1d4ed8', '#d97706', '#dc2626', '#7c3aed', '#0891b2'];
  const prodItems = [];
  db.types_compte.forEach((tc, idx) => {
    const val = r2(db.comptes.filter(c => c.type_compte_id === tc.id).reduce((s, c) => s + (+c.solde || 0), 0));
    if (val > 0) prodItems.push({ label: `Épargne: ${tc.nom}`, value: val, color: palette[idx % palette.length] });
  });
  db.types_pret.forEach((tp, idx) => {
    const val = r2(db.prets.filter(p => p.type_pret_id === tp.id && ['EN_COURS', 'RETARD'].includes(p.statut)).reduce((s, p) => s + (+p.solde_restant || 0), 0));
    if (val > 0) prodItems.push({ label: `Crédit: ${tp.nom}`, value: val, color: palette[(idx + 3) % palette.length] });
  });
  const c5 = svgDonut('5. Répartition des produits financiers', prodItems, money);

  // 6. Performance des agents (prêts créés / montants)
  const agentMap = new Map();
  db.prets.forEach(p => {
    const uid = p.created_by || 'inconnu';
    const u = (db.users || []).find(x => x.id === uid);
    const label = u ? (u.nom_complet || u.username) : 'Agent / Système';
    const cur = agentMap.get(uid) || { label, count: 0, value: 0 };
    cur.count += 1;
    cur.value = r2(cur.value + (+p.montant || 0));
    agentMap.set(uid, cur);
  });
  const agentRows = Array.from(agentMap.values())
    .sort((a, b) => b.value - a.value)
    .slice(0, 6)
    .map(r => ({ label: r.label, value: r.value, extra: `${r.count} prêt(s)` }));
  const c6 = svgHorizontalBars('6. Performance des agents (volume crédits)', agentRows);

  // 7. Répartition des prêts par statut
  const statusColors = {
    EN_COURS: '#1d4ed8',
    RETARD: '#dc2626',
    REMBOURSE: '#15803d',
    DEMANDE: '#d97706',
    REJETE: '#64748b',
  };
  const stCounts = {};
  db.prets.forEach(p => { stCounts[p.statut] = (stCounts[p.statut] || 0) + 1; });
  const stItems = Object.entries(stCounts).map(([k, v]) => ({
    label: k,
    value: v,
    color: statusColors[k] || '#94a3b8',
  }));
  const c7 = svgDonut('7. Répartition des prêts par statut', stItems, v => `${v} dossier(s)`);

  return `<div class="grid-charts">${c1}${c2}${c3}${c4}${c5}${c6}${c7}</div>`;
}
