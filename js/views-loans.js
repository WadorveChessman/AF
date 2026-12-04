import { hasPermission, r2 } from './finance.js';
import { daysLate, empty, esc, fd, ico, money, statutBadge, today } from './utils.js';
import { pretRowHtml } from './views-dashboard.js';

export function renderLoansView(db, role, F) {
  const statuts = ['Tous', 'DEMANDE', 'EN_COURS', 'RETARD', 'REMBOURSE', 'REJETE'];
  const filtre = F.pstatut || 'Tous';
  const list = db.prets
    .filter(p => filtre === 'Tous' || p.statut === filtre)
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));

  return `<div class="card">
    <div class="seg">${statuts.map(s => `<label><input type="radio" name="pstatut" data-f="pstatut" value="${s}" ${filtre === s ? 'checked' : ''}><span>${s}</span></label>`).join('')}</div>
  </div>
  <div class="bar">
    ${hasPermission(role, 'pret.create') ? '<button class="btn" data-a="cpret">+ Nouvelle demande de crédit</button>' : ''}
    <button class="btn alt" data-a="simcomp">Simulateur multi-scénarios</button>
  </div>
  ${list.map(p => pretRowHtml(p, db)).join('') || empty('Aucun dossier de crédit')}`;
}

export function renderLoanDetailView(id, db, role) {
  const p = db.prets.find(x => x.id === id);
  if (!p) return empty('Prêt introuvable');
  const cl = db.clients.find(x => x.id === p.client_id);
  const tp = db.types_pret.find(x => x.id === p.type_pret_id);
  const echs = db.echeances.filter(e => e.pret_id === id).sort((a, b) => a.numero_echeance - b.numero_echeance);
  const pays = db.paiements_pret.filter(x => x.pret_id === id).sort((a, b) => String(b.date_paiement || '').localeCompare(String(a.date_paiement || '')));
  const gars = db.garanties.filter(g => g.pret_id === id);
  const totalPaye = r2(pays.reduce((s, x) => s + (+x.montant || 0), 0));
  const capPaid = r2(pays.reduce((s, x) => s + (+x.capital_rembourse || 0), 0));
  const capRestant = r2(Math.max(0, (+p.montant || 0) - capPaid));

  // Analyse historique du client
  const prevLoans = db.prets.filter(x => x.client_id === p.client_id && x.id !== p.id);
  const prevPaid = prevLoans.filter(x => x.statut === 'REMBOURSE').length;
  const prevLate = prevLoans.filter(x => x.statut === 'RETARD').length;

  // Capacité de remboursement si revenus/charges saisis
  let capRatioHtml = '';
  if (p.revenus_mensuels > 0) {
    const netDisp = r2((+p.revenus_mensuels || 0) - (+p.charges_mensuelles || 0));
    const ratio = netDisp > 0 ? Math.round((+p.mensualite / netDisp) * 100) : 999;
    capRatioHtml = `<div class="alert ${ratio > 45 ? 'warning' : 'success'}">
      <b>Analyse de capacité de remboursement :</b> Revenus ${money(p.revenus_mensuels)} − Charges ${money(p.charges_mensuelles || 0)} = Net ${money(netDisp)} · Mensualité = <b>${ratio} %</b> du revenu disponible.
    </div>`;
  }

  let actions = '';
  if (p.statut === 'DEMANDE') {
    actions = hasPermission(role, 'pret.approve')
      ? `<button class="btn green" data-a="apret" data-id="${esc(id)}">Approuver & décaisser</button><button class="btn del" data-a="rpret" data-id="${esc(id)}">Rejeter</button>`
      : `<small>En attente de validation par l'administrateur de l'entreprise.</small>`;
  } else if (['EN_COURS', 'RETARD'].includes(p.statut)) {
    actions = `<button class="btn green" data-a="ppay" data-id="${esc(id)}">+ Enregistrer un paiement</button>
      <button class="btn alt" data-a="earlypay" data-id="${esc(id)}">Calcul remboursement anticipé</button>`;
  }

  return `<div class="card">
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap">
      <div>
        <h2 style="margin:0">${esc(p.numero_pret || '')} ${statutBadge(p.statut)}</h2>
        <small>${esc(cl ? cl.nom_complet : '?')} · ${esc(tp ? tp.nom : '?')} · ${p.taux_interet_mensuel}%/mois · ${p.duree_mois} mois</small>
      </div>
      <div class="acts" style="margin:0">${actions}</div>
    </div>

    ${p.statut === 'REJETE' && p.motif_rejet ? `<div class="alert danger" style="margin-top:10px">Motif du rejet : ${esc(p.motif_rejet)}</div>` : ''}
    ${capRatioHtml}

    <div class="kpi">
      <div class="card"><small>Montant accordé</small><b class="n">${money(p.montant)}</b></div>
      <div class="card"><small>Intérêt total</small><b class="n">${money(p.montant_interet)}</b></div>
      <div class="card"><small>Total dû</small><b class="n">${money(p.montant_total)}</b></div>
      <div class="card"><small>Mensualité</small><b class="n">${money(p.mensualite)}</b></div>
      <div class="card"><small>Frais dossier</small><b class="n">${money(p.frais_dossier)}</b></div>
      <div class="card"><small>Déjà payé</small><b class="n green">${money(totalPaye)}</b></div>
      <div class="card"><small>Capital restant</small><b class="n">${money(capRestant)}</b></div>
      <div class="card"><small>Solde total restant</small><b class="n red">${money(p.solde_restant)}</b></div>
    </div>

    <small>Historique client : ${prevLoans.length} autre(s) prêt(s) (${prevPaid} remboursé(s), ${prevLate} en retard) ${p.motif_credit ? '· Motif : ' + esc(p.motif_credit) : ''}</small>
  </div>

  <div class="card">
    <h3 style="margin-top:0">${ico('doc', 16)} Centre documentaire du crédit (8 modèles A–H)</h3>
    <div class="acts">
      ${[
        ['dossier', 'A. Dossier demande'],
        ['contrat', 'B. Contrat de prêt'],
        ['amortissement', 'C. Tableau d\'amortissement'],
        ['decaissement', 'D. Attest. décaissement'],
        ['recu_remboursement', 'E. Dernier reçu paiement'],
        ['fin_pret', 'F. Attest. remboursement intégral'],
        ['situation_credit', 'G. État de situation'],
        ['avis_echeance', 'H. Avis d\'échéance'],
      ].map(([k, lbl]) => `<button type="button" class="btn sm alt" data-a="ldoc" data-id="${esc(id)}" data-kind="${k}">${lbl}</button>`).join('')}
    </div>
  </div>

  <h2>Garanties liées (${gars.length})</h2>
  <div class="card">
    ${gars.map(g => `<div class="row"><div><b>${esc(g.type)}</b><small>${esc(g.description || '—')}</small></div><div class="amt green">${money(g.valeur)}</div></div>`).join('') || '<small>Aucune garantie enregistrée.</small>'}
    ${hasPermission(role, 'garantie.write') ? `<div class="acts" style="margin-bottom:0"><button type="button" class="btn sm alt" data-a="addgar" data-id="${esc(id)}">+ Ajouter une garantie</button></div>` : ''}
  </div>

  <h2>Échéancier (${echs.length})</h2>
  <div class="card">
    ${echs.map(e => `<div class="echeance">
      <span>#${e.numero_echeance} — ${fd(e.date_echeance)}</span>
      <span class="amt">${money(e.montant_echeance)}</span>
      <span class="statut ${e.statut}">${e.statut}</span>
    </div>`).join('') || empty('Aucune échéance')}
  </div>

  <h2>Paiements effectués (${pays.length})</h2>
  ${pays.map(x => `<div class="row"><div><b>${fd(x.date_paiement)}</b><small>Capital ${money(x.capital_rembourse)} · Intérêt ${money(x.interet_paye)} ${x.description ? '· ' + esc(x.description) : ''}</small></div><div class="amt green">${money(x.montant)}</div></div>`).join('') || empty('Aucun paiement')}`;
}

