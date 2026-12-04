import { formatEmergencyRelation, getEmergencyContactInfo } from './clients-validation.js';
import { r2 } from './finance.js';
import { idbSaveRecentDoc, makeNamespace } from './offline-db.js';
import { $, esc, fd, fdt, money, today, uuid } from './utils.js';

function getDocSettings(ent) {
  const s = (ent && ent.settings_json) || {};
  return {
    prefix: s.doc_prefix || 'AYF-DOC',
    footer: s.doc_footer || 'Document officiel généré par AYIFIN 8.0 — Ayiti Finans. Toute falsification est passible de poursuites.',
    signatureLabel: s.signature_label || 'Le Responsable / Direction',
    cachetText: s.cachet_text || (ent ? ent.nom : 'AYIFIN'),
    signatureUrl: s.signature_url || ent?.signature_url || '',
    cachetUrl: s.cachet_url || ent?.cachet_url || '',
  };
}

function refCode(ent, tag = 'DOC') {
  const pfx = getDocSettings(ent).prefix;
  return `${pfx}-${tag}-${today().replace(/-/g, '')}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
}

function docHeader(ent, title, ref, operatorName = '') {
  const name = (ent && ent.nom) || 'AYIFIN — Ayiti Finans';
  const logoImg = ent && ent.logo_url
    ? `<img src="${esc(ent.logo_url)}" alt="Logo">`
    : `<div style="width:46px;height:46px;border-radius:8px;background:#0b2559;color:#fff;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:15pt">${esc(name.slice(0, 2).toUpperCase())}</div>`;
  return `<div class="doc-header">
    <div class="doc-inst">
      ${logoImg}
      <div>
        <strong style="font-size:12pt;color:#0b2559">${esc(name)}</strong>
        ${ent?.slogan ? `<div style="font-size:8.5pt;color:#475569">${esc(ent.slogan)}</div>` : ''}
        <div style="font-size:8pt;color:#64748b">
          ${[ent?.adresse, ent?.telephone, ent?.email].filter(Boolean).map(esc).join(' · ')}
        </div>
      </div>
    </div>
    <div class="doc-ref">
      <div><strong>Réf :</strong> ${esc(ref)}</div>
      <div><strong>Date :</strong> ${fd(today())}</div>
      <div><strong>Devise :</strong> ${esc(ent?.devise || 'HTG')}</div>
      ${operatorName ? `<div><strong>Agent :</strong> ${esc(operatorName)}</div>` : ''}
    </div>
  </div>
  <div class="doc-title">${esc(title)}</div>`;
}

function docFooter(ent, includeSigs = true, clientName = '') {
  const cfg = getDocSettings(ent);
  const sigs = includeSigs
    ? `<div class="doc-sigs">
        <div class="doc-sig">Signature du client<br><small>${esc(clientName)}</small></div>
        <div class="doc-sig">
          ${cfg.cachetUrl ? `<img src="${esc(cfg.cachetUrl)}" alt="Cachet" style="max-height:36px;margin-bottom:4px"><br>` : ''}
          Cachet de l'institution<br><small>${esc(cfg.cachetText)}</small>
        </div>
        <div class="doc-sig">
          ${cfg.signatureUrl ? `<img src="${esc(cfg.signatureUrl)}" alt="Signature" style="max-height:36px;margin-bottom:4px"><br>` : ''}
          ${esc(cfg.signatureLabel)}
        </div>
      </div>`
    : '';
  return `${sigs}<div class="doc-footer">${esc(cfg.footer)} · Émis le ${fdt(new Date())}</div>`;
}

export function openDocPreview(title, innerHtml, { db, allowThermal = false, provisional = false, docType = 'DOCUMENT' }) {
  const modalEl = $('#modal');
  if (!modalEl) return;
  const banner = provisional
    ? `<div class="doc-watermark-provisional">⚠ DOCUMENT PROVISOIRE — EN ATTENTE DE CONFIRMATION DU SERVEUR SUPABASE</div>`
    : '';

  if (db?.entreprise && db?.user) {
    idbSaveRecentDoc(makeNamespace(db.entreprise.id, db.user.id), {
      id: uuid(),
      title,
      docType,
      created_at: new Date().toISOString(),
    }).catch(() => {});
  }

  modalEl.innerHTML = `<div class="sheet wide">
    <div class="doc-toolbar">
      <div>
        <h2 style="margin:0">${esc(title)}</h2>
        <small>Aperçu officiel — Prêt pour impression ou export PDF</small>
      </div>
      <div class="acts" style="margin:0">
        ${allowThermal ? `
          <select id="doc_fmt" style="width:auto;min-height:38px;padding:6px 10px">
            <option value="a4">Format A4 Portrait</option>
            <option value="thermal-80">Thermique 80 mm</option>
            <option value="thermal-58">Thermique 58 mm</option>
          </select>` : ''}
        <button type="button" class="btn sm" id="doc_print_btn">Imprimer / PDF</button>
        <button type="button" class="btn sm alt" data-a="closeM">Fermer</button>
      </div>
    </div>
    <div class="doc-stage">
      <div id="doc_paper" class="doc-paper">${banner}${innerHtml}</div>
    </div>
  </div>`;
  modalEl.hidden = false;

  const paper = $('#doc_paper');
  const fmtSel = $('#doc_fmt');
  if (fmtSel && paper) {
    fmtSel.addEventListener('change', () => {
      paper.className = 'doc-paper' + (fmtSel.value === 'a4' ? '' : ' ' + fmtSel.value);
    });
  }
  $('#doc_print_btn')?.addEventListener('click', () => {
    const root = $('#print-root');
    if (root && paper) {
      root.innerHTML = paper.outerHTML;
    }
    window.print();
  });
}

// ==================== 4.1 DOCUMENTS CLIENTS (10 modèles) ====================
export function buildClientDocument(kind, clientId, db) {
  const ent = db.entreprise;
  const c = db.clients.find(x => x.id === clientId);
  if (!c) throw new Error('Client introuvable');
  const opName = db.user?.nom_complet || db.user?.username || '';
  const comptes = db.comptes.filter(x => x.client_id === c.id);
  const prets = db.prets.filter(x => x.client_id === c.id);
  const compteIds = new Set(comptes.map(x => x.id));
  const pretIds = new Set(prets.map(x => x.id));
  const trxs = db.transactions.filter(x => compteIds.has(x.compte_id) || pretIds.has(x.pret_id))
    .sort((a, b) => String(b.date_transaction || '').localeCompare(String(a.date_transaction || '')));
  const pays = db.paiements_pret.filter(x => pretIds.has(x.pret_id))
    .sort((a, b) => String(b.date_paiement || '').localeCompare(String(a.date_paiement || '')));
  const gars = db.garanties.filter(x => pretIds.has(x.pret_id));
  const totalEpargne = r2(comptes.reduce((s, x) => s + (+x.solde || 0), 0));
  const totalEncours = r2(prets.filter(p => ['EN_COURS', 'RETARD'].includes(p.statut)).reduce((s, p) => s + (+p.solde_restant || 0), 0));

  const clientBlock = `<div class="doc-box"><div class="doc-grid">
    <div><strong>Client :</strong> ${esc(c.nom_complet)}</div>
    <div><strong>Code client :</strong> ${esc(c.numero_client || c.id.slice(0, 8).toUpperCase())}</div>
    <div><strong>NIF / CIN :</strong> ${esc(c.nif_cin)}</div>
    <div><strong>Téléphone :</strong> ${esc(c.telephone)}</div>
    <div><strong>Adresse :</strong> ${esc([c.adresse, c.ville].filter(Boolean).join(', ') || '—')}</div>
    <div><strong>Profession :</strong> ${esc(c.profession || '—')}</div>
    <div><strong>Statut :</strong> ${esc(c.statut || 'ACTIF')}</div>
    <div><strong>Date d'inscription :</strong> ${fd(c.created_at) || '—'}</div>
  </div></div>`;

  const urg = getEmergencyContactInfo(c);
  const emergencyBlock = `<h3>Contact d'urgence</h3>
    <div class="doc-box doc-emergency">
      ${urg.hasData ? `<div class="doc-grid">
        <div><strong>Nom complet :</strong> ${esc(urg.nom || '—')}</div>
        <div><strong>Lien avec le client :</strong> ${esc(formatEmergencyRelation(urg.lien))}</div>
        <div><strong>Téléphone principal :</strong> ${esc(urg.telephone || '—')}</div>
        <div><strong>Téléphone secondaire :</strong> ${esc(urg.telephone_secondaire || '—')}</div>
        <div><strong>Adresse :</strong> ${esc(urg.adresse || '—')}</div>
        <div><strong>Consentement communiqué :</strong> ${urg.consentement ? 'Oui (autorisé par le contact)' : 'Non confirmé'}</div>
        ${urg.note ? `<div style="grid-column:1/-1"><strong>Remarque :</strong> ${esc(urg.note)}</div>` : ''}
      </div>` : '<div><em>Contact d\'urgence non renseigné sur ce dossier.</em></div>'}
    </div>`;

  if (kind === 'fiche') {
    const html = docHeader(ent, 'Fiche complète du client', refCode(ent, 'CLI'), opName)
      + clientBlock
      + emergencyBlock
      + `<h3>Synthèse financière</h3><div class="doc-box"><div class="doc-grid">
        <div><strong>Comptes détenus :</strong> ${comptes.length}</div>
        <div><strong>Épargne totale :</strong> ${money(totalEpargne)}</div>
        <div><strong>Nombre de crédits :</strong> ${prets.length}</div>
        <div><strong>Encours de crédit :</strong> ${money(totalEncours)}</div>
      </div></div>`
      + `<h3>Comptes d'épargne</h3><table><thead><tr><th>N° Compte</th><th>Ouverture</th><th>Statut</th><th class="num">Solde</th></tr></thead><tbody>`
      + (comptes.map(x => `<tr><td>${esc(x.numero_compte_interne)}</td><td>${fd(x.date_ouverture)}</td><td>${esc(x.statut)}</td><td class="num">${money(x.solde)}</td></tr>`).join('') || '<tr><td colspan="4">Aucun compte</td></tr>')
      + `</tbody></table>`
      + `<h3>Crédits</h3><table><thead><tr><th>N° Prêt</th><th>Date</th><th>Statut</th><th class="num">Montant</th><th class="num">Reste dû</th></tr></thead><tbody>`
      + (prets.map(p => `<tr><td>${esc(p.numero_pret)}</td><td>${fd(p.date_debut)}</td><td>${esc(p.statut)}</td><td class="num">${money(p.montant)}</td><td class="num">${money(p.solde_restant)}</td></tr>`).join('') || '<tr><td colspan="5">Aucun crédit</td></tr>')
      + `</tbody></table>`
      + (gars.length ? `<h3>Garanties enregistrées</h3><table><thead><tr><th>Type</th><th>Description</th><th class="num">Valeur</th></tr></thead><tbody>${gars.map(g => `<tr><td>${esc(g.type)}</td><td>${esc(g.description || '—')}</td><td class="num">${money(g.valeur)}</td></tr>`).join('')}</tbody></table>` : '')
      + docFooter(ent, true, c.nom_complet);
    return { title: `Fiche client — ${c.nom_complet}`, html };
  }

  if (kind === 'carte') {
    const cardUrgLine = urg.hasData && urg.telephone
      ? `<div style="font-size:8.2pt;color:#475569;margin-top:4px;border-top:1px dashed #cbd5e1;padding-top:4px">Urgence : <strong>${esc(urg.nom)}</strong>${urg.lien ? ' (' + esc(urg.lien) + ')' : ''} · ${esc(urg.telephone)}</div>`
      : '';
    const html = docHeader(ent, 'Carte de membre officielle', refCode(ent, 'CARD'), opName)
      + `<div class="member-card-box">
          <div style="display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #cbd5e1;padding-bottom:8px;margin-bottom:10px">
            <strong style="color:#0b2559;font-size:12pt">${esc(ent.nom)}</strong>
            <span style="font-size:8pt;color:#475569">MEMBRE ${esc(c.statut || 'ACTIF')}</span>
          </div>
          <div style="font-size:11pt;font-weight:800;margin-bottom:4px">${esc(c.nom_complet)}</div>
          <div style="font-size:9pt;color:#334155">ID Membre : <strong>${esc(c.numero_client || c.id.slice(0, 8).toUpperCase())}</strong></div>
          <div style="font-size:9pt;color:#334155">NIF / CIN : ${esc(c.nif_cin)} · Tél : ${esc(c.telephone)}</div>
          <div style="font-size:9pt;color:#334155">Inscrit le : ${fd(c.created_at)}</div>
          ${cardUrgLine}
        </div>`
      + docFooter(ent, true, c.nom_complet);
    return { title: `Carte de membre — ${c.nom_complet}`, html };
  }

  if (kind === 'inscription') {
    const html = docHeader(ent, 'Dossier & Attestation d\'inscription', refCode(ent, 'INSC'), opName)
      + `<p>Nous soussignés, <strong>${esc(ent.nom)}</strong>, attestons par la présente que :</p>`
      + clientBlock
      + emergencyBlock
      + `<p>est régulièrement inscrit(e) dans nos registres en qualité de client(e) / membre depuis le <strong>${fd(c.created_at)}</strong>.</p>`
      + `<p>La présente attestation lui est délivrée pour servir et valoir ce que de droit.</p>`
      + docFooter(ent, true, c.nom_complet);
    return { title: `Dossier d'inscription — ${c.nom_complet}`, html };
  }

  if (kind === 'situation' || kind === 'solde_global') {
    const html = docHeader(ent, kind === 'situation' ? 'Attestation de situation financière' : 'Attestation de solde client', refCode(ent, 'SIT'), opName)
      + clientBlock
      + `<p>À la date du <strong>${fd(today())}</strong>, la situation financière enregistrée dans nos livres est la suivante :</p>`
      + `<div class="doc-box"><div class="doc-grid">
        <div><strong>Nombre de comptes :</strong> ${comptes.length}</div>
        <div><strong>Solde total d'épargne :</strong> ${money(totalEpargne)}</div>
        <div><strong>Crédits actifs :</strong> ${prets.filter(p => ['EN_COURS', 'RETARD'].includes(p.statut)).length}</div>
        <div><strong>Encours total de crédit :</strong> ${money(totalEncours)}</div>
      </div></div>`
      + `<table><thead><tr><th>N° Compte</th><th>Statut</th><th class="num">Solde</th></tr></thead><tbody>`
      + (comptes.map(x => `<tr><td>${esc(x.numero_compte_interne)}</td><td>${esc(x.statut)}</td><td class="num">${money(x.solde)}</td></tr>`).join('') || '<tr><td colspan="3">Aucun compte</td></tr>')
      + `</tbody></table>`
      + docFooter(ent, true, c.nom_complet);
    return { title: `${kind === 'situation' ? 'Situation financière' : 'Attestation de solde'} — ${c.nom_complet}`, html };
  }

  if (kind === 'historique') {
    const html = docHeader(ent, 'Historique global des opérations du client', refCode(ent, 'HIS'), opName) + clientBlock
      + `<table><thead><tr><th>Date</th><th>Type</th><th>Description</th><th class="num">Montant</th></tr></thead><tbody>`
      + (trxs.map(t => `<tr><td>${fd(t.date_transaction)}</td><td>${esc(t.type_transaction)}</td><td>${esc(t.description || '—')}</td><td class="num">${money(t.montant)}</td></tr>`).join('') || '<tr><td colspan="4">Aucune transaction</td></tr>')
      + `</tbody></table>` + docFooter(ent, false, c.nom_complet);
    return { title: `Historique opérations — ${c.nom_complet}`, html };
  }

  if (kind === 'releve_comptes') {
    const html = docHeader(ent, 'Relevé consolidé de tous les comptes', refCode(ent, 'RELC'), opName) + clientBlock
      + comptes.map(cp => {
        const list = trxs.filter(t => t.compte_id === cp.id);
        return `<h3>Compte ${esc(cp.numero_compte_interne)} (${esc(cp.statut)}) — Solde actuel : ${money(cp.solde)}</h3>
          <table><thead><tr><th>Date</th><th>Opération</th><th>Description</th><th class="num">Montant</th></tr></thead><tbody>`
          + (list.map(t => `<tr><td>${fd(t.date_transaction)}</td><td>${esc(t.type_transaction)}</td><td>${esc(t.description || '—')}</td><td class="num">${money(t.montant)}</td></tr>`).join('') || '<tr><td colspan="4">Aucun mouvement</td></tr>')
          + `</tbody></table>`;
      }).join('')
      + docFooter(ent, true, c.nom_complet);
    return { title: `Relevé comptes — ${c.nom_complet}`, html };
  }

  if (kind === 'liste_credits') {
    const html = docHeader(ent, 'Liste des crédits du client', refCode(ent, 'CRD'), opName) + clientBlock
      + `<table><thead><tr><th>N° Prêt</th><th>Début</th><th>Fin</th><th>Statut</th><th class="num">Capital</th><th class="num">Total dû</th><th class="num">Reste</th></tr></thead><tbody>`
      + (prets.map(p => `<tr><td>${esc(p.numero_pret)}</td><td>${fd(p.date_debut)}</td><td>${fd(p.date_fin)}</td><td>${esc(p.statut)}</td><td class="num">${money(p.montant)}</td><td class="num">${money(p.montant_total)}</td><td class="num">${money(p.solde_restant)}</td></tr>`).join('') || '<tr><td colspan="7">Aucun crédit</td></tr>')
      + `</tbody></table>` + docFooter(ent, true, c.nom_complet);
    return { title: `Liste des crédits — ${c.nom_complet}`, html };
  }

  if (kind === 'remboursements') {
    const html = docHeader(ent, 'Historique des remboursements', refCode(ent, 'RMB'), opName) + clientBlock
      + `<table><thead><tr><th>Date</th><th>N° Prêt</th><th class="num">Capital</th><th class="num">Intérêt</th><th class="num">Total payé</th></tr></thead><tbody>`
      + (pays.map(py => {
        const pr = prets.find(x => x.id === py.pret_id);
        return `<tr><td>${fd(py.date_paiement)}</td><td>${esc(pr?.numero_pret || '—')}</td><td class="num">${money(py.capital_rembourse)}</td><td class="num">${money(py.interet_paye)}</td><td class="num">${money(py.montant)}</td></tr>`;
      }).join('') || '<tr><td colspan="5">Aucun paiement</td></tr>')
      + `</tbody></table>` + docFooter(ent, false, c.nom_complet);
    return { title: `Remboursements — ${c.nom_complet}`, html };
  }

  if (kind === 'quitus') {
    const hasActive = prets.some(p => ['DEMANDE', 'APPROUVE', 'EN_COURS', 'RETARD'].includes(p.statut));
    const paidOff = prets.filter(p => p.statut === 'REMBOURSE');
    const html = docHeader(ent, 'Attestation de remboursement intégral (Quitus)', refCode(ent, 'QUIT'), opName) + clientBlock
      + (hasActive
        ? `<div class="doc-watermark-provisional">Attention : ce client possède encore au moins un prêt actif ou en demande (encours : ${money(totalEncours)}).</div>`
        : `<p>Nous certifions que le client ci-dessus identifié s'est acquitté intégralement de l'ensemble de ses obligations de remboursement envers <strong>${esc(ent.nom)}</strong> à la date du <strong>${fd(today())}</strong>.</p>`)
      + `<table><thead><tr><th>N° Prêt soldé</th><th>Date début</th><th>Date fin</th><th class="num">Total remboursé</th></tr></thead><tbody>`
      + (paidOff.map(p => `<tr><td>${esc(p.numero_pret)}</td><td>${fd(p.date_debut)}</td><td>${fd(p.date_fin)}</td><td class="num">${money(p.montant_total)}</td></tr>`).join('') || '<tr><td colspan="4">Aucun prêt intégralement remboursé</td></tr>')
      + `</tbody></table>` + docFooter(ent, true, c.nom_complet);
    return { title: `Attestation remboursement intégral — ${c.nom_complet}`, html };
  }

  throw new Error('Modèle client inconnu');
}

