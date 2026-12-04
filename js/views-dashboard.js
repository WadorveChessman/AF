import { renderDashboardCharts } from './charts.js';
import { computeGlobalStats, hasPermission, T3 } from './finance.js';
import { daysLate, empty, esc, fd, ico, iso, logoHtml, money, statutBadge, today } from './utils.js';

export function renderLoginView(offlineSnapshot) {
  return `<div class="auth-wrap"><div class="auth">
    <div class="auth-brand">
      <img src="./icon.svg" alt="AYIFIN" style="width:48px;height:48px;border-radius:12px">
      <div><h1>AYIFIN 8.0</h1><p>Ayiti Finans — Microfinance institutionnelle</p></div>
    </div>
    <form id="flogin" class="form">
      <label>Email<input name="email" type="email" required autocomplete="username" placeholder="nom@institution.ht"></label>
      <label>Mot de passe<input name="pw" type="password" required autocomplete="current-password"></label>
      <button class="btn big" type="submit">Se connecter</button>
      <button class="link" type="button" data-a="forgot">Mot de passe oublié ?</button>
    </form>
    ${offlineSnapshot && !navigator.onLine ? `<div class="alert warning" style="margin-top:14px">
      <b>Mode hors ligne disponible</b><br>
      Dernière session enregistrée : ${esc(offlineSnapshot.user?.nom_complet || offlineSnapshot.user?.email || '')} (${esc(offlineSnapshot.entreprise?.nom || 'AYIFIN')}).
      <div class="acts" style="margin-top:8px"><button type="button" class="btn sm" data-a="offlineboot">Ouvrir en consultation hors ligne</button></div>
    </div>` : ''}
    <small style="margin-top:18px;text-align:center">Accès sécurisé multi-entreprise · ING. Worvensky-Wadson PIERRE</small>
  </div></div>`;
}

export function renderBlockedView(blocked) {
  return `<div class="auth-wrap"><div class="auth">
    <div class="auth-brand">
      <img src="./icon.svg" alt="AYIFIN" style="width:48px;height:48px;border-radius:12px">
      <div><h1>AYIFIN 8.0</h1><p>Accès restreint</p></div>
    </div>
    <div class="alert danger"><b>${esc(blocked.t)}</b><br>${esc(blocked.m)}</div>
    <button class="btn big" data-a="logout">Se déconnecter</button>
  </div></div>`;
}

export const entRowHtml = e => {
  const exp = e.date_contrat_fin && e.date_contrat_fin < today();
  return `<a class="row" href="#/entreprise/${esc(e.id)}"><div class="who">${logoHtml(e, 42)}<div><b>${esc(e.nom)}</b>${statutBadge(e.actif ? 'ACTIF' : 'SUSPENDU')}${exp ? statutBadge('EXPIRE') : ''}<small>${e.nb_users_actifs}/${e.max_users} utilisateurs · ${e.nb_clients} clients · ${e.nb_prets} prêts actifs</small></div></div><div class="amt">${money(e.epargne)}<small>épargne</small></div></a>`;
};

export const pretRowHtml = (p, db) => {
  const cl = db.clients.find(c => c.id === p.client_id);
  return `<a class="row" href="#/pret/${esc(p.id)}"><div><b>${esc(p.numero_pret || '')}</b>${statutBadge(p.statut)}<small>${esc(cl ? cl.nom_complet : '?')} · ${fd(p.date_debut)} → ${fd(p.date_fin)}</small></div><div class="amt">${money(p.montant)}<small>reste ${money(p.solde_restant)}</small></div></a>`;
};

function renderSaDash(SA) {
  const E = SA.entreprises || [];
  const n = k => E.reduce((s, e) => s + (+e[k] || 0), 0);
  const lim = iso(new Date(Date.now() + 30 * 864e5));
  const al = E.filter(e => e.date_contrat_fin && e.date_contrat_fin <= lim).map(e => {
    const exp = e.date_contrat_fin < today();
    const jours = Math.ceil((new Date(e.date_contrat_fin) - new Date(today())) / 864e5);
    return `<a class="alert ${exp ? 'danger' : 'warning'}" style="display:block" href="#/entreprise/${esc(e.id)}"><b>${esc(e.nom)}</b> — contrat ${exp ? 'expiré le' : 'expire le'} ${fd(e.date_contrat_fin)} ${!exp ? `(J-${jours})` : ''}</a>`;
  }).join('');
  return `<div class="grid">
    <div class="card hero-kpi"><small>Entreprises</small><b class="n">${E.length}</b></div>
    <div class="card"><small>Actives</small><b class="n green">${E.filter(e => e.actif).length}</b></div>
    <div class="card"><small>Suspendues</small><b class="n red">${E.filter(e => !e.actif).length}</b></div>
    <div class="card"><small>Utilisateurs</small><b class="n">${n('nb_users')}</b></div>
    <div class="card"><small>Clients globaux</small><b class="n">${n('nb_clients')}</b></div>
    <div class="card"><small>Comptes</small><b class="n">${n('nb_comptes')}</b></div>
    <div class="card"><small>Épargne totale</small><b class="n green">${money(n('epargne'))}</b></div>
    <div class="card"><small>Encours prêts</small><b class="n red">${money(n('encours'))}</b></div>
  </div>
  ${al ? `<h2>Contrats à surveiller</h2>${al}` : ''}
  <div class="acts">
    <button class="btn" data-a="entnew">+ Nouvelle entreprise</button>
    <button class="btn alt" data-a="contratsalertes">Alertes contrats</button>
    <button class="btn alt" data-a="suspendexpired">Suspendre les expirés</button>
  </div>
  <h2>Entreprises (${E.length})</h2>${E.map(entRowHtml).join('') || empty('Aucune entreprise. Créez la première.')}`;
}

