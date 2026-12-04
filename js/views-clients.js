import { hasPermission } from './finance.js';
import { empty, esc, fd, ico, money, statutBadge } from './utils.js';
import { pretRowHtml } from './views-dashboard.js';

export function renderClientsList(db, F) {
  const q = (F.q || '').trim().toLowerCase();
  const list = db.clients.filter(c => {
    if (!q) return true;
    const comptes = db.comptes.filter(x => x.client_id === c.id);
    const prets = db.prets.filter(x => x.client_id === c.id);
    return [
      c.nom_complet, c.nif_cin, c.telephone, c.numero_client, c.profession, c.ville,
      ...comptes.map(x => x.numero_compte_interne),
      ...prets.map(x => x.numero_pret),
    ].some(v => String(v || '').toLowerCase().includes(q));
  }).sort((a, b) => String(a.nom_complet || '').localeCompare(String(b.nom_complet || '')));

  return list.map(c => {
    const cs = db.comptes.filter(x => x.client_id === c.id);
    const pr = db.prets.filter(x => x.client_id === c.id && ['EN_COURS', 'RETARD'].includes(x.statut));
    const solde = cs.reduce((s, x) => s + (+x.solde || 0), 0);
    return `<a class="row" href="#/client/${esc(c.id)}">
      <div>
        <b>${esc(c.nom_complet)}</b>
        ${c.numero_client ? `<span class="badge">${esc(c.numero_client)}</span>` : ''}
        <small>NIF/CIN : ${esc(c.nif_cin || '—')} · Tél : ${esc(c.telephone || '—')} ${c.profession ? '· ' + esc(c.profession) : ''}</small>
      </div>
      <div class="amt">
        <b class="green">${money(solde)}</b>
        <small>${cs.length} compte(s) · ${pr.length} prêt(s) actif(s)</small>
      </div>
    </a>`;
  }).join('') || empty('Aucun client trouvé');
}

export function renderClientsView(db, role, F) {
  return `<div class="bar">
    <input id="q" data-f="q" placeholder="Rechercher par nom, téléphone, NIF/CIN, n° client, compte ou prêt…" value="${esc(F.q || '')}">
    ${hasPermission(role, 'client.create') ? '<button class="btn" data-a="cform">+ Nouveau client</button>' : ''}
  </div>
  <div id="clist">${renderClientsList(db, F)}</div>`;
}

