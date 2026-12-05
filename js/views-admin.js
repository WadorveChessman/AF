import { ROLE_LBL } from './finance.js';
import { avatarHtml, empty, esc, fd, fdt, logoHtml, money, statutBadge, THEME_KEY, today } from './utils.js';
import { entRowHtml } from './views-dashboard.js';

export function renderNotificationsView(db, syncState) {
  const td = today();
  const lateCount = db.echeances.filter(e => e.statut !== 'PAYE' && e.date_echeance < td).length;
  const dueTodayCount = db.echeances.filter(e => e.statut !== 'PAYE' && e.date_echeance === td).length;
  const syncErrs = (syncState?.outbox || []).filter(x => x.status === 'ERROR' || x.status === 'CONFLICT');

  const list = [...db.notifications].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  const un = list.filter(n => !n.lu).length;

  return `
  ${lateCount ? `<div class="alert danger"><b>Alerte automatique :</b> ${lateCount} échéance(s) en retard détectée(s). <a href="#/echeances" style="text-decoration:underline">Voir les échéances</a></div>` : ''}
  ${dueTodayCount ? `<div class="alert warning"><b>Rappel du jour :</b> ${dueTodayCount} échéance(s) arrivent à terme aujourd'hui.</div>` : ''}
  ${syncErrs.length ? `<div class="alert danger"><b>Synchronisation :</b> ${syncErrs.length} opération(s) hors ligne en erreur ou conflit. <a href="#/settings" style="text-decoration:underline">Gérer la file</a></div>` : ''}
  <div class="bar">
    <b style="flex:1">${un} notification(s) non lue(s)</b>
    ${un ? '<button class="btn sm alt" data-a="nreadall">Tout marquer comme lu</button>' : ''}
  </div>`
  + (list.map(n => `<div class="row notif ${n.lu ? '' : 'unread'}">
      <div><b>${esc(n.auteur_nom || 'Système')}</b><small style="color:var(--tx)">${esc(n.message)}</small><small>${fdt(n.created_at)}</small></div>
      ${n.lu ? '' : `<button class="btn sm alt" data-a="nread" data-id="${esc(n.id)}">Lu</button>`}
    </div>`).join('') || empty('Aucune notification enregistrée'));
}

export const userRowHtml = (u, showEnt, SA, currentUid) => {
  const ent = showEnt ? SA.entreprises.find(x => x.id === u.entreprise_id) : null;
  const me = u.id === currentUid;
  const secLink = showEnt ? `<a class="btn sm alt" href="#/authsec/user/${esc(u.id)}">Sécurité Auth</a>` : '';
  const manageBtns = me || u.role === 'SUPERADMIN' ? '' : `<button class="btn sm alt" data-a="uedit" data-id="${esc(u.id)}">Modifier</button><button class="btn sm ${u.actif ? 'del' : ''}" data-a="utoggle" data-id="${esc(u.id)}">${u.actif ? 'Désactiver' : 'Activer'}</button>`;
  return `<div class="row wrap"><div class="who">${avatarHtml(u)}<div><b>${esc(u.nom_complet || u.username)}</b>${me ? '<span class="badge blue">VOUS</span>' : ''}<span class="badge">${esc(ROLE_LBL[u.role] || u.role)}</span>${statutBadge(u.actif ? 'ACTIF' : 'SUSPENDU')}<small>${esc(u.email || u.username)}${ent ? ' · ' + esc(ent.nom) : ''}${u.telephone ? ' · ' + esc(u.telephone) : ''}</small></div></div>
  ${(secLink || manageBtns) ? `<div class="acts" style="margin:0">${secLink}${manageBtns}</div>` : ''}</div>`;
};

export function renderUsersView(db, SA, role, F) {
  const isSA = role === 'SUPERADMIN';
  const q = (F.uq || '').toLowerCase();
  const list = (isSA ? SA.users : db.users)
    .filter(u => !q || [u.nom_complet, u.username, u.email].some(v => String(v || '').toLowerCase().includes(q)));

  const head = role === 'ADMIN'
    ? `<div class="bar"><b style="flex:1">${db.users.filter(u => u.actif).length} / ${db.entreprise.max_users} utilisateurs actifs</b><button class="btn" data-a="unew" data-id="${esc(db.entreprise.id)}">+ Nouvel utilisateur</button></div>`
    : `<div class="bar"><input data-f="uq" placeholder="Rechercher un utilisateur…" value="${esc(F.uq || '')}"></div>`;

  return head + `<div id="ulist">${list.map(u => userRowHtml(u, isSA, SA, db.user.id)).join('') || empty('Aucun utilisateur')}</div>`;
}

export function renderJournalView(db, SA, role) {
  const isSA = role === 'SUPERADMIN';
  const src = isSA ? SA.audit : db.audit;
  return `<small style="margin-bottom:10px">Les 300 dernières actions tracées dans le journal d'audit</small>`
    + (src.map(a => {
      const ent = isSA ? SA.entreprises.find(x => x.id === a.entreprise_id) : null;
      return `<div class="row"><div><b>${esc(a.username || 'Système')}</b>${ent ? `<span class="badge">${esc(ent.nom)}</span>` : ''}<small style="color:var(--tx)">${esc(a.details || a.action)}</small><small>${fdt(a.created_at)}</small></div></div>`;
    }).join('') || empty('Journal vide'));
}