// ==================== 4.2 DOCUMENTS COMPTES D'ÉPARGNE ====================
export function buildAccountDocument(kind, compteId, db, startIso = '', endIso = '') {
  const ent = db.entreprise;
  const cp = db.comptes.find(x => x.id === compteId);
  if (!cp) throw new Error('Compte introuvable');
  const cl = db.clients.find(x => x.id === cp.client_id);
  const tc = db.types_compte.find(x => x.id === cp.type_compte_id);
  const opName = db.user?.nom_complet || db.user?.username || '';
  const allTrx = db.transactions.filter(t => t.compte_id === cp.id)
    .sort((a, b) => String(a.date_transaction || '').localeCompare(String(b.date_transaction || '')));

  if (kind === 'livret') {
    const depInit = db.depots.find(d => d.compte_id === cp.id && d.description === 'Dépôt initial');
    const html = docHeader(ent, 'Livret d\'épargne officiel', refCode(ent, 'LIV'), opName)
      + `<div class="doc-box"><div class="doc-grid">
          <div><strong>Client :</strong> ${esc(cl?.nom_complet || '?')}</div>
          <div><strong>NIF / CIN :</strong> ${esc(cl?.nif_cin || '—')}</div>
          <div><strong>Numéro de compte :</strong> ${esc(cp.numero_compte_interne)}</div>
          <div><strong>Type de compte :</strong> ${esc(tc?.nom || '—')}</div>
          <div><strong>Date d'ouverture :</strong> ${fd(cp.date_ouverture)}</div>
          <div><strong>Statut :</strong> ${esc(cp.statut)}</div>
          <div><strong>Dépôt initial :</strong> ${money(depInit ? depInit.montant : 0)}</div>
          <div><strong>Frais d'ouverture :</strong> ${money(tc?.frais_ouv || 0)}</div>
          <div><strong>Taux annuel :</strong> ${tc ? tc.taux + ' %' : '—'}</div>
          <div><strong>Solde actuel :</strong> <strong>${money(cp.solde)}</strong></div>
        </div></div>`
      + `<h3>Dernières écritures du livret</h3><table><thead><tr><th>Date</th><th>Type</th><th>Description</th><th class="num">Montant</th></tr></thead><tbody>`
      + (allTrx.slice(-15).map(t => `<tr><td>${fd(t.date_transaction)}</td><td>${esc(t.type_transaction)}</td><td>${esc(t.description || '—')}</td><td class="num">${money(t.montant)}</td></tr>`).join('') || '<tr><td colspan="4">Aucune écriture</td></tr>')
      + `</tbody></table>`
      + docFooter(ent, true, cl?.nom_complet || '');
    return { title: `Livret d'épargne — ${cp.numero_compte_interne}`, html };
  }

  if (kind === 'releve') {
    const sDate = startIso || '';
    const eDate = endIso || '';
    const before = allTrx.filter(t => sDate && String(t.date_transaction).slice(0, 10) < sDate);
    const inRange = allTrx.filter(t => {
      const d = String(t.date_transaction || '').slice(0, 10);
      if (sDate && d < sDate) return false;
      if (eDate && d > eDate) return false;
      return true;
    });
    let soldeCourant = r2(before.reduce((s, t) => s + (+t.montant || 0), 0));
    const soldeInitial = soldeCourant;
    let totalCredit = 0, totalDebit = 0;

    const rowsHtml = inRange.map(t => {
      const m = +t.montant || 0;
      const credit = m > 0 ? m : 0;
      const debit = m < 0 ? Math.abs(m) : 0;
      totalCredit = r2(totalCredit + credit);
      totalDebit = r2(totalDebit + debit);
      soldeCourant = r2(soldeCourant + m);
      return `<tr>
        <td>${fd(t.date_transaction)}</td>
        <td>${esc(String(t.id || '').slice(0, 8).toUpperCase())}</td>
        <td>${esc(t.type_transaction)}</td>
        <td>${esc(t.description || '—')}</td>
        <td class="num">${debit ? money(debit) : '—'}</td>
        <td class="num">${credit ? money(credit) : '—'}</td>
        <td class="num"><strong>${money(soldeCourant)}</strong></td>
      </tr>`;
    }).join('');

    const html = docHeader(ent, 'Relevé de compte d\'épargne', refCode(ent, 'REL'), opName)
      + `<div class="doc-box"><div class="doc-grid">
          <div><strong>Titulaire :</strong> ${esc(cl?.nom_complet || '?')}</div>
          <div><strong>Numéro de compte :</strong> ${esc(cp.numero_compte_interne)}</div>
          <div><strong>Produit :</strong> ${esc(tc?.nom || '—')}</div>
          <div><strong>Période :</strong> ${sDate ? fd(sDate) : 'Origine'} → ${eDate ? fd(eDate) : fd(today())}</div>
          <div><strong>Solde initial période :</strong> ${money(soldeInitial)}</div>
          <div><strong>Solde final période :</strong> <strong>${money(soldeCourant)}</strong></div>
        </div></div>`
      + `<table><thead><tr><th>Date</th><th>Réf.</th><th>Type</th><th>Description</th><th class="num">Débit</th><th class="num">Crédit</th><th class="num">Solde</th></tr></thead><tbody>`
      + (rowsHtml || '<tr><td colspan="7">Aucune opération sur cette période</td></tr>')
      + `</tbody></table>`
      + `<div class="doc-box"><div class="doc-grid">
          <div><strong>Total crédits :</strong> ${money(totalCredit)}</div>
          <div><strong>Total débits :</strong> ${money(totalDebit)}</div>
        </div></div>`
      + docFooter(ent, true, cl?.nom_complet || '');
    return { title: `Relevé — ${cp.numero_compte_interne}`, html };
  }

  if (kind === 'solde') {
    const html = docHeader(ent, 'Attestation de solde bancaire', refCode(ent, 'SLD'), opName)
      + `<p>Nous certifions qu'à la date du <strong>${fd(today())}</strong>, le compte ci-après ouvert dans les livres de <strong>${esc(ent.nom)}</strong> présente les caractéristiques suivantes :</p>`
      + `<div class="doc-box"><div class="doc-grid">
          <div><strong>Titulaire :</strong> ${esc(cl?.nom_complet || '?')}</div>
          <div><strong>NIF / CIN :</strong> ${esc(cl?.nif_cin || '—')}</div>
          <div><strong>N° Compte :</strong> ${esc(cp.numero_compte_interne)}</div>
          <div><strong>Statut :</strong> ${esc(cp.statut)}</div>
          <div><strong>Solde disponible :</strong> <strong>${money(cp.solde)}</strong></div>
        </div></div>`
      + docFooter(ent, true, cl?.nom_complet || '');
    return { title: `Attestation de solde — ${cp.numero_compte_interne}`, html };
  }

  throw new Error('Modèle compte inconnu');
}

