import { formatEmergencyRelation, getEmergencyContactInfo } from './clients-validation.js';
import { hasPermission, r2 } from './finance.js';
import { empty, esc, fd, ico, money, statutBadge, today } from './utils.js';
import { pretRowHtml } from './views-dashboard.js';

const SEXE_LBL = { M: 'Masculin', F: 'Féminin', O: 'Autre', N: 'Non précisé' };

export function renderClientsList(db, F) {
  const q = (F.q || '').trim().toLowerCase();
  const stFilter = F.cstatut || 'Tous';

  const list = db.clients.filter(c => {
    const st = c.statut || 'ACTIF';
    if (stFilter !== 'Tous' && st !== stFilter) return false;
    if (!q) return true;
    const comptes = db.comptes.filter(x => x.client_id === c.id);
    const prets = db.prets.filter(x => x.client_id === c.id);
    const urg = getEmergencyContactInfo(c);
    return [
      c.nom_complet, c.nif_cin, c.telephone, c.numero_client, c.profession, c.ville, c.email, c.adresse,
      urg.nom, urg.telephone, urg.telephone_secondaire,
      ...comptes.map(x => x.numero_compte_interne),
      ...prets.map(x => x.numero_pret),
    ].some(v => String(v || '').toLowerCase().includes(q));
  }).sort((a, b) => String(a.nom_complet || '').localeCompare(String(b.nom_complet || '')));

  return list.map(c => {
    const cs = db.comptes.filter(x => x.client_id === c.id);
    const pr = db.prets.filter(x => x.client_id === c.id && ['EN_COURS', 'RETARD'].includes(x.statut));
    const solde = r2(cs.reduce((s, x) => s + (+x.solde || 0), 0));
    const urg = getEmergencyContactInfo(c);
    const urgTag = urg.isComplete
      ? ''
      : urg.hasData
        ? '<span class="badge or">Urgence incomplet</span>'
        : '<span class="badge or">Urgence à compléter</span>';
    return `<a class="row" href="#/client/${esc(c.id)}">
      <div>
        <b>${esc(c.nom_complet)}</b>
        ${statutBadge(c.statut || 'ACTIF')}
        ${c.numero_client ? `<span class="badge">${esc(c.numero_client)}</span>` : ''}
        ${c.is_local_offline ? '<span class="badge or">En attente synchro</span>' : ''}
        ${urgTag}
        <small>NIF/CIN : ${esc(c.nif_cin || '—')} · Tél : ${esc(c.telephone || '—')} ${c.profession ? '· ' + esc(c.profession) : ''}</small>
        ${urg.hasData ? `<small>Urgence : ${esc(urg.nom)}${urg.lien ? ' (' + esc(urg.lien) + ')' : ''}${urg.telephone ? ' · ' + esc(urg.telephone) : ''}</small>` : ''}
      </div>
      <div class="amt">
        <b class="green">${money(solde)}</b>
        <small>${cs.length} compte(s) · ${pr.length} prêt(s) actif(s)</small>
      </div>
    </a>`;
  }).join('') || empty('Aucun client trouvé');
}

export function renderClientsView(db, role, F) {
  const stFilter = F.cstatut || 'Tous';
  return `<div class="bar">
    <input id="q" data-f="q" placeholder="Rechercher par nom, téléphone, NIF/CIN, code, contact d'urgence, compte ou prêt…" value="${esc(F.q || '')}">
    <select data-f="cstatut" style="max-width:170px">
      ${['Tous', 'ACTIF', 'INACTIF', 'SUSPENDU'].map(s => `<option value="${s}" ${stFilter === s ? 'selected' : ''}>Statut : ${s}</option>`).join('')}
    </select>
    ${hasPermission(role, 'client.create') ? '<button class="btn" data-a="cform">+ Nouveau client</button>' : ''}
  </div>
  <div id="clist">${renderClientsList(db, F)}</div>`;
}