export function renderEcheancesView(db) {
  const td = today();
  const list = db.echeances.filter(e => ['EN_ATTENTE', 'RETARD'].includes(e.statut))
    .sort((a, b) => String(a.date_echeance).localeCompare(String(b.date_echeance)));
  const enRetard = list.filter(e => e.date_echeance < td);
  const aujourdhui = list.filter(e => e.date_echeance === td);
  const lim = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
  const proches = list.filter(e => e.date_echeance > td && e.date_echeance <= lim);
  const row = e => {
    const p = db.prets.find(x => x.id === e.pret_id);
    const cl = p ? db.clients.find(c => c.id === p.client_id) : null;
    const jr = daysLate(e);
    return `<a class="row" href="#/pret/${esc(e.pret_id)}"><div><b>${esc(cl ? cl.nom_complet : '?')}</b><small>${esc(p ? p.numero_pret : '?')} · Échéance #${e.numero_echeance} · ${fd(e.date_echeance)}</small></div><div class="amt ${jr > 0 ? 'red' : ''}">${money(e.montant_echeance)}<small>${jr > 0 ? jr + ' j de retard' : jr === 0 ? 'Aujourd\'hui' : ''}</small></div></a>`;
  };
  return `<h2>En retard (${enRetard.length})</h2>${enRetard.map(row).join('') || empty('Aucune échéance en retard')}
    <h2>Échéances du jour (${aujourdhui.length})</h2>${aujourdhui.map(row).join('') || empty('Aucune échéance aujourd\'hui')}
    <h2>7 prochains jours (${proches.length})</h2>${proches.map(row).join('') || empty('Aucune échéance proche')}
    <h2>Toutes les échéances à venir (${list.length})</h2>${list.slice(0, 50).map(row).join('') || empty('Aucune échéance')}`;
}