export function renderClientDetailView(id, db, role) {
  const c = db.clients.find(x => x.id === id);
  if (!c) return empty('Client introuvable');

  const cs = db.comptes.filter(x => x.client_id === id);
  const prets = db.prets.filter(p => p.client_id === id);
  const compteIds = new Set(cs.map(x => x.id));
  const pretIds = new Set(prets.map(x => x.id));
  const trxs = db.transactions.filter(t => compteIds.has(t.compte_id) || pretIds.has(t.pret_id))
    .sort((a, b) => String(b.date_transaction || '').localeCompare(String(a.date_transaction || ''))).slice(0, 20);
  const gars = db.garanties.filter(g => pretIds.has(g.pret_id));
  const docs = (db.client_documents || []).filter(d => d.client_id === id);
  const totalEp = cs.reduce((s, x) => s + (+x.solde || 0), 0);

  return `<div class="card">
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap">
      <div>
        <h2 style="margin:0">${esc(c.nom_complet)}</h2>
        <small>Code : ${esc(c.numero_client || c.id.slice(0, 8).toUpperCase())} · Inscrit le ${fd(c.created_at)}</small>
      </div>
      <div class="acts" style="margin:0">
        ${hasPermission(role, 'client.update') ? `<button class="btn sm" data-a="cform" data-id="${esc(id)}">Modifier</button>` : ''}
        ${hasPermission(role, 'client.delete') ? `<button class="btn sm del" data-a="delc" data-id="${esc(id)}">Supprimer</button>` : ''}
      </div>
    </div>
    <div class="kpi">
      <div class="card"><small>Épargne totale</small><b class="n green">${money(totalEp)}</b></div>
      <div class="card"><small>Comptes</small><b class="n">${cs.length}</b></div>
      <div class="card"><small>Prêts</small><b class="n">${prets.length}</b></div>
      <div class="card"><small>Garanties</small><b class="n">${gars.length}</b></div>
    </div>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:8px;font-size:0.86rem">
      <div><b>NIF / CIN :</b> ${esc(c.nif_cin || '—')}</div>
      <div><b>Téléphone :</b> ${esc(c.telephone || '—')}</div>
      <div><b>Email :</b> ${esc(c.email || '—')}</div>
      <div><b>Profession / Employeur :</b> ${esc([c.profession, c.employeur].filter(Boolean).join(' · ') || '—')}</div>
      <div><b>Adresse :</b> ${esc([c.adresse, c.ville].filter(Boolean).join(', ') || '—')}</div>
      <div><b>Référence / Urgence :</b> ${esc([c.personne_reference, c.contact_urgence].filter(Boolean).join(' · ') || '—')}</div>
    </div>
  </div>

  <div class="card">
    <h3 style="margin-top:0">${ico('doc', 16)} Dossier documentaire du client (10 modèles imprimables)</h3>
    <div class="acts">
      ${[
        ['fiche', 'Fiche complète'],
        ['carte', 'Carte de membre'],
        ['inscription', 'Attest. inscription'],
        ['situation', 'Situation financière'],
        ['solde_global', 'Attest. de solde'],
        ['historique', 'Historique global'],
        ['releve_comptes', 'Relevé tous comptes'],
        ['liste_credits', 'Liste des crédits'],
        ['remboursements', 'Remboursements'],
        ['quitus', 'Remboursement intégral'],
      ].map(([k, lbl]) => `<button type="button" class="btn sm alt" data-a="cdoc" data-id="${esc(id)}" data-kind="${k}">${lbl}</button>`).join('')}
    </div>
  </div>

  <h2>Comptes d'épargne (${cs.length})</h2>
  ${cs.map(cp => {
    const t = db.types_compte.find(x => x.id === cp.type_compte_id);
    return `<a class="row" href="#/compte/${esc(cp.id)}"><div><b>${esc(cp.numero_compte_interne || '')}</b>${statutBadge(cp.statut)}<small>${esc(t ? t.nom : '?')}</small></div><div class="amt green">${money(cp.solde)}</div></a>`;
  }).join('') || empty('Aucun compte')}
  ${hasPermission(role, 'compte.open') ? `<div class="acts"><button class="btn" data-a="ccompte" data-id="${esc(id)}">+ Ouvrir un compte</button></div>` : ''}

  <h2>Crédits (${prets.length})</h2>
  ${prets.map(p => pretRowHtml(p, db)).join('') || empty('Aucun prêt')}

  <h2>Pièces justificatives privées (${docs.length})</h2>
  <div class="card">
    <form id="fclientdoc" class="bar" style="margin-bottom:10px">
      <input type="hidden" name="client_id" value="${esc(id)}">
      <input name="titre" placeholder="Libellé du document (ex: CIN, Justificatif revenu)" required>
      <input name="doc_file" type="file" accept="image/*,.pdf" required>
      <button class="btn sm" type="submit">Joindre (privé)</button>
    </form>
    ${docs.map(d => `<div class="row"><div><b>${esc(d.titre || d.nom_fichier)}</b><small>${fd(d.created_at)}</small></div><button class="btn sm alt" data-a="viewprivdoc" data-id="${esc(d.storage_path)}">Ouvrir (lien temporaire)</button></div>`).join('') || '<small>Aucune pièce attachée (stockage privé chiffré Supabase).</small>'}
  </div>

  <h2>Historique récent des opérations (${trxs.length})</h2>
  ${trxs.map(x => `<div class="row"><div><b>${esc(x.type_transaction)}</b><small>${fd(x.date_transaction)} · ${esc(x.description || '')}</small></div><div class="amt ${(x.montant || 0) < 0 ? 'red' : 'green'}">${money(x.montant)}</div></div>`).join('') || empty('Aucune opération')}`;
}
