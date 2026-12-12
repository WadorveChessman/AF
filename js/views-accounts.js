import { hasPermission } from './finance.js';
import { empty, esc, fd, ico, money, statutBadge, today, uuid } from './utils.js';

export function renderAccountsView(db, role) {
  const list = [...db.comptes].sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  return `<div class="bar">
    ${hasPermission(role, 'compte.open') ? '<button class="btn" data-a="ccompte">+ Ouvrir un compte</button>' : ''}
  </div>
  ${list.map(cp => {
    const cl = db.clients.find(x => x.id === cp.client_id);
    const t = db.types_compte.find(x => x.id === cp.type_compte_id);
    const pct = cp.objectif_montant > 0 ? Math.min(100, Math.round((+cp.solde / +cp.objectif_montant) * 100)) : null;
    return `<a class="row" href="#/compte/${esc(cp.id)}">
      <div style="flex:1">
        <b>${esc(cp.numero_compte_interne || '')}</b>${statutBadge(cp.statut)}
        ${cp.categorie && cp.categorie !== 'ORDINAIRE' ? `<span class="badge blue">${esc(cp.categorie)}</span>` : ''}
        <small>${esc(cl ? cl.nom_complet : '?')} · ${esc(t ? t.nom : '?')} · ouvert le ${fd(cp.date_ouverture)}</small>
        ${pct !== null ? `<div class="meter" style="max-width:220px"><i style="width:${pct}%"></i></div><small>Objectif : ${money(cp.objectif_montant)} (${pct} %)</small>` : ''}
      </div>
      <div class="amt green">${money(cp.solde)}</div>
    </a>`;
  }).join('') || empty('Aucun compte')}`;
}

export function renderAccountDetailView(id, db, role) {
  const cp = db.comptes.find(x => x.id === id);
  if (!cp) return empty('Compte introuvable');
  const cl = db.clients.find(x => x.id === cp.client_id);
  const t = db.types_compte.find(x => x.id === cp.type_compte_id);
  const dep = db.depots.filter(d => d.compte_id === id);
  const ret = db.retraits.filter(d => d.compte_id === id);
  const trx = db.transactions.filter(x => x.compte_id === id)
    .sort((a, b) => String(b.date_transaction || '').localeCompare(String(a.date_transaction || '')));
  const act = cp.statut === 'ACTIF';
  const pct = cp.objectif_montant > 0 ? Math.min(100, Math.round((+cp.solde / +cp.objectif_montant) * 100)) : null;

  return `<div class="card">
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap">
      <div>
        <h2 style="margin:0">${esc(cp.numero_compte_interne || '')} ${statutBadge(cp.statut)}</h2>
        <small>${esc(cl ? cl.nom_complet : '?')} · ${esc(t ? t.nom : '?')} · Ouvert le ${fd(cp.date_ouverture)}</small>
      </div>
      ${act ? `<div class="acts" style="margin:0">
        <button class="btn sm green" data-a="cdepot" data-id="${esc(id)}">+ Dépôt</button>
        <button class="btn sm alt" data-a="cretrait" data-id="${esc(id)}">− Retrait</button>
        ${hasPermission(role, 'compte.close') ? `<button class="btn sm del" data-a="ccloture" data-id="${esc(id)}">Clôturer</button>` : ''}
      </div>` : ''}
    </div>

    <div class="kpi">
      <div class="card hero-kpi"><small>Solde disponible</small><b class="n">${money(cp.solde)}</b></div>
      <div class="card"><small>Taux annuel configuré</small><b class="n">${t ? t.taux + ' %' : '—'}</b></div>
      <div class="card"><small>Dépôts / Retraits</small><b class="n">${dep.length} / ${ret.length}</b></div>
      <div class="card"><small>Frais mensuels / ouv.</small><b class="n">${t ? `${money(t.frais_mens)} / ${money(t.frais_ouv)}` : '—'}</b></div>
    </div>

    ${pct !== null ? `<div class="alert success">
      <b>Épargne programmée / à objectif :</b> ${money(cp.solde)} / ${money(cp.objectif_montant)} (${pct} %)
      ${cp.objectif_date ? `· Cible : ${fd(cp.objectif_date)}` : ''}
      ${cp.frequence ? `· Fréquence : ${esc(cp.frequence)}` : ''}
      <div class="meter"><i style="width:${pct}%"></i></div>
    </div>` : ''}

    ${hasPermission(role, 'compte.status') && cp.statut !== 'FERME' ? `<div class="acts">
      <button class="btn sm alt" data-a="ctoggle" data-id="${esc(id)}">${cp.statut === 'ACTIF' ? 'Suspendre le compte' : 'Réactiver le compte'}</button>
    </div>` : ''}
  </div>

  <div class="card">
    <h3 style="margin-top:0">${ico('doc', 16)} Documents du compte d'épargne</h3>
    <div class="bar" style="margin-bottom:8px">
      <input type="date" id="rel_start_${esc(id)}" title="Début relevé">
      <input type="date" id="rel_end_${esc(id)}" value="${today()}" title="Fin relevé">
      <button type="button" class="btn sm" data-a="accdoc" data-id="${esc(id)}" data-kind="releve">Relevé de compte</button>
      <button type="button" class="btn sm alt" data-a="accdoc" data-id="${esc(id)}" data-kind="livret">Livret d'épargne</button>
      <button type="button" class="btn sm alt" data-a="accdoc" data-id="${esc(id)}" data-kind="solde">Attestation de solde</button>
    </div>
  </div>

  <h2>Historique des transactions (${trx.length})</h2>
  ${trx.slice(0, 40).map(x => `<div class="row">
    <div>
      <b>${esc(x.type_transaction || '')}</b>
      <small>${fd(x.date_transaction)} · ${esc(x.description || '—')}</small>
    </div>
    <div style="display:flex;align-items:center;gap:10px">
      <div class="amt ${(x.montant || 0) < 0 ? 'red' : 'green'}">${money(x.montant)}</div>
      <button type="button" class="btn sm alt" data-a="trxrecu" data-id="${esc(x.id)}">Reçu</button>
    </div>
  </div>`).join('') || empty('Aucune transaction')}`;
}

