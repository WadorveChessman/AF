import { computeCaisse, computeGlobalStats, computePAR, daysBetween, inPeriod, r2 } from './finance.js';
import { openDocPreview } from './documents.js';
import { auditFinancialAnomalies, RECON_LABELS, RECON_STATUS } from './reconciliation.js';
import { sb } from './supabase-client.js';
import { empty, errMsg, esc, exportCsv, exportExcelHtml, fd, fdt, iso, money, statutBadge, toast, today } from './utils.js';

export const REPORT_STATE = {
  tab: 'caisse',
  preset: 'month',
  start: iso(new Date(new Date().getFullYear(), new Date().getMonth(), 1)),
  end: today(),
  userId: '',
  reconFilter: 'TOUS',
};

export function applyPreset(preset) {
  const td = today();
  const now = new Date();
  REPORT_STATE.preset = preset;
  if (preset === 'day') {
    REPORT_STATE.start = td;
    REPORT_STATE.end = td;
  } else if (preset === 'week') {
    const d = new Date(now.getTime() - 6 * 86400000);
    REPORT_STATE.start = iso(d);
    REPORT_STATE.end = td;
  } else if (preset === 'month') {
    REPORT_STATE.start = iso(new Date(now.getFullYear(), now.getMonth(), 1));
    REPORT_STATE.end = td;
  } else if (preset === 'year') {
    REPORT_STATE.start = `${now.getFullYear()}-01-01`;
    REPORT_STATE.end = td;
  } else if (preset === 'all') {
    REPORT_STATE.start = '';
    REPORT_STATE.end = '';
  }
}

export function getCashMovements(db, start, end, userId = '') {
  const inP = d => (!start && !end) || inPeriod(d, start, end);
  const byU = u => !userId || u === userId;

  const depPeriod = db.depots.filter(d => inP(d.date_operation || d.created_at) && byU(d.created_by));
  const retPeriod = db.retraits.filter(d => inP(d.date_operation || d.created_at) && byU(d.created_by));
  const payPeriod = db.paiements_pret.filter(p => inP(p.date_paiement || p.created_at) && byU(p.created_by));
  const decPeriod = db.prets.filter(
    p => ['EN_COURS', 'RETARD', 'REMBOURSE'].includes(p.statut)
      && inP(p.date_decaissement || p.date_debut || p.created_at)
      && byU(p.approved_by || p.created_by)
  );
  const fraisTrx = db.transactions.filter(t => t.type_transaction === 'FRAIS' && inP(t.date_transaction) && byU(t.created_by));

  // Solde initial avant la période (global caisse avant start)
  let soldeInitial = 0;
  if (start && !userId) {
    const depBefore = db.depots.filter(d => String(d.date_operation || d.created_at || '').slice(0, 10) < start);
    const retBefore = db.retraits.filter(d => String(d.date_operation || d.created_at || '').slice(0, 10) < start);
    const payBefore = db.paiements_pret.filter(p => String(p.date_paiement || p.created_at || '').slice(0, 10) < start);
    const decBefore = db.prets.filter(
      p => ['EN_COURS', 'RETARD', 'REMBOURSE'].includes(p.statut)
        && String(p.date_decaissement || p.date_debut || p.created_at || '').slice(0, 10) < start
    );
    soldeInitial = computeCaisse(depBefore, retBefore, decBefore, payBefore);
  }

  const sum = (a, k) => r2(a.reduce((s, x) => s + (+x[k] || 0), 0));
  const depSum = sum(depPeriod, 'montant');
  const retSum = sum(retPeriod, 'montant');
  const paySum = sum(payPeriod, 'montant');
  const decNetSum = r2(decPeriod.reduce((s, p) => s + (+p.montant || 0) - (+p.frais_dossier || 0), 0));
  const fraisComptes = r2(fraisTrx.reduce((s, t) => s - (+t.montant || 0), 0));
  const fraisDossier = sum(decPeriod, 'frais_dossier');
  const entrees = r2(depSum + paySum);
  const sorties = r2(retSum + decNetSum);
  const soldeFinal = r2(soldeInitial + entrees - sorties);

  return {
    depPeriod, retPeriod, payPeriod, decPeriod,
    depSum, retSum, paySum, decNetSum,
    fraisTotal: r2(fraisComptes + fraisDossier),
    soldeInitial, entrees, sorties, soldeFinal,
  };
}