// ==================== 4.3 REÇUS D'OPÉRATIONS (A4 + 58mm/80mm) ====================
export function buildReceiptDocument({ title, refTag, amount, clientName, accountNum, loanNum, opDate, description, details = [], operatorName = '', provisional = false }, db) {
  const ent = db.entreprise;
  const ref = refCode(ent, refTag || 'REC');
  const html = docHeader(ent, title, ref, operatorName)
    + `<div class="doc-box"><div class="doc-grid">
        <div><strong>Client :</strong> ${esc(clientName || '—')}</div>
        ${accountNum ? `<div><strong>Compte :</strong> ${esc(accountNum)}</div>` : ''}
        ${loanNum ? `<div><strong>Prêt :</strong> ${esc(loanNum)}</div>` : ''}
        <div><strong>Date opération :</strong> ${fd(opDate || today())}</div>
        <div><strong>Montant :</strong> <strong style="font-size:12pt">${money(amount)}</strong></div>
        ${details.map(([k, v]) => `<div><strong>${esc(k)} :</strong> ${esc(v)}</div>`).join('')}
        <div><strong>Motif / Note :</strong> ${esc(description || '—')}</div>
      </div></div>`
    + docFooter(ent, !provisional, clientName || '');
  return { title, html, allowThermal: true, provisional };
}