export function renderSettingsView(db, role, syncState, pwaState) {
  const u = db.user;
  const e = db.entreprise;
  const isAdmin = role === 'ADMIN';
  const outbox = syncState?.outbox || [];
  const pending = outbox.filter(x => x.status === 'PENDING').length;
  const confirmed = outbox.filter(x => x.status === 'CONFIRMED').length;
  const errors = outbox.filter(x => x.status === 'ERROR' || x.status === 'CONFLICT').length;

  const pwaCard = !pwaState.isInstalled && (pwaState.deferredPrompt || pwaState.isIOS)
    ? `<div class="card">
        <h3 style="margin-top:0">Installer AYIFIN 8.0 sur cet appareil (PWA)</h3>
        <small style="margin-bottom:10px">Permet de lancer l'application depuis le bureau ou l'écran d'accueil, même hors connexion.</small>
        <button type="button" class="btn" data-a="pwainstall">${pwaState.isIOS ? 'Instructions d\'installation iOS' : 'Installer l\'application AYIFIN'}</button>
      </div>`
    : '';

  const syncCard = e ? `<div class="card">
    <h3 style="margin-top:0">Mode hors ligne & Synchronisation IndexedDB</h3>
    <div class="kpi">
      <div class="card"><small>État réseau</small><b class="n">${esc(syncState.status)}</b></div>
      <div class="card"><small>En attente</small><b class="n or">${pending}</b></div>
      <div class="card"><small>Confirmées</small><b class="n green">${confirmed}</b></div>
      <div class="card"><small>Erreurs / Conflits</small><b class="n red">${errors}</b></div>
    </div>
    <small>Dernière synchronisation : ${syncState.lastSyncAt ? fdt(syncState.lastSyncAt) : 'Jamais'} · Espace isolé : ${esc(e.nom)} (${esc(u.username)})</small>
    <div class="acts">
      <button type="button" class="btn sm" data-a="syncnow" ${!syncState.online ? 'disabled' : ''}>Synchroniser maintenant</button>
      <button type="button" class="btn sm alt" data-a="clearlocal">Vider le cache local (appareil partagé)</button>
    </div>
    ${outbox.filter(x => x.status !== 'CONFIRMED').map(op => `<div class="row wrap">
      <div><b>${esc(op.summary)}</b>${statutBadge(op.status === 'CONFLICT' ? 'CONFLIT' : op.status)}<small>${esc(op.local_time)} · Tentatives : ${op.attempts} ${op.last_error ? '· ' + esc(op.last_error) : ''}</small></div>
      <div class="acts" style="margin:0">
        <button type="button" class="btn sm alt" data-a="syncretry" data-id="${esc(op.uuid)}">Réessayer</button>
        <button type="button" class="btn sm del" data-a="syncdiscard" data-id="${esc(op.uuid)}">Annuler</button>
      </div>
    </div>`).join('')}
  </div>` : '';

  const entCard = e ? `<div class="card">
    <div class="who">${logoHtml(e, 52)}<div><b>${esc(e.nom)}</b><small>${esc(e.slogan || '')}</small></div></div>
    <small>${esc(e.adresse || '')} ${e.telephone ? '· ' + esc(e.telephone) : ''}</small>
    <small>Plan ${esc(e.plan)} · Devise ${esc(e.devise)} · Couleur ${esc(e.couleur || '#0b2559')} · Contrat jusqu'au ${e.date_contrat_fin ? fd(e.date_contrat_fin) : 'illimité'}</small>
    ${isAdmin ? '<div class="acts"><button class="btn" data-a="cent">Configurer l\'institution & modèles de documents</button></div>' : ''}
  </div>` : '';

  const prodCard = isAdmin ? `<h2>Produits d'épargne</h2>
    ${db.types_compte.map(t => `<div class="row"><div><b>${esc(t.nom)}</b>${statutBadge(t.actif ? 'ACTIF' : 'SUSPENDU')}<small>Taux ${t.taux}% · Dépôt min ${money(t.depot_min)} · Frais ouv. ${money(t.frais_ouv)} · Mens. ${money(t.frais_mens)}</small></div><button class="btn sm alt" data-a="tcform" data-id="${t.id}">Modifier</button></div>`).join('') || empty('Aucun')}
    <div class="acts"><button class="btn" data-a="tcform">+ Type de compte</button></div>
    <h2>Produits de crédit</h2>
    ${db.types_pret.map(t => `<div class="row"><div><b>${esc(t.nom)}</b>${statutBadge(t.actif ? 'ACTIF' : 'SUSPENDU')}<small>${t.taux_mensuel}%/mois · ${t.duree_max} mois max · ${money(t.montant_min)}–${money(t.montant_max)} · dossier ${money(t.frais)}</small></div><button class="btn sm alt" data-a="tpform" data-id="${t.id}">Modifier</button></div>`).join('') || empty('Aucun')}
    <div class="acts"><button class="btn" data-a="tpform">+ Type de prêt</button></div>
    <h2>Agences / Points de service (${(db.agences || []).length})</h2>
    <div class="card">
      ${(db.agences || []).map(a => `<div class="row"><div><b>${esc(a.nom)}</b><small>${esc(a.adresse || '')} ${a.telephone ? '· ' + esc(a.telephone) : ''}</small></div>${statutBadge(a.actif !== false ? 'ACTIF' : 'SUSPENDU')}</div>`).join('') || '<small>Mono-agence par défaut (multi-agences activable via migrations/005_offline_idempotency_and_agences.sql).</small>'}
      <div class="acts" style="margin-bottom:0"><button class="btn sm alt" data-a="addagence">+ Ajouter une agence</button></div>
    </div>` : '';

  return `<div class="card">
    <div class="who">${avatarHtml(u, 52)}<div><b>${esc(u.nom_complet || u.username)}</b><span class="badge">${esc(ROLE_LBL[u.role] || u.role)}</span><small>${esc(u.email || u.username)}</small></div></div>
    <div class="acts">
      <button class="btn" data-a="profil">Mon profil</button>
      <button class="btn alt" data-a="chpw">Changer le mot de passe</button>
      <button class="btn del" data-a="logout">Se déconnecter</button>
    </div>
  </div>
  ${pwaCard}
  ${syncCard}
  ${entCard}
  <div class="card form">
    <label>Thème d'affichage<select data-f="theme">${[['auto', 'Automatique'], ['light', 'Clair'], ['dark', 'Sombre']].map(([v, l]) => `<option value="${v}" ${(localStorage.getItem(THEME_KEY) || 'auto') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <div class="acts" style="margin:0"><button type="button" class="btn sm alt" data-a="runqa">Exécuter l'auto-test financier & permissions</button></div>
  </div>
  ${prodCard}
  <small style="text-align:center;margin-top:20px">AYIFIN 8.0 — Ayiti Finans · ING. Worvensky-Wadson PIERRE</small>`;
}

export function renderEnterprisesView(SA, F) {
  const q = (F.q || '').toLowerCase();
  const rows = SA.entreprises.filter(e => !q || String(e.nom || '').toLowerCase().includes(q)).map(entRowHtml).join('') || empty('Aucune entreprise');
  return `<div class="bar"><input id="eq" data-f="q" placeholder="Rechercher une entreprise…" value="${esc(F.q || '')}"><button class="btn" data-a="entnew">+ Entreprise</button></div><div id="elist">${rows}</div>`;
}

export function renderEnterpriseDetailView(id, SA, currentUid) {
  const e = SA.entreprises.find(x => x.id === id);
  if (!e) return empty('Entreprise introuvable');
  const us = SA.users.filter(u => u.entreprise_id === id);
  const exp = e.date_contrat_fin && e.date_contrat_fin < today();
  let joursHtml = '';
  if (e.date_contrat_fin) {
    const jours = Math.ceil((new Date(e.date_contrat_fin) - new Date(today())) / 864e5);
    const cls = jours < 0 || jours <= 7 ? 'danger' : jours <= 15 ? 'warning' : '';
    joursHtml = `<div class="alert ${cls}">Contrat : ${jours < 0 ? 'EXPIRÉ depuis ' + Math.abs(jours) + ' j' : jours + ' jour(s) restant(s)'}</div>`;
  }
  return `<div class="card"><div class="who">${logoHtml(e, 52)}<div><h2 style="margin:0">${esc(e.nom)}</h2>${statutBadge(e.actif ? 'ACTIF' : 'SUSPENDU')}${exp ? statutBadge('EXPIRE') : ''}<small>${esc(e.slogan || '')}</small></div></div>
    <small>${esc(e.adresse || '')} · ${esc(e.telephone || '')} · ${esc(e.email || '')}</small>
    <small>Plan ${esc(e.plan)} · Devise ${esc(e.devise)} · Contrat : ${fd(e.date_contrat_debut)} → ${e.date_contrat_fin ? fd(e.date_contrat_fin) : 'illimité'}</small>
    ${e.prix_contrat ? `<small>Prix : ${money(e.prix_contrat)} · Durée : ${e.duree_mois} mois</small>` : ''}
    ${joursHtml}
    ${e.notes ? `<small>Notes : ${esc(e.notes)}</small>` : ''}
    <div class="kpi"><div class="card"><small>Clients</small><b class="n">${e.nb_clients}</b></div><div class="card"><small>Comptes</small><b class="n">${e.nb_comptes}</b></div><div class="card"><small>Épargne</small><b class="n green">${money(e.epargne)}</b></div><div class="card"><small>Encours</small><b class="n red">${money(e.encours)}</b></div></div>
    <div class="acts">
      <button class="btn" data-a="entedit" data-id="${esc(id)}">Modifier</button>
      <button class="btn alt" data-a="entplan" data-id="${esc(id)}">Plan / Renouveler</button>
      <button class="btn ${e.actif ? 'del' : ''}" data-a="enttoggle" data-id="${esc(id)}">${e.actif ? 'Suspendre l\'accès' : 'Réactiver l\'accès'}</button>
      <button class="btn del" data-a="entdelete" data-id="${esc(id)}">Supprimer définitivement</button>
    </div></div>
  <h2>Historique contrats</h2>
  <div class="acts"><button class="btn alt" data-a="enthisto" data-id="${esc(id)}">Voir l'historique</button></div>
  <h2>Utilisateurs (${e.nb_users_actifs}/${e.max_users})</h2>
  <div class="acts"><button class="btn" data-a="unew" data-id="${esc(id)}">+ Utilisateur</button></div>
  ${us.map(u => userRowHtml(u, false, SA, currentUid)).join('') || empty('Aucun utilisateur')}`;
}