export function renderClientDetailView(id, db, role) {
  const c = db.clients.find(x => x.id === id);
  if (!c) return empty('Client introuvable');

  const td = today();
  const urg = getEmergencyContactInfo(c);
  const cs = db.comptes.filter(x => x.client_id === id);
  const prets = db.prets.filter(p => p.client_id === id);
  const compteIds = new Set(cs.map(x => x.id));
  const pretIds = new Set(prets.map(x => x.id));

  const depots = db.depots.filter(d => compteIds.has(d.compte_id))
    .sort((a, b) => String(b.date_operation || b.created_at || '').localeCompare(String(a.date_operation || a.created_at || '')));
  const retraits = db.retraits.filter(r => compteIds.has(r.compte_id))
    .sort((a, b) => String(b.date_operation || b.created_at || '').localeCompare(String(a.date_operation || a.created_at || '')));
  const echeances = db.echeances.filter(e => pretIds.has(e.pret_id))
    .sort((a, b) => String(a.date_echeance || '').localeCompare(String(b.date_echeance || '')));
  const echsEnRetard = echeances.filter(e => e.statut !== 'PAYE' && e.date_echeance && e.date_echeance < td);
  const echsProchaines = echeances.filter(e => e.statut !== 'PAYE' && e.date_echeance && e.date_echeance >= td);
  const paiements = db.paiements_pret.filter(p => pretIds.has(p.pret_id))
    .sort((a, b) => String(b.date_paiement || b.created_at || '').localeCompare(String(a.date_paiement || a.created_at || '')));
  const gars = db.garanties.filter(g => pretIds.has(g.pret_id));
  const docs = (db.client_documents || []).filter(d => d.client_id === id);

  const totalEp = r2(cs.reduce((s, x) => s + (+x.solde || 0), 0));
  const pretsActifs = prets.filter(p => ['EN_COURS', 'RETARD'].includes(p.statut));
  const totalEncours = r2(pretsActifs.reduce((s, p) => s + (+p.solde_restant || 0), 0));
  const clientCode = c.numero_client || c.id.slice(0, 8).toUpperCase();

  return `
  <div class="card">
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap">
      <div>
        <h2 style="margin:0">${esc(c.nom_complet)} ${statutBadge(c.statut || 'ACTIF')}</h2>
        <small>Code client : <b>${esc(clientCode)}</b> · Inscrit le ${fd(c.created_at)}</small>
        ${c.is_local_offline ? '<div><span class="badge or">Créé/modifié hors ligne — en attente de synchronisation</span></div>' : ''}
      </div>
      <div class="acts" style="margin:0">
        ${hasPermission(role, 'client.update') ? `<button class="btn sm" data-a="cform" data-id="${esc(id)}">Modifier le dossier</button>` : ''}
        ${hasPermission(role, 'client.delete') ? `<button class="btn sm del" data-a="delc" data-id="${esc(id)}">Supprimer</button>` : ''}
      </div>
    </div>
    <div class="kpi">
      <div class="card"><small>Épargne totale</small><b class="n green">${money(totalEp)}</b></div>
      <div class="card"><small>Comptes ouverts</small><b class="n">${cs.length}</b></div>
      <div class="card"><small>Encours crédits (${pretsActifs.length} actif(s))</small><b class="n red">${money(totalEncours)}</b></div>
      <div class="card"><small>Échéances en retard</small><b class="n ${echsEnRetard.length ? 'red' : 'green'}">${echsEnRetard.length}</b></div>
    </div>
  </div>

  <!-- SECTION A : INFORMATIONS PERSONNELLES -->
  <section class="dossier-section" aria-label="Informations personnelles">
    <div class="dossier-section-head">
      <h3>A. Informations personnelles</h3>
      ${statutBadge(c.statut || 'ACTIF')}
    </div>
    <div class="info-grid">
      <div class="info-item"><small>Numéro / Code client</small><b>${esc(clientCode)}</b></div>
      <div class="info-item"><small>Nom complet</small><b>${esc(c.nom_complet)}</b></div>
      <div class="info-item"><small>Sexe</small><span>${esc(SEXE_LBL[c.sexe] || c.sexe || 'Non précisé')}</span></div>
      <div class="info-item"><small>Date de naissance</small><span>${c.date_naissance ? fd(c.date_naissance) : '—'}</span></div>
      <div class="info-item"><small>Pièce d'identité (NIF / CIN)</small><b>${esc(c.nif_cin || '—')}</b></div>
      <div class="info-item"><small>Téléphone personnel</small><b>${esc(c.telephone || '—')}</b></div>
      <div class="info-item"><small>Email</small><span>${esc(c.email || '—')}</span></div>
      <div class="info-item"><small>Adresse complète</small><span>${esc([c.adresse, c.ville].filter(Boolean).join(', ') || '—')}</span></div>
      <div class="info-item"><small>Profession / Employeur</small><span>${esc([c.profession, c.employeur].filter(Boolean).join(' · ') || '—')}</span></div>
      <div class="info-item"><small>Personne de référence</small><span>${esc(c.personne_reference || '—')}</span></div>
      <div class="info-item"><small>Date d'inscription</small><span>${fd(c.created_at) || '—'}</span></div>
      <div class="info-item"><small>Statut du dossier</small><span>${esc(c.statut || 'ACTIF')}</span></div>
    </div>
  </section>

  <!-- SECTION B : CONTACT D'URGENCE -->
  <section class="dossier-section" aria-label="Contact d'urgence">
    <div class="dossier-section-head">
      <h3>B. Contact d'urgence</h3>
      ${urg.isComplete
        ? '<span class="badge green">Renseigné</span>'
        : urg.hasData
          ? '<span class="badge or">À compléter</span>'
          : '<span class="badge or">Non renseigné</span>'}
    </div>
    ${urg.hasData ? `
      ${urg.isLegacyOnly ? '<div class="alert warning" style="margin-bottom:10px">Ancienne mention enregistrée avant structuration. Cliquez sur « Modifier le dossier » pour compléter le lien et le téléphone du contact d\'urgence.</div>' : ''}
      <div class="info-grid">
        <div class="info-item"><small>Nom complet du contact</small><b>${esc(urg.nom || '—')}</b></div>
        <div class="info-item"><small>Lien avec le client</small><span>${esc(formatEmergencyRelation(urg.lien))}</span></div>
        <div class="info-item"><small>Téléphone principal</small><b>${esc(urg.telephone || '—')}</b></div>
        <div class="info-item"><small>Téléphone secondaire</small><span>${esc(urg.telephone_secondaire || '—')}</span></div>
        <div class="info-item"><small>Adresse du contact</small><span>${esc(urg.adresse || '—')}</span></div>
        <div class="info-item"><small>Autorisation de communication des coordonnées</small>
          <span>${urg.consentement ? '<span class="badge green">Autorisé par le contact</span>' : '<span class="badge">Non confirmé</span>'}</span>
        </div>
        <div class="info-item" style="grid-column:1 / -1"><small>Remarque complémentaire</small><span>${esc(urg.note || '—')}</span></div>
      </div>
    ` : `
      <div class="alert warning" style="margin-bottom:0">
        Aucun contact d'urgence n'est encore enregistré pour ce client (dossier antérieur).
        ${hasPermission(role, 'client.update') ? `<div class="acts" style="margin-top:8px"><button class="btn sm" data-a="cform" data-id="${esc(id)}">Ajouter le contact d'urgence</button></div>` : ''}
      </div>
    `}
  </section>

  <!-- SECTION C : SITUATION FINANCIÈRE -->
  <section class="dossier-section" aria-label="Situation financière">
    <div class="dossier-section-head">
      <h3>C. Situation financière</h3>
      ${hasPermission(role, 'compte.open') ? `<button class="btn sm" data-a="ccompte" data-id="${esc(id)}">+ Ouvrir un compte</button>` : ''}
    </div>

    <h4 style="margin:6px 0 8px">Comptes d'épargne ouverts (${cs.length})</h4>
    ${cs.map(cp => {
      const t = db.types_compte.find(x => x.id === cp.type_compte_id);
      return `<a class="row" href="#/compte/${esc(cp.id)}">
        <div><b>${esc(cp.numero_compte_interne || '')}</b> ${statutBadge(cp.statut)}
          <small>${esc(t ? t.nom : 'Type non défini')} · Ouvert le ${fd(cp.date_ouverture)}${cp.categorie && cp.categorie !== 'ORDINAIRE' ? ' · ' + esc(cp.categorie) : ''}</small>
        </div>
        <div class="amt green">${money(cp.solde)}</div>
      </a>`;
    }).join('') || empty('Aucun compte ouvert')}

    <div class="grid-charts" style="margin-top:12px;margin-bottom:12px">
      <div>
        <h4 style="margin:0 0 8px">Historique des dépôts (${depots.length})</h4>
        ${depots.slice(0, 10).map(d => {
          const cp = cs.find(x => x.id === d.compte_id);
          return `<div class="row"><div><b>${fd(d.date_operation)}</b><small>${esc(cp?.numero_compte_interne || '')} · ${esc(d.description || 'Dépôt')}</small></div><div class="amt green">+${money(d.montant)}</div></div>`;
        }).join('') || empty('Aucun dépôt enregistré')}
      </div>
      <div>
        <h4 style="margin:0 0 8px">Historique des retraits (${retraits.length})</h4>
        ${retraits.slice(0, 10).map(r => {
          const cp = cs.find(x => x.id === r.compte_id);
          return `<div class="row"><div><b>${fd(r.date_operation)}</b><small>${esc(cp?.numero_compte_interne || '')} · ${esc(r.description || 'Retrait')}</small></div><div class="amt red">-${money(r.montant)}</div></div>`;
        }).join('') || empty('Aucun retrait enregistré')}
      </div>
    </div>

    <h4 style="margin:12px 0 8px">Crédits obtenus & en cours (${prets.length})</h4>
    ${prets.map(p => pretRowHtml(p, db)).join('') || empty('Aucun crédit')}

    <div class="grid-charts" style="margin-top:12px;margin-bottom:0">
      <div>
        <h4 style="margin:0 0 8px">Échéances & retards (${echsEnRetard.length} en retard · ${echsProchaines.length} à venir)</h4>
        ${[...echsEnRetard, ...echsProchaines].slice(0, 10).map(e => {
          const pr = prets.find(x => x.id === e.pret_id);
          const late = e.date_echeance < td;
          return `<a class="row" href="#/pret/${esc(e.pret_id)}">
            <div><b>${esc(pr?.numero_pret || '')} · #${e.numero_echeance}</b> ${statutBadge(late ? 'RETARD' : e.statut)}<small>Échéance : ${fd(e.date_echeance)}</small></div>
            <div class="amt ${late ? 'red' : ''}">${money(e.montant_echeance)}</div>
          </a>`;
        }).join('') || empty('Aucune échéance impayée')}
      </div>
      <div>
        <h4 style="margin:0 0 8px">Historique des remboursements (${paiements.length})</h4>
        ${paiements.slice(0, 10).map(py => {
          const pr = prets.find(x => x.id === py.pret_id);
          return `<div class="row"><div><b>${fd(py.date_paiement)}</b><small>${esc(pr?.numero_pret || '')} · Cap. ${money(py.capital_rembourse)} / Int. ${money(py.interet_paye)}</small></div><div class="amt green">${money(py.montant)}</div></div>`;
        }).join('') || empty('Aucun remboursement enregistré')}
      </div>
    </div>
    ${gars.length ? `<h4 style="margin:12px 0 8px">Garanties associées (${gars.length})</h4>${gars.map(g => `<div class="row"><div><b>${esc(g.type)}</b><small>${esc(g.description || '—')}</small></div><div class="amt">${money(g.valeur)}</div></div>`).join('')}` : ''}
  </section>

  <!-- SECTION D : DOCUMENTS -->
  <section class="dossier-section" aria-label="Documents">
    <div class="dossier-section-head">
      <h3>D. Documents du client (${docs.length} pièce(s) + modèles imprimables)</h3>
    </div>

    <div class="acts" style="margin-bottom:12px">
      ${[
        ['fiche', 'Fiche complète'],
        ['carte', 'Carte de membre'],
        ['inscription', 'Dossier / Attest. inscription'],
        ['situation', 'Situation financière'],
        ['solde_global', 'Attest. de solde'],
        ['historique', 'Historique global'],
        ['releve_comptes', 'Relevé tous comptes'],
        ['liste_credits', 'Liste des crédits'],
        ['remboursements', 'Remboursements'],
        ['quitus', 'Remboursement intégral'],
      ].map(([k, lbl]) => `<button type="button" class="btn sm alt" data-a="cdoc" data-id="${esc(id)}" data-kind="${k}">${ico('doc', 14)} ${lbl}</button>`).join('')}
    </div>

    ${prets.length ? `<div style="margin-bottom:12px"><small style="display:block;margin-bottom:6px">Contrats et dossiers de crédit du client :</small><div class="acts">
      ${prets.map(p => `<button type="button" class="btn sm alt" data-a="ldoc" data-id="${esc(p.id)}" data-kind="contrat">Contrat ${esc(p.numero_pret)}</button>
        <button type="button" class="btn sm alt" data-a="ldoc" data-id="${esc(p.id)}" data-kind="dossier">Dossier ${esc(p.numero_pret)}</button>`).join('')}
    </div></div>` : ''}

    ${(depots.length || retraits.length) ? `<div style="margin-bottom:12px"><small style="display:block;margin-bottom:6px">Derniers reçus de caisse :</small><div class="acts">
      ${depots.slice(0, 3).map(d => `<button type="button" class="btn sm alt" data-a="oprecu" data-id="${esc(d.id)}" data-kind="D">Reçu dépôt ${fd(d.date_operation)} (${money(d.montant)})</button>`).join('')}
      ${retraits.slice(0, 3).map(r => `<button type="button" class="btn sm alt" data-a="oprecu" data-id="${esc(r.id)}" data-kind="R">Reçu retrait ${fd(r.date_operation)} (${money(r.montant)})</button>`).join('')}
    </div></div>` : ''}

    <form id="fclientdoc" class="bar" style="margin-bottom:10px">
      <input type="hidden" name="client_id" value="${esc(id)}">
      <input name="titre" placeholder="Libellé de la pièce justificative (ex: CIN, Photo, Justificatif domicile)" required>
      <input name="doc_file" type="file" accept="image/*,.pdf" required>
      <button class="btn sm" type="submit">Joindre (privé)</button>
    </form>
    ${docs.map(d => `<div class="row"><div><b>${esc(d.titre || d.nom_fichier)}</b><small>${fd(d.created_at)}</small></div><button class="btn sm alt" data-a="viewprivdoc" data-id="${esc(d.storage_path)}">Ouvrir (lien temporaire)</button></div>`).join('') || '<small>Aucune pièce justificative archivée (stockage privé chiffré Supabase).</small>'}
  </section>`;
}