export function renderDashboardView(db, SA, role, F) {
  if (role === 'SUPERADMIN') return renderSaDash(SA);

  const td = today();
  const s = computeGlobalStats(db, td, F.dStart || '', F.dEnd || '');
  const pend = role === 'ADMIN' ? db.prets.filter(p => p.statut === 'DEMANDE') : [];
  const alertes = db.echeances
    .filter(e => ['EN_ATTENTE', 'RETARD'].includes(e.statut) && e.date_echeance < td)
    .sort((a, b) => a.date_echeance.localeCompare(b.date_echeance))
    .slice(0, 5)
    .map(e => {
      const p = db.prets.find(x => x.id === e.pret_id);
      const cl = p ? db.clients.find(c => c.id === p.client_id) : null;
      const jr = daysLate(e);
      return `<a class="alert ${jr > 30 ? 'danger' : 'warning'}" style="display:block" href="#/pret/${esc(e.pret_id)}"><b>${esc(cl ? cl.nom_complet : '?')}</b> — Échéance #${e.numero_echeance} en retard de ${jr} jour(s) (${money(e.montant_echeance)})</a>`;
    }).join('');

  const kpi = (lbl, val, cls = '') => `<div class="card"><small>${lbl}</small><b class="n ${cls}">${val}</b></div>`;

  return `
  <div class="card" style="padding:10px 14px">
    <div class="bar" style="margin-bottom:0">
      <span style="font-size:0.84rem;font-weight:700;color:var(--mu)">Période :</span>
      <select data-f="dPreset" style="max-width:190px">
        <option value="all" ${(!F.dPreset || F.dPreset === 'all') ? 'selected' : ''}>Tout l'historique</option>
        <option value="today" ${F.dPreset === 'today' ? 'selected' : ''}>Aujourd'hui</option>
        <option value="month" ${F.dPreset === 'month' ? 'selected' : ''}>Ce mois</option>
        <option value="year" ${F.dPreset === 'year' ? 'selected' : ''}>Cette année</option>
        <option value="custom" ${F.dPreset === 'custom' ? 'selected' : ''}>Personnalisée</option>
      </select>
      <input type="date" data-f="dStart" value="${esc(F.dStart || '')}" style="max-width:165px" title="Date début">
      <input type="date" data-f="dEnd" value="${esc(F.dEnd || '')}" style="max-width:165px" title="Date fin">
    </div>
  </div>

  <div class="grid">
    <div class="card hero-kpi"><small>Solde de caisse</small><b class="n">${money(s.caisse)}</b></div>
    ${kpi('Total de l\'épargne', money(s.solde_total), 'green')}
    ${kpi('Capital restant à récupérer', money(s.capital_restant), 'red')}
    ${kpi('Portefeuille à risque (PAR)', s.par + ' %', s.par > 5 ? 'red' : 'green')}

    ${kpi('Clients', s.clients)}
    ${kpi('Comptes actifs / total', `${s.comptes_actifs} / ${s.comptes}`)}
    ${kpi('Dépôts du jour', money(s.depots_jour), 'green')}
    ${kpi('Retraits du jour', money(s.retraits_jour), 'red')}

    ${kpi('Prêts en cours', s.prets_actifs, 'blue')}
    ${kpi('Prêts remboursés', s.prets_rembourses, 'green')}
    ${kpi('Demandes en attente', s.demandes, 'or')}
    ${kpi('Crédits décaissés', money(s.decaissements_total))}

    ${kpi('Intérêts perçus', money(s.interets_gagnes), 'green')}
    ${kpi('Frais collectés', money(s.frais_percus), 'green')}
    ${kpi('Échéances du jour / en retard', `${s.echeances_jour} / ${s.alertes}`, s.alertes > 0 ? 'red' : '')}
    ${kpi('Utilisateurs actifs', s.users_actifs)}
  </div>

  ${T3.includes(role) ? `<div class="acts">
    ${hasPermission(role, 'client.create') ? '<button type="button" class="btn" data-a="cform">+ Nouveau client</button>' : ''}
    ${hasPermission(role, 'compte.open') ? '<button type="button" class="btn alt" data-a="ccompte">+ Ouvrir compte</button>' : ''}
    <a class="btn alt" href="#/operations">+ Opération caisse</a>
    ${hasPermission(role, 'pret.create') ? '<button type="button" class="btn alt" data-a="cpret">+ Demande crédit</button>' : ''}
    <a class="btn alt" href="#/rapports">${ico('chart', 16)} Centre de rapports</a>
  </div>` : ''}

  ${pend.length ? `<h2>Demandes de crédit à approuver (${pend.length})</h2>${pend.slice(0, 5).map(p => pretRowHtml(p, db)).join('')}` : ''}
  ${alertes ? `<h2>Alertes d'échéances en retard</h2>${alertes}` : ''}

  <h2>Analytique financière en temps réel</h2>
  ${renderDashboardCharts(db, F.dEnd || td)}

  <h2>Derniers dossiers de crédit</h2>
  ${[...db.prets].sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || ''))).slice(0, 5).map(p => pretRowHtml(p, db)).join('') || empty('Aucun prêt enregistré')}`;
}