export function renderOperationsView(db, syncState) {
  const compteOpts = `<option value="">— Choisir un compte actif —</option>`
    + db.comptes.filter(c => c.statut === 'ACTIF').map(c => {
      const cl = db.clients.find(x => x.id === c.client_id);
      return `<option value="${esc(c.id)}">${esc(c.numero_compte_interne)} — ${esc(cl ? cl.nom_complet : '?')} (${money(c.solde)})</option>`;
    }).join('');

  const ops = [
    ...db.depots.map(d => ({ k: 'D', ...d })),
    ...db.retraits.map(d => ({ k: 'R', ...d })),
  ].sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));

  const pendingOps = (syncState?.outbox || []).filter(x => x.status !== 'CONFIRMED' && ['DEPOT', 'RETRAIT'].includes(x.type));

  return `<div class="card form">
    <h3 style="margin-top:0">Nouvelle opération de caisse</h3>
    <form id="fop" class="form">
      <input type="hidden" name="op_uuid" value="${esc(uuid())}">
      <label>Compte épargne<select name="compte_id" required>${compteOpts}</select></label>
      <div id="op_preview" class="alert" style="display:none"></div>
      <div class="seg">
        <label><input type="radio" name="type_op" value="DEPOT" checked><span>DÉPÔT (+)</span></label>
        <label><input type="radio" name="type_op" value="RETRAIT"><span>RETRAIT (−)</span></label>
      </div>
      <div class="form-grid">
        <label>Montant<input name="montant" type="number" step="0.01" min="0.01" required></label>
        <label>Date d'opération<input name="date" type="date" value="${today()}" required></label>
      </div>
      <label>Description / Référence bordereau<input name="description" placeholder="Ex: Versement espèces au guichet"></label>
      <button class="btn big" type="submit">VALIDER L'OPÉRATION</button>
    </form>
  </div>

  ${pendingOps.length ? `<h2>Opérations locales en attente de confirmation serveur (${pendingOps.length})</h2>
    ${pendingOps.map(op => `<div class="row">
      <div><b>${esc(op.summary)}</b>${statutBadge('PROVISOIRE')}<small>${esc(op.local_time)} · ${esc(op.last_error || 'EN ATTENTE DE CONFIRMATION DU SERVEUR')}</small></div>
      <button type="button" class="btn sm alt" data-a="offrecu" data-id="${esc(op.uuid)}">Reçu provisoire</button>
    </div>`).join('')}` : ''}

  <h2>Dernières opérations confirmées</h2>
  ${ops.slice(0, 30).map(o => {
    const cp = db.comptes.find(x => x.id === o.compte_id);
    const cl = cp ? db.clients.find(c => c.id === cp.client_id) : null;
    return `<div class="row">
      <div><b>${o.k === 'D' ? 'Dépôt' : 'Retrait'}</b><small>${esc(cl ? cl.nom_complet : '?')} · ${esc(cp?.numero_compte_interne || '')} · ${fd(o.date_operation)} ${o.description ? '· ' + esc(o.description) : ''}</small></div>
      <div style="display:flex;align-items:center;gap:10px">
        <div class="amt ${o.k === 'D' ? 'green' : 'red'}">${o.k === 'D' ? '+' : '-'}${money(o.montant)}</div>
        <button type="button" class="btn sm alt" data-a="oprecu" data-id="${esc(o.id)}" data-kind="${o.k}">Reçu</button>
      </div>
    </div>`;
  }).join('') || empty('Aucune opération')}`;
}