// ==================== 4.4 DOCUMENTS CRÉDITS (8 modèles A–H) ====================
export function buildLoanDocument(kind, pretId, db) {
  const ent = db.entreprise;
  const p = db.prets.find(x => x.id === pretId);
  if (!p) throw new Error('Prêt introuvable');
  const cl = db.clients.find(x => x.id === p.client_id);
  const cp = db.comptes.find(x => x.id === p.compte_id);
  const tp = db.types_pret.find(x => x.id === p.type_pret_id);
  const gars = db.garanties.filter(g => g.pret_id === p.id);
  const echs = db.echeances.filter(e => e.pret_id === p.id).sort((a, b) => a.numero_echeance - b.numero_echeance);
  const pays = db.paiements_pret.filter(x => x.pret_id === p.id).sort((a, b) => String(a.date_paiement).localeCompare(String(b.date_paiement)));
  const opName = db.user?.nom_complet || db.user?.username || '';
  const totalPaye = r2(pays.reduce((s, x) => s + (+x.montant || 0), 0));
  const netDecaisse = r2((+p.montant || 0) - (+p.frais_dossier || 0));

  const loanMeta = `<div class="doc-box"><div class="doc-grid">
    <div><strong>Client :</strong> ${esc(cl?.nom_complet || '?')}</div>
    <div><strong>NIF / CIN :</strong> ${esc(cl?.nif_cin || '—')}</div>
    <div><strong>Téléphone :</strong> ${esc(cl?.telephone || '—')}</div>
    <div><strong>Profession :</strong> ${esc(cl?.profession || '—')}</div>
    <div><strong>Numéro de prêt :</strong> ${esc(p.numero_pret)}</div>
    <div><strong>Produit :</strong> ${esc(tp?.nom || '—')}</div>
    <div><strong>Compte épargne associé :</strong> ${esc(cp?.numero_compte_interne || '—')}</div>
    <div><strong>Statut :</strong> ${esc(p.statut)}</div>
  </div></div>`;

  if (kind === 'dossier') {
    const urg = getEmergencyContactInfo(cl);
    const urgDossierBlock = urg.hasData
      ? `<h3>Contact d'urgence du demandeur</h3><div class="doc-box doc-emergency"><div class="doc-grid">
          <div><strong>Nom complet :</strong> ${esc(urg.nom || '—')}</div>
          <div><strong>Lien :</strong> ${esc(formatEmergencyRelation(urg.lien))}</div>
          <div><strong>Téléphone principal :</strong> ${esc(urg.telephone || '—')}</div>
          <div><strong>Téléphone secondaire :</strong> ${esc(urg.telephone_secondaire || '—')}</div>
          <div><strong>Adresse :</strong> ${esc(urg.adresse || '—')}</div>
          <div><strong>Consentement :</strong> ${urg.consentement ? 'Autorisé' : 'Non confirmé'}</div>
        </div></div>`
      : '';
    const html = docHeader(ent, 'Dossier de demande de crédit', refCode(ent, 'DEM'), opName) + loanMeta + urgDossierBlock
      + `<div class="doc-box"><div class="doc-grid">
          <div><strong>Montant demandé :</strong> ${money(p.montant)}</div>
          <div><strong>Taux mensuel :</strong> ${p.taux_interet_mensuel} %</div>
          <div><strong>Durée :</strong> ${p.duree_mois} mois</div>
          <div><strong>Frais de dossier :</strong> ${money(p.frais_dossier)}</div>
          <div><strong>Mensualité estimée :</strong> ${money(p.mensualite)}</div>
          <div><strong>Date de demande :</strong> ${fd(p.created_at || p.date_debut)}</div>
          ${p.motif_credit ? `<div><strong>Motif :</strong> ${esc(p.motif_credit)}</div>` : ''}
          ${p.revenus_mensuels ? `<div><strong>Revenus déclarés :</strong> ${money(p.revenus_mensuels)}</div>` : ''}
          ${p.charges_mensuelles ? `<div><strong>Charges déclarées :</strong> ${money(p.charges_mensuelles)}</div>` : ''}
        </div></div>`
      + `<h3>Garanties proposées</h3><table><thead><tr><th>Type</th><th>Description</th><th class="num">Valeur déclarée</th></tr></thead><tbody>`
      + (gars.map(g => `<tr><td>${esc(g.type)}</td><td>${esc(g.description || '—')}</td><td class="num">${money(g.valeur)}</td></tr>`).join('') || '<tr><td colspan="3">Aucune garantie enregistrée</td></tr>')
      + `</tbody></table>`
      + (p.commentaire_agent ? `<div class="doc-box"><strong>Commentaires de l'agent :</strong><br>${esc(p.commentaire_agent)}</div>` : '')
      + docFooter(ent, true, cl?.nom_complet || '');
    return { title: `Dossier crédit — ${p.numero_pret}`, html };
  }

  if (kind === 'contrat') {
    const html = docHeader(ent, 'Contrat de prêt', `CTR-${p.numero_pret}`, opName) + loanMeta
      + `<h3>Conditions financières du prêt</h3>
        <div class="doc-box"><div class="doc-grid">
          <div><strong>Capital accordé :</strong> ${money(p.montant)}</div>
          <div><strong>Taux d'intérêt mensuel :</strong> ${p.taux_interet_mensuel} % (intérêt simple)</div>
          <div><strong>Durée :</strong> ${p.duree_mois} mois</div>
          <div><strong>Montant des intérêts :</strong> ${money(p.montant_interet)}</div>
          <div><strong>Montant total à rembourser :</strong> <strong>${money(p.montant_total)}</strong></div>
          <div><strong>Mensualité :</strong> <strong>${money(p.mensualite)}</strong></div>
          <div><strong>Frais de dossier retenus :</strong> ${money(p.frais_dossier)}</div>
          <div><strong>Montant net décaissé :</strong> ${money(netDecaisse)}</div>
          <div><strong>Date de décaissement :</strong> ${fd(p.date_decaissement || p.date_debut)}</div>
          <div><strong>Date d'échéance finale :</strong> ${fd(p.date_fin)}</div>
        </div></div>`
      + `<div class="doc-box" style="font-size:9.5pt">
          <strong>Obligations et clauses contractuelles :</strong>
          <ol style="margin:6px 0 0 18px;padding:0">
            <li>L'emprunteur reconnaît avoir reçu le montant net de <strong>${money(netDecaisse)}</strong> après retenue des frais de dossier de <strong>${money(p.frais_dossier)}</strong>.</li>
            <li>Le remboursement s'effectue selon l'échéancier convenu pour un montant total de <strong>${money(p.montant_total)}</strong>, imputé prioritairement sur les intérêts puis sur le capital.</li>
            <li>Tout retard de paiement au-delà de la date d'échéance entraîne le classement du dossier en retard et suspend l'octroi de tout nouveau crédit jusqu'à régularisation complète.</li>
            <li>Les garanties associées au présent contrat demeurent affectées à la sûreté du remboursement intégral du prêt.</li>
          </ol>
        </div>`
      + `<div style="margin-top:14px;font-size:9pt">Témoin(s) : _____________________________________________</div>`
      + docFooter(ent, true, cl?.nom_complet || '');
    return { title: `Contrat de prêt — ${p.numero_pret}`, html };
  }

  if (kind === 'amortissement') {
    let cumScheduled = 0;
    const html = docHeader(ent, 'Tableau d\'amortissement', refCode(ent, 'AMO'), opName) + loanMeta
      + `<table><thead><tr><th>#</th><th>Date</th><th class="num">Capital</th><th class="num">Intérêt</th><th class="num">À payer</th><th class="num">Payé</th><th class="num">Solde restant</th><th>Statut</th></tr></thead><tbody>`
      + echs.map(e => {
        cumScheduled = r2(cumScheduled + (+e.montant_echeance || 0));
        const paidOnRow = e.statut === 'PAYE'
          ? e.montant_echeance
          : Math.max(0, Math.min(+e.montant_echeance || 0, r2(totalPaye - (cumScheduled - (+e.montant_echeance || 0)))));
        return `<tr>
          <td>${e.numero_echeance}</td>
          <td>${fd(e.date_echeance)}</td>
          <td class="num">${money(e.capital)}</td>
          <td class="num">${money(e.interet)}</td>
          <td class="num">${money(e.montant_echeance)}</td>
          <td class="num">${money(paidOnRow)}</td>
          <td class="num">${money(e.solde_restant)}</td>
          <td>${esc(e.statut)}</td>
        </tr>`;
      }).join('')
      + `</tbody></table>` + docFooter(ent, true, cl?.nom_complet || '');
    return { title: `Amortissement — ${p.numero_pret}`, html };
  }

  if (kind === 'decaissement') {
    const html = docHeader(ent, 'Attestation de décaissement', refCode(ent, 'DEC'), opName) + loanMeta
      + `<div class="doc-box"><div class="doc-grid">
          <div><strong>Montant approuvé :</strong> ${money(p.montant)}</div>
          <div><strong>Frais de dossier retenus :</strong> ${money(p.frais_dossier)}</div>
          <div><strong>Montant net remis au client :</strong> <strong style="font-size:12pt">${money(netDecaisse)}</strong></div>
          <div><strong>Date de décaissement :</strong> ${fd(p.date_decaissement || p.date_debut)}</div>
        </div></div>`
      + docFooter(ent, true, cl?.nom_complet || '');
    return { title: `Attestation décaissement — ${p.numero_pret}`, html, allowThermal: true };
  }

  if (kind === 'recu_remboursement') {
    const lastPay = pays[pays.length - 1];
    return buildReceiptDocument({
      title: 'Reçu de remboursement de prêt',
      refTag: 'PAY',
      amount: lastPay ? lastPay.montant : 0,
      clientName: cl?.nom_complet || '?',
      loanNum: p.numero_pret,
      opDate: lastPay ? lastPay.date_paiement : today(),
      description: lastPay?.description || 'Remboursement d\'échéance',
      details: [
        ['Capital remboursé', money(lastPay ? lastPay.capital_rembourse : 0)],
        ['Intérêt payé', money(lastPay ? lastPay.interet_paye : 0)],
        ['Nouveau solde restant', money(p.solde_restant)],
      ],
      operatorName: opName,
    }, db);
  }

  if (kind === 'fin_pret') {
    const html = docHeader(ent, 'Attestation de remboursement intégral de prêt', refCode(ent, 'END'), opName) + loanMeta
      + (p.statut !== 'REMBOURSE'
        ? `<div class="doc-watermark-provisional">Ce prêt n'est pas encore soldé (statut : ${esc(p.statut)}, reste dû : ${money(p.solde_restant)}).</div>`
        : `<p>Nous attestons que le prêt <strong>${esc(p.numero_pret)}</strong> d'un montant total de <strong>${money(p.montant_total)}</strong> a été intégralement remboursé en date du <strong>${fd(pays[pays.length - 1]?.date_paiement || today())}</strong>.</p>`)
      + docFooter(ent, true, cl?.nom_complet || '');
    return { title: `Fin de prêt — ${p.numero_pret}`, html };
  }

  if (kind === 'situation_credit') {
    const html = docHeader(ent, 'État de situation du crédit', refCode(ent, 'STC'), opName) + loanMeta
      + `<div class="doc-box"><div class="doc-grid">
          <div><strong>Total dû contractuel :</strong> ${money(p.montant_total)}</div>
          <div><strong>Total déjà payé :</strong> ${money(totalPaye)}</div>
          <div><strong>Solde restant à payer :</strong> <strong>${money(p.solde_restant)}</strong></div>
          <div><strong>Échéances payées :</strong> ${echs.filter(e => e.statut === 'PAYE').length} / ${echs.length}</div>
          <div><strong>Échéances en retard :</strong> ${echs.filter(e => e.statut !== 'PAYE' && e.date_echeance < today()).length}</div>
        </div></div>`
      + `<h3>Paiements effectués</h3><table><thead><tr><th>Date</th><th class="num">Capital</th><th class="num">Intérêt</th><th class="num">Total</th></tr></thead><tbody>`
      + (pays.map(py => `<tr><td>${fd(py.date_paiement)}</td><td class="num">${money(py.capital_rembourse)}</td><td class="num">${money(py.interet_paye)}</td><td class="num">${money(py.montant)}</td></tr>`).join('') || '<tr><td colspan="4">Aucun paiement</td></tr>')
      + `</tbody></table>` + docFooter(ent, true, cl?.nom_complet || '');
    return { title: `Situation crédit — ${p.numero_pret}`, html };
  }

  if (kind === 'avis_echeance') {
    const dues = echs.filter(e => e.statut !== 'PAYE');
    const next = dues[0];
    const html = docHeader(ent, 'Avis d\'échéance et rappel de paiement', refCode(ent, 'AVS'), opName) + loanMeta
      + (next
        ? `<div class="doc-box">
            <p style="margin:0 0 8px">Cher(ère) <strong>${esc(cl?.nom_complet || '')}</strong>, nous vous rappelons votre prochaine échéance sur le prêt <strong>${esc(p.numero_pret)}</strong> :</p>
            <div class="doc-grid">
              <div><strong>Échéance # :</strong> ${next.numero_echeance}</div>
              <div><strong>Date limite :</strong> ${fd(next.date_echeance)}</div>
              <div><strong>Montant de l'échéance :</strong> <strong>${money(next.montant_echeance)}</strong></div>
              <div><strong>Solde restant total :</strong> ${money(p.solde_restant)}</div>
            </div>
          </div>`
        : `<p>Aucune échéance impayée sur ce dossier.</p>`)
      + `<table><thead><tr><th>#</th><th>Date échéance</th><th class="num">Montant</th><th>Statut</th></tr></thead><tbody>`
      + dues.map(e => `<tr><td>${e.numero_echeance}</td><td>${fd(e.date_echeance)}</td><td class="num">${money(e.montant_echeance)}</td><td>${esc(e.date_echeance < today() ? 'EN RETARD' : e.statut)}</td></tr>`).join('')
      + `</tbody></table>` + docFooter(ent, true, cl?.nom_complet || '');
    return { title: `Avis d'échéance — ${p.numero_pret}`, html };
  }

  throw new Error('Modèle prêt inconnu');
}