export function renderReportsView(db, syncState = null, userRole = '') {
  const { preset, start, end, userId, reconFilter } = REPORT_STATE;
  const isAdmin = userRole === 'ADMIN';
  const tab = (!isAdmin && REPORT_STATE.tab === 'reconciliation') ? 'caisse' : REPORT_STATE.tab;
  const userOpts = `<option value="">Tous les utilisateurs</option>`
    + (db.users || []).map(u => `<option value="${esc(u.id)}" ${userId === u.id ? 'selected' : ''}>${esc(u.nom_complet || u.username)} (${esc(u.role)})</option>`).join('');

  const tabItems = [
    ['caisse', 'Rapports de caisse'],
    ['epargne', 'Rapports d\'épargne'],
    ['credit', 'Rapports de crédit & PAR'],
    ['admin', 'Rapports administratifs'],
  ];
  if (isAdmin) tabItems.push(['reconciliation', 'Rapprochement & Intégrité']);

  const filterBar = `<div class="card">
    <div class="tabs">
      ${tabItems.map(([k, l]) => `<button type="button" class="tab-btn ${tab === k ? 'on' : ''}" data-rtab="${k}">${l}</button>`).join('')}
    </div>
    ${tab !== 'reconciliation' ? `<div class="bar" style="margin-bottom:0">
      <select data-rfilter="preset">
        <option value="day" ${preset === 'day' ? 'selected' : ''}>Aujourd'hui (Journalier)</option>
        <option value="week" ${preset === 'week' ? 'selected' : ''}>7 derniers jours (Hebdo)</option>
        <option value="month" ${preset === 'month' ? 'selected' : ''}>Ce mois (Mensuel)</option>
        <option value="year" ${preset === 'year' ? 'selected' : ''}>Cette année (Annuel)</option>
        <option value="all" ${preset === 'all' ? 'selected' : ''}>Tout l'historique</option>
        <option value="custom" ${preset === 'custom' ? 'selected' : ''}>Période personnalisée</option>
      </select>
      <input type="date" data-rfilter="start" value="${esc(start)}">
      <input type="date" data-rfilter="end" value="${esc(end)}">
      <select data-rfilter="userId">${userOpts}</select>
    </div>` : ''}
  </div>`;

  let body = '';

  if (tab === 'caisse') {
    const m = getCashMovements(db, start, end, userId);
    const clotures = db.clotures_caisse || [];
    body = `<div class="kpi">
      <div class="card"><small>Solde initial période</small><b class="n">${money(m.soldeInitial)}</b></div>
      <div class="card"><small>Total entrées (Dépôts + Remb.)</small><b class="n green">${money(m.entrees)}</b></div>
      <div class="card"><small>Total sorties (Retraits + Déc.)</small><b class="n red">${money(m.sorties)}</b></div>
      <div class="card hero-kpi"><small>Solde théorique final</small><b class="n">${money(m.soldeFinal)}</b></div>
    </div>
    <div class="card">
      <h3 style="margin-top:0">Détail des flux de caisse</h3>
      <div class="stat-row"><span class="k">Dépôts enregistrés (${m.depPeriod.length})</span><span class="v green">+ ${money(m.depSum)}</span></div>
      <div class="stat-row"><span class="k">Remboursements de prêts (${m.payPeriod.length})</span><span class="v green">+ ${money(m.paySum)}</span></div>
      <div class="stat-row"><span class="k">Retraits effectués (${m.retPeriod.length})</span><span class="v red">- ${money(m.retSum)}</span></div>
      <div class="stat-row"><span class="k">Décaissements nets de crédits (${m.decPeriod.length})</span><span class="v red">- ${money(m.decNetSum)}</span></div>
      <div class="stat-row"><span class="k">Frais perçus (ouverture + dossier)</span><span class="v">${money(m.fraisTotal)}</span></div>
    </div>
    <div class="card">
      <h3 style="margin-top:0">Clôture de caisse journalière</h3>
      <small style="margin-bottom:10px">Le solde théorique (${money(computeCaisse(db.depots, db.retraits, db.prets, db.paiements_pret))}) ne doit jamais être confondu avec les espèces physiquement comptées en caisse.</small>
      <form id="fcloture_caisse" class="form-grid">
        <label>Date de clôture<input name="date_cloture" type="date" value="${today()}" required></label>
        <label>Montant physique compté en caisse<input name="montant_physique" type="number" step="0.01" min="0" required></label>
        <label style="grid-column:1/-1">Observation / Justification d'écart<input name="notes" placeholder="Ex: Billetage vérifié par le caissier"></label>
        <div style="grid-column:1/-1"><button class="btn" type="submit">Enregistrer la clôture de caisse</button></div>
      </form>
      ${clotures.length ? `<h3 style="margin-top:16px">Historique des clôtures</h3>
        <div class="table-wrap"><table><thead><tr><th>Date</th><th>Agent</th><th class="num">Théorique</th><th class="num">Physique</th><th class="num">Écart</th><th>Notes</th></tr></thead><tbody>
        ${clotures.slice(0, 20).map(c => `<tr>
          <td>${fd(c.date_cloture)}</td><td>${esc(c.agent_nom || '—')}</td>
          <td class="num">${money(c.solde_theorique)}</td><td class="num">${money(c.montant_physique)}</td>
          <td class="num ${(+c.ecart || 0) === 0 ? 'green' : 'red'}">${money(c.ecart)}</td>
          <td>${esc(c.notes || '—')}</td>
        </tr>`).join('')}
        </tbody></table></div>` : ''}
    </div>`;
  } else if (tab === 'epargne') {
    const td = today();
    const inP = d => (!start && !end) || inPeriod(d, start, end);
    const totalEp = r2(db.comptes.reduce((s, c) => s + (+c.solde || 0), 0));
    const nouveaux = db.comptes.filter(c => inP(c.date_ouverture || c.created_at));
    const fermes = db.comptes.filter(c => c.statut === 'FERME');
    const suspendus = db.comptes.filter(c => c.statut === 'SUSPENDU');
    const inactifs = db.comptes.filter(c => {
      if (c.statut !== 'ACTIF') return false;
      const last = db.transactions.filter(t => t.compte_id === c.id).sort((a, b) => String(b.date_transaction).localeCompare(String(a.date_transaction)))[0];
      const refD = last ? last.date_transaction : (c.date_ouverture || c.created_at);
      return refD && daysBetween(refD, td) > 90;
    });
    const byType = db.types_compte.map(tc => {
      const list = db.comptes.filter(c => c.type_compte_id === tc.id);
      return { nom: tc.nom, count: list.length, solde: r2(list.reduce((s, x) => s + (+x.solde || 0), 0)) };
    });

    body = `<div class="kpi">
      <div class="card hero-kpi"><small>Épargne totale</small><b class="n">${money(totalEp)}</b></div>
      <div class="card"><small>Nouveaux comptes (période)</small><b class="n">${nouveaux.length}</b></div>
      <div class="card"><small>Comptes suspendus / fermés</small><b class="n">${suspendus.length} / ${fermes.length}</b></div>
      <div class="card"><small>Comptes inactifs (> 90 j)</small><b class="n or">${inactifs.length}</b></div>
    </div>
    <div class="card">
      <h3 style="margin-top:0">Épargne par type de compte</h3>
      <div class="table-wrap"><table><thead><tr><th>Produit</th><th class="num">Comptes</th><th class="num">Total épargne</th></tr></thead><tbody>
        ${byType.map(x => `<tr><td>${esc(x.nom)}</td><td class="num">${x.count}</td><td class="num">${money(x.solde)}</td></tr>`).join('') || '<tr><td colspan="3">Aucun produit</td></tr>'}
      </tbody></table></div>
    </div>`;
  } else if (tab === 'credit') {
    const td = today();
    const s = computeGlobalStats(db, td, start, end);
    const par = computePAR(db.prets, db.echeances, td);
    const attendus = r2(db.prets.filter(p => ['EN_COURS', 'RETARD', 'REMBOURSE'].includes(p.statut)).reduce((a, p) => a + (+p.montant_interet || 0), 0));
    const lateLoans = db.prets.filter(p => p.statut === 'RETARD');
    body = `<div class="kpi">
      <div class="card"><small>En cours / Remboursés</small><b class="n">${s.prets_actifs} / ${s.prets_rembourses}</b></div>
      <div class="card"><small>Demandes / Rejetés</small><b class="n">${s.demandes} / ${db.prets.filter(p => p.statut === 'REJETE').length}</b></div>
      <div class="card"><small>Capital restant</small><b class="n red">${money(s.capital_restant)}</b></div>
      <div class="card"><small>Intérêts attendus / perçus</small><b class="n green">${money(attendus)} / ${money(s.interets_gagnes)}</b></div>
    </div>
    <div class="card">
      <h3 style="margin-top:0">Portefeuille à risque (PAR sans double comptabilisation)</h3>
      <div class="stat-row"><span class="k">PAR > 1 jour</span><span class="v ${par.pct1 > 5 ? 'red' : 'green'}">${money(par.par1)} (${par.pct1} %)</span></div>
      <div class="stat-row"><span class="k">PAR > 30 jours</span><span class="v ${par.pct30 > 5 ? 'red' : ''}">${money(par.par30)} (${par.pct30} %)</span></div>
      <div class="stat-row"><span class="k">PAR > 60 jours</span><span class="v">${money(par.par60)} (${par.pct60} %)</span></div>
      <div class="stat-row"><span class="k">PAR > 90 jours</span><span class="v">${money(par.par90)} (${par.pct90} %)</span></div>
    </div>
    <div class="card">
      <h3 style="margin-top:0">Crédits en retard (${lateLoans.length})</h3>
      ${lateLoans.map(p => {
        const cl = db.clients.find(x => x.id === p.client_id);
        const ag = (db.users || []).find(u => u.id === p.created_by);
        return `<div class="row"><div><b>${esc(p.numero_pret)}</b> — ${esc(cl?.nom_complet || '?')}<small>Agent : ${esc(ag ? (ag.nom_complet || ag.username) : '—')}</small></div><div class="amt red">${money(p.solde_restant)}</div></div>`;
      }).join('') || empty('Aucun crédit en retard')}
    </div>`;
  } else if (tab === 'reconciliation' && isAdmin) {
    const audit = auditFinancialAnomalies(db, syncState?.outbox || []);
    const rec = audit.reconciliation;
    const fStat = reconFilter || 'TOUS';
    const rows = rec.comptes.filter(r => fStat === 'TOUS' || r.statut_rapprochement === fStat);
    const badgeCls = st => ({
      [RECON_STATUS.CONFORME]: 'green',
      [RECON_STATUS.ECART_DETECTE]: 'red',
      [RECON_STATUS.VERIFICATION_NECESSAIRE]: 'or',
      [RECON_STATUS.DONNEES_INSUFFISANTES]: '',
    }[st] || '');

    body = `<div class="kpi">
      <div class="card"><small>Comptes examinés</small><b class="n">${rec.total_comptes}</b><small>Contrôle : ${fdt(rec.checked_at)}</small></div>
      <div class="card"><small>Conformes</small><b class="n green">${rec.conformes}</b></div>
      <div class="card"><small>Écarts détectés</small><b class="n ${rec.ecarts ? 'red' : 'green'}">${rec.ecarts}</b><small>Écart cumulé : ${money(rec.total_ecart_absolu)}</small></div>
      <div class="card"><small>Vérif. / Données insuf.</small><b class="n ${(rec.verifications + rec.insuffisants) ? 'or' : 'green'}">${rec.verifications} / ${rec.insuffisants}</b></div>
    </div>
    ${audit.count ? `<div class="card">
      <h3 style="margin-top:0">Anomalies financières détectées (${audit.count}) — Audit en lecture seule</h3>
      <small style="margin-bottom:8px">Aucune écriture historique n'est modifiée automatiquement. Chaque correction exige une validation manuelle motivée.</small>
      ${audit.anomalies.slice(0, 20).map(a => `<div class="row"><div><b>${esc(a.categorie)}</b> <span class="badge ${a.severite === 'CRITIQUE' ? 'red' : 'or'}">${esc(a.severite)}</span><small style="color:var(--tx)">${esc(a.message)}</small></div></div>`).join('')}
    </div>` : '<div class="alert success">Aucune anomalie comptable détectée sur les comptes, prêts et mouvements de caisse.</div>'}
    <div class="card">
      <div class="bar">
        <h3 style="margin:0;flex:1">Rapprochement par compte (${rows.length})</h3>
        <select data-rfilter="reconFilter" style="max-width:230px">
          <option value="TOUS" ${fStat === 'TOUS' ? 'selected' : ''}>Tous les états</option>
          ${Object.entries(RECON_LABELS).map(([k, l]) => `<option value="${k}" ${fStat === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}
        </select>
        <button type="button" class="btn alt sm" data-a="reconcsv">Exporter rapprochement CSV</button>
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th>Compte</th><th>Client</th><th>État</th><th class="num">Dépôts</th><th class="num">Retraits</th><th class="num">Frais/Ajust.</th><th class="num">Attendu</th><th class="num">Enregistré</th><th class="num">Écart</th><th class="num">Ops</th><th>Validation</th></tr></thead>
        <tbody>
          ${rows.map(r => `<tr>
            <td><a href="#/compte/${esc(r.compte_id)}"><b>${esc(r.numero_compte_interne)}</b></a>${r.pending_depots || r.pending_retraits ? `<small>En attente hors ligne : +${money(r.pending_depots)} / -${money(r.pending_retraits)}</small>` : ''}</td>
            <td>${esc(r.client_nom)}</td>
            <td><span class="badge ${badgeCls(r.statut_rapprochement)}">${esc(RECON_LABELS[r.statut_rapprochement] || r.statut_rapprochement)}</span></td>
            <td class="num">${money(r.total_depots)}</td>
            <td class="num">${money(r.total_retraits)}</td>
            <td class="num">${money(r2(r.total_frais + r.total_ajustements))}</td>
            <td class="num"><b>${money(r.solde_attendu_mouvements)}</b></td>
            <td class="num">${money(r.solde_enregistre)}</td>
            <td class="num ${r.ecart === 0 ? 'green' : 'red'}"><b>${money(r.ecart)}</b></td>
            <td class="num">${r.ops_examinees}</td>
            <td>${r.statut_rapprochement === RECON_STATUS.ECART_DETECTE ? `<button type="button" class="btn sm" data-a="reconadjust" data-id="${esc(r.compte_id)}" data-expected="${r.solde_attendu_mouvements}" data-num="${esc(r.numero_compte_interne)}">Corriger après validation</button>` : '—'}</td>
          </tr>`).join('') || '<tr><td colspan="11">Aucun compte dans cette catégorie</td></tr>'}
        </tbody>
      </table></div>
    </div>`;
  } else {
    const users = db.users || [];
    body = `<div class="card">
      <h3 style="margin-top:0">Activité des utilisateurs (${users.length})</h3>
      <div class="table-wrap"><table><thead><tr><th>Nom</th><th>Rôle</th><th>Statut</th><th class="num">Dépôts</th><th class="num">Retraits</th><th class="num">Prêts</th></tr></thead><tbody>
        ${users.map(u => {
          const nd = db.depots.filter(d => d.created_by === u.id).length;
          const nr = db.retraits.filter(d => d.created_by === u.id).length;
          const np = db.prets.filter(p => p.created_by === u.id).length;
          return `<tr><td>${esc(u.nom_complet || u.username)}</td><td>${esc(u.role)}</td><td>${statutBadge(u.actif ? 'ACTIF' : 'SUSPENDU')}</td><td class="num">${nd}</td><td class="num">${nr}</td><td class="num">${np}</td></tr>`;
        }).join('') || '<tr><td colspan="6">Données utilisateurs réservées à l\'administrateur</td></tr>'}
      </tbody></table></div>
    </div>`;
  }

  return `${filterBar}${body}
  ${tab !== 'reconciliation' ? `<div class="acts">
    <button type="button" class="btn" data-a="rprint">Imprimer / PDF A4</button>
    <button type="button" class="btn alt" data-a="rcsv">Exporter CSV (Excel)</button>
    <button type="button" class="btn alt" data-a="rxls">Exporter Excel (.xls)</button>
  </div>` : ''}`;
}

export async function submitCashClosing(db, formData) {
  const theorique = computeCaisse(db.depots, db.retraits, db.prets, db.paiements_pret);
  const physique = r2(+formData.montant_physique || 0);
  const ecart = r2(physique - theorique);
  const row = {
    entreprise_id: db.entreprise.id,
    user_id: db.user.id,
    agent_nom: db.user.nom_complet || db.user.username,
    date_cloture: formData.date_cloture || today(),
    solde_theorique: theorique,
    montant_physique: physique,
    ecart,
    notes: (formData.notes || '').trim() || null,
  };
  try {
    const { error } = await sb.from('clotures_caisse').insert(row);
    if (error) throw error;
    toast(`Clôture enregistrée (écart : ${money(ecart)}).`);
  } catch (e) {
    // Si la migration SQL 004 n'est pas encore appliquée, on journalise proprement sans planter
    if (String(e?.code) === '42P01' || /clotures_caisse/i.test(String(e?.message || ''))) {
      db.clotures_caisse = [{ ...row, created_at: new Date().toISOString() }, ...(db.clotures_caisse || [])];
      toast('Clôture calculée localement. Appliquez migrations/004_caisse_clotures_and_frais.sql pour persister en base.', 0);
      return;
    }
    throw new Error(errMsg(e));
  }
}

export function exportCurrentReport(fmt, db) {
  const { start, end, userId } = REPORT_STATE;
  const m = getCashMovements(db, start, end, userId);
  const headers = ['Indicateur', 'Valeur'];
  const rows = [
    ['Période', `${start || 'Origine'} -> ${end || today()}`],
    ['Solde initial', m.soldeInitial],
    ['Dépôts', m.depSum],
    ['Remboursements', m.paySum],
    ['Retraits', m.retSum],
    ['Décaissements nets', m.decNetSum],
    ['Frais perçus', m.fraisTotal],
    ['Solde théorique final', m.soldeFinal],
  ];
  if (fmt === 'csv') {
    exportCsv(`ayifin-rapport-${today()}.csv`, [headers, ...rows]);
  } else if (fmt === 'xls') {
    exportExcelHtml(`ayifin-rapport-${today()}.xls`, 'Rapport Financier AYIFIN', headers, rows, db.entreprise);
  } else {
    const html = `<div class="doc-header"><div><strong style="font-size:13pt;color:#0b2559">${esc(db.entreprise?.nom || 'AYIFIN')}</strong><br><small>Rapport financier périodique</small></div><div class="doc-ref">Du ${start ? fd(start) : 'Origine'} au ${end ? fd(end) : fd(today())}</div></div>
      <table><thead><tr><th>Indicateur</th><th class="num">Montant</th></tr></thead><tbody>
      ${rows.slice(1).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="num">${money(v)}</td></tr>`).join('')}
      </tbody></table>`;
    openDocPreview('Rapport financier périodique', html, { db, docType: 'RAPPORT' });
  }
}

export function exportReconciliationCsv(db, syncState = null) {
  const audit = auditFinancialAnomalies(db, syncState?.outbox || []);
  const headers = ['Compte', 'Client', 'Statut compte', 'État rapprochement', 'Dépôts', 'Retraits', 'Frais/Ajustements', 'Solde attendu', 'Solde enregistré', 'Écart', 'Opérations'];
  const rows = audit.reconciliation.comptes.map(r => [
    r.numero_compte_interne, r.client_nom, r.statut_compte, RECON_LABELS[r.statut_rapprochement] || r.statut_rapprochement,
    r.total_depots, r.total_retraits, r2(r.total_frais + r.total_ajustements), r.solde_attendu_mouvements, r.solde_enregistre, r.ecart, r.ops_examinees,
  ]);
  exportCsv(`ayifin-rapprochement-${today()}.csv`, [headers, ...rows]);
}
