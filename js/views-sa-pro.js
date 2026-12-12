import {
  computeBillingStats,
  computeOnboardingProgress,
  computeSaProOverview,
  detectSecurityFindings,
  EXTERNAL_LIMITATIONS,
  filterAuditLogs,
  paginateList,
  SA_PRO_MODULES,
} from './sa-pro-logic.js';
import { OFFICIAL_24H_INCIDENT_NOTICE, RECON_LABELS, RECON_STATUS } from './reconciliation.js';
import { empty, esc, fd, fdt, ico, money, statutBadge, today } from './utils.js';

function entName(SA, entId) {
  if (!entId) return 'Plateforme globale';
  const e = (SA?.entreprises || []).find(x => x.id === entId);
  return e ? e.nom : 'Entreprise';
}

function sevBadge(v) {
  const k = String(v || '').toUpperCase();
  const cls = {
    CRITIQUE: 'red', HAUTE: 'red', ELEVE: 'red', URGENTE: 'red',
    MOYENNE: 'or', MOYEN: 'or', EN_ANALYSE: 'or', EN_ATTENTE_CLIENT: 'or',
    OUVERT: 'blue', OUVERTE: 'blue', EN_COURS: 'blue', PLANIFIE: 'blue',
    OK: 'green', RESOLU: 'green', RESOLUE: 'green', VALIDE: 'green', TERMINE: 'green',
    BASSE: '', FAIBLE: '', FERME: '', IGNOREE: '',
  }[k] || '';
  return `<span class="badge ${cls}">${esc(k)}</span>`;
}

export function renderTenantNoticesBanner(notices, userRole = '') {
  if (!notices) return '';
  const items = [];
  const refNowMs = notices.server_now ? new Date(notices.server_now).getTime() : Date.now();
  if (notices.maintenance) {
    const m = notices.maintenance;
    items.push(`<div class="alert danger"><b>Maintenance plateforme en cours — ${esc(m.titre)}</b>${m.notes ? `<br>${esc(m.notes)}` : ''}${m.fin_prevue ? `<small>Fin prévue : ${fdt(m.fin_prevue)}</small>` : ''}</div>`);
  }
  const activeAnnouncements = (notices.announcements || []).filter(a => {
    if (Array.isArray(a.target_roles) && userRole && !a.target_roles.includes(userRole)) return false;
    if (a.expires_at) {
      const expMs = new Date(a.expires_at).getTime();
      if (!Number.isNaN(expMs) && expMs <= refNowMs) return false;
    }
    return true;
  });
  for (const a of activeAnnouncements.slice(0, 3)) {
    const isImp = Boolean(a.is_important || a.type_message === 'ALERTE');
    const cls = a.type_message === 'ALERTE' || a.type_message === 'MAINTENANCE' ? 'warning' : 'success';
    items.push(`<div class="alert ${cls}" style="line-height:1.45">
      <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:6px">
        ${isImp ? '<span class="badge red">ANNONCE IMPORTANTE</span>' : `<span class="badge">${esc(a.type_message)}</span>`}
        <b>${esc(a.titre)}</b>
      </div>
      <div style="white-space:pre-line">${esc(a.contenu)}</div>
      <small style="display:block;margin-top:8px;opacity:0.85">Publié le ${fdt(a.created_at)}${a.expires_at ? ` · Expire automatiquement le ${fdt(a.expires_at)}` : ''}</small>
    </div>`);
  }
  return items.join('');
}

function renderOverviewTab(saPro, SA, td) {
  const o = computeSaProOverview(SA, saPro, td);
  const planRows = Object.entries(o.planDist);

  return `
    <div class="grid">
      <div class="card hero-kpi"><small>Institutions totales</small><b class="n">${o.entreprisesTotal}</b><small>${o.entreprisesActives} actives · ${o.entreprisesSuspendues} suspendues</small></div>
      <div class="card"><small>Utilisateurs globaux</small><b class="n">${o.usersActifs} / ${o.usersTotal}</b><small>actifs / total</small></div>
      <div class="card"><small>Épargne agrégée</small><b class="n green">${money(o.epargneTotale)}</b><small>${o.comptesTotal} comptes · ${o.clientsTotal} clients</small></div>
      <div class="card"><small>Encours prêts globaux</small><b class="n red">${money(o.encoursPrets)}</b></div>

      <div class="card"><small>Contrats expirés / &le;30j</small><b class="n ${o.entreprisesExpirees ? 'red' : 'or'}">${o.entreprisesExpirees} / ${o.entreprisesExpirationProche}</b></div>
      <div class="card"><small>Tickets support ouverts</small><b class="n ${o.ticketsOuverts ? 'or' : 'green'}">${o.ticketsOuverts}</b></div>
      <div class="card"><small>Incidents / Alertes sécu</small><b class="n ${(o.incidentsActifs + o.alertesSecurite) ? 'red' : 'green'}">${o.incidentsActifs} / ${o.alertesSecurite}</b></div>
      <div class="card"><small>Factures en attente</small><b class="n ${o.facturesImpayees ? 'or' : 'green'}">${o.facturesImpayees} (${money(o.montantImpaye)})</b></div>
    </div>

    <div class="grid-charts">
      <div class="card">
        <h3 style="margin-top:0">Répartition par plan d'abonnement</h3>
        ${planRows.map(([plan, count]) => `<div class="stat-row"><span class="k">${esc(plan)}</span><span class="v">${count} institution(s)</span></div>`).join('') || empty('Aucune institution')}
        <div class="stat-row"><span class="k">Onboarding en cours</span><span class="v">${o.onboardingEnCours}</span></div>
        <div class="stat-row"><span class="k">Feature flags actifs</span><span class="v">${o.flagsActifs}</span></div>
        <div class="stat-row"><span class="k">Annonces actives</span><span class="v">${o.annoncesActives}</span></div>
        <div class="stat-row"><span class="k">Mode maintenance</span><span class="v">${o.maintenanceActive ? '<span class="red">ACTIF</span>' : 'Inactif'}</span></div>
      </div>

      <div class="card">
        <h3 style="margin-top:0">Top institutions (volume d'épargne)</h3>
        ${o.topEntreprises.map(e => `<a class="row" href="#/entreprise/${esc(e.id)}">
          <div><b>${esc(e.nom)}</b>${statutBadge(e.actif ? 'ACTIF' : 'SUSPENDU')}<small>${esc(e.plan || 'STANDARD')} · ${e.nb_clients || 0} clients</small></div>
          <div class="amt green">${money(e.epargne || 0)}</div>
        </a>`).join('') || empty('Aucune donnée')}
      </div>
    </div>

    <div class="acts">
      <button type="button" class="btn" data-a="sapro_health">Lancer un diagnostic DB</button>
      <button type="button" class="btn alt" data-a="sapro_tab" data-id="security">Voir le centre de sécurité</button>
      <button type="button" class="btn alt" data-a="sapro_tab" data-id="support">Tickets support (${o.ticketsOuverts})</button>
      <button type="button" class="btn alt" data-a="sapro_tab" data-id="audit">Audit global avancé</button>
    </div>`;
}

function renderHealthTab(saPro, SA) {
  const checks = saPro.checks || [];
  const last = checks[0] || null;
  const fStat = saPro.incStatut || 'TOUS';
  const incidents = (saPro.incidents || []).filter(i => fStat === 'TOUS' || i.statut === fStat);

  return `
    <div class="alert warning">${esc(EXTERNAL_LIMITATIONS.infraCpuRam)}</div>
    <div class="kpi">
      <div class="card"><small>Dernier diagnostic DB</small><b class="n ${last?.status === 'OK' ? 'green' : ''}">${last ? esc(last.status) : 'Aucun'}</b></div>
      <div class="card"><small>Latence SQL mesurée</small><b class="n">${last ? `${last.latency_ms} ms` : '—'}</b></div>
      <div class="card"><small>Incidents actifs</small><b class="n red">${(saPro.incidents || []).filter(i => ['OUVERT', 'EN_COURS'].includes(i.statut)).length}</b></div>
      <div class="card"><small>Version PostgreSQL</small><b class="n" style="font-size:0.88rem">${esc(last?.details_json?.postgres_version || '—')}</b></div>
    </div>

    <div class="bar">
      <button type="button" class="btn" data-a="sapro_health">Exécuter diagnostic DB réel</button>
      <button type="button" class="btn alt" data-a="sapro_incnew">+ Déclarer un incident</button>
      <select data-saprof="incStatut" style="max-width:200px">
        ${['TOUS', 'OUVERT', 'EN_COURS', 'RESOLU', 'FERME'].map(s => `<option value="${s}" ${fStat === s ? 'selected' : ''}>${s}</option>`).join('')}
      </select>
    </div>

    <h2>Journal des incidents (${incidents.length})</h2>
    ${incidents.map(i => `<div class="row wrap">
      <div style="flex:1;min-width:240px">
        <b>${esc(i.titre)}</b>${sevBadge(i.severite)}${sevBadge(i.statut)}
        <small>${esc(entName(SA, i.entreprise_id))} · ${fdt(i.created_at)}</small>
        ${i.description ? `<small style="color:var(--tx)">${esc(i.description)}</small>` : ''}
        ${i.resolution ? `<small class="green">Résolution : ${esc(i.resolution)}</small>` : ''}
      </div>
      <div class="acts" style="margin:0">
        ${i.statut === 'OUVERT' ? `<button type="button" class="btn sm alt" data-a="sapro_incstat" data-id="${esc(i.id)}" data-statut="EN_COURS">Prendre en charge</button>` : ''}
        ${['OUVERT', 'EN_COURS'].includes(i.statut) ? `<button type="button" class="btn sm green" data-a="sapro_incstat" data-id="${esc(i.id)}" data-statut="RESOLU">Résoudre</button>` : ''}
        ${i.statut === 'RESOLU' ? `<button type="button" class="btn sm alt" data-a="sapro_incstat" data-id="${esc(i.id)}" data-statut="FERME">Fermer</button>` : ''}
      </div>
    </div>`).join('') || empty('Aucun incident enregistré')}

    <h2>Historique des contrôles DB (${checks.length})</h2>
    ${checks.slice(0, 10).map(c => `<div class="row">
      <div><b>${esc(c.check_type)}</b>${sevBadge(c.status)}<small>${fdt(c.created_at)}</small></div>
      <div class="amt">${c.latency_ms} ms</div>
    </div>`).join('') || empty('Aucun diagnostic exécuté')}`;
}

function renderSecurityTab(saPro, SA, td) {
  const snap = saPro.securitySnapshot || {};
  const findings = detectSecurityFindings(SA, td);
  const fStat = saPro.secStatut || 'TOUS';
  const alerts = (saPro.securityAlerts || []).filter(a => fStat === 'TOUS' || a.statut === fStat);
  const roleChanges = Array.isArray(snap.changements_roles_recents) ? snap.changements_roles_recents : [];

  return `
    <div class="alert warning">${esc(EXTERNAL_LIMITATIONS.authLogs)}</div>
    <div class="kpi">
      <div class="card"><small>Alertes sécurité ouvertes</small><b class="n red">${snap.alertes_ouvertes ?? (saPro.securityAlerts || []).filter(a => a.statut === 'OUVERTE').length}</b></div>
      <div class="card"><small>Anomalies détectées</small><b class="n ${findings.length ? 'or' : 'green'}">${findings.length}</b></div>
      <div class="card"><small>Utilisateurs désactivés</small><b class="n">${snap.users_desactives ?? (SA.users || []).filter(u => !u.actif).length}</b></div>
      <div class="card"><small>Tables sa_pro_* sous RLS</small><b class="n green">${snap.rls_tables_sa_pro ?? (saPro.schemaReady ? 13 : 0)}</b></div>
    </div>

    <h2>Contrôles automatiques de conformité (${findings.length})</h2>
    ${findings.map(f => `<div class="row">
      <div><b>${esc(f.categorie)}</b>${sevBadge(f.niveau)}<small style="color:var(--tx)">${esc(f.message)}</small></div>
    </div>`).join('') || '<div class="alert success">Aucune anomalie structurelle détectée sur les entreprises, quotas et rôles.</div>'}

    <div class="bar" style="margin-top:14px">
      <h2 style="margin:0;flex:1">Alertes sécurité enregistrées (${alerts.length})</h2>
      <select data-saprof="secStatut" style="max-width:190px">
        ${['TOUS', 'OUVERTE', 'EN_ANALYSE', 'RESOLUE', 'IGNOREE'].map(s => `<option value="${s}" ${fStat === s ? 'selected' : ''}>${s}</option>`).join('')}
      </select>
      <button type="button" class="btn" data-a="sapro_secnew">+ Nouvelle alerte sécurité</button>
    </div>

    ${alerts.map(a => `<div class="row wrap">
      <div style="flex:1;min-width:240px">
        <b>${esc(a.titre)}</b>${sevBadge(a.niveau)}${sevBadge(a.statut)}<span class="badge">${esc(a.categorie)}</span>
        <small>${esc(entName(SA, a.entreprise_id))} · ${fdt(a.created_at)}</small>
        ${a.details ? `<small style="color:var(--tx)">${esc(a.details)}</small>` : ''}
      </div>
      <div class="acts" style="margin:0">
        ${a.statut === 'OUVERTE' ? `<button type="button" class="btn sm alt" data-a="sapro_secstat" data-id="${esc(a.id)}" data-statut="EN_ANALYSE">Analyser</button>` : ''}
        ${['OUVERTE', 'EN_ANALYSE'].includes(a.statut) ? `<button type="button" class="btn sm green" data-a="sapro_secstat" data-id="${esc(a.id)}" data-statut="RESOLUE">Résoudre</button><button type="button" class="btn sm alt" data-a="sapro_secstat" data-id="${esc(a.id)}" data-statut="IGNOREE">Ignorer</button>` : ''}
      </div>
    </div>`).join('') || empty('Aucune alerte enregistrée')}

    <h2>Derniers changements de rôles / utilisateurs (${roleChanges.length})</h2>
    ${roleChanges.map(rc => `<div class="row">
      <div><b>${esc(rc.username || 'Système')}</b><small style="color:var(--tx)">${esc(rc.details || rc.action)}</small><small>${fdt(rc.created_at)}</small></div>
    </div>`).join('') || empty('Aucun mouvement de rôle récent dans audit_log')}`;
}

function renderBillingTab(saPro, SA) {
  const q = String(saPro.billQ || '').trim().toLowerCase();
  const st = saPro.billStatut || 'TOUS';
  const all = saPro.billing || [];
  const stats = computeBillingStats(all);
  const filtered = all.filter(b => {
    if (st !== 'TOUS' && b.statut !== st) return false;
    if (q) {
      const en = entName(SA, b.entreprise_id).toLowerCase();
      if (![b.reference, b.plan, b.mode_paiement, en].some(x => String(x || '').toLowerCase().includes(q))) return false;
    }
    return true;
  });

  return `
    <div class="alert warning">${esc(EXTERNAL_LIMITATIONS.paymentGateway)}</div>
    <div class="kpi">
      <div class="card"><small>Encaissements validés</small><b class="n green">${money(stats.totalPaid)}</b><small>${stats.paidCount} facture(s)</small></div>
      <div class="card"><small>En attente</small><b class="n or">${money(stats.totalPending)}</b><small>${stats.pendingCount} facture(s)</small></div>
      <div class="card"><small>En retard</small><b class="n red">${money(stats.totalOverdue)}</b><small>${stats.overdueCount} facture(s)</small></div>
      <div class="card"><small>Total écritures</small><b class="n">${stats.totalCount}</b></div>
    </div>

    <div class="bar">
      <input data-saprof="billQ" placeholder="Rechercher référence, institution, plan…" value="${esc(saPro.billQ || '')}">
      <select data-saprof="billStatut" style="max-width:190px">
        ${['TOUS', 'EN_ATTENTE', 'PAYE', 'EN_RETARD', 'ANNULE'].map(s => `<option value="${s}" ${st === s ? 'selected' : ''}>${s}</option>`).join('')}
      </select>
      <button type="button" class="btn" data-a="sapro_billnew">+ Nouvelle facture</button>
      <button type="button" class="btn alt" data-a="sapro_billcsv">${ico('download', 16)} Export CSV</button>
    </div>

    <div class="card">
      <div class="table-wrap"><table>
        <thead><tr><th>Référence</th><th>Institution</th><th>Plan</th><th>Période</th><th class="num">Montant</th><th>Statut</th><th>Actions</th></tr></thead>
        <tbody>
          ${filtered.map(b => `<tr>
            <td><b>${esc(b.reference)}</b></td>
            <td>${esc(entName(SA, b.entreprise_id))}</td>
            <td>${esc(b.plan)}</td>
            <td>${fd(b.periode_debut)}${b.periode_fin ? ` → ${fd(b.periode_fin)}` : ''}</td>
            <td class="num"><b>${r2Display(b.montant)} ${esc(b.devise || 'HTG')}</b></td>
            <td>${statutBadge(b.statut)}</td>
            <td>
              <div class="acts" style="margin:0">
                ${b.statut !== 'PAYE' && b.statut !== 'ANNULE' ? `<button type="button" class="btn sm green" data-a="sapro_billstat" data-id="${esc(b.id)}" data-statut="PAYE">Marquer payé</button>` : ''}
                ${b.statut === 'EN_ATTENTE' ? `<button type="button" class="btn sm alt" data-a="sapro_billstat" data-id="${esc(b.id)}" data-statut="EN_RETARD">En retard</button>` : ''}
                <button type="button" class="btn sm alt" data-a="sapro_billedit" data-id="${esc(b.id)}">Éditer</button>
              </div>
            </td>
          </tr>`).join('') || '<tr><td colspan="7">Aucune écriture de facturation</td></tr>'}
        </tbody>
      </table></div>
    </div>`;
}

function r2Display(n) {
  return (Math.round((+n || 0) * 100) / 100).toLocaleString('fr-FR', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

function renderSupportTab(saPro, SA) {
  const q = String(saPro.ticketQ || '').trim().toLowerCase();
  const st = saPro.ticketStatut || 'TOUS';
  const tickets = (saPro.tickets || []).filter(t => {
    if (st !== 'TOUS' && t.statut !== st) return false;
    if (q) {
      const en = entName(SA, t.entreprise_id).toLowerCase();
      if (![t.numero_ticket, t.sujet, t.categorie, en].some(x => String(x || '').toLowerCase().includes(q))) return false;
    }
    return true;
  });

  const active = tickets.find(t => t.id === saPro.activeTicketId) || (saPro.tickets || []).find(t => t.id === saPro.activeTicketId) || tickets[0] || null;
  const msgs = active ? (saPro.ticketMessages || []).filter(m => m.ticket_id === active.id) : [];

  return `
    <div class="bar">
      <input data-saprof="ticketQ" placeholder="Rechercher n° ticket, sujet, institution…" value="${esc(saPro.ticketQ || '')}">
      <select data-saprof="ticketStatut" style="max-width:210px">
        ${['TOUS', 'OUVERT', 'EN_COURS', 'EN_ATTENTE_CLIENT', 'RESOLU', 'FERME'].map(s => `<option value="${s}" ${st === s ? 'selected' : ''}>${s}</option>`).join('')}
      </select>
      <button type="button" class="btn" data-a="sapro_tktnew">+ Nouveau ticket</button>
    </div>

    <div class="sapro-grid">
      <div>
        ${tickets.map(t => `<div class="row ${active && active.id === t.id ? 'sapro-active' : ''}" style="cursor:pointer" data-a="sapro_tktview" data-id="${esc(t.id)}">
          <div>
            <b>${esc(t.numero_ticket)}</b>${sevBadge(t.priorite)}${sevBadge(t.statut)}
            <small style="color:var(--tx)">${esc(t.sujet)}</small>
            <small>${esc(entName(SA, t.entreprise_id))} · ${esc(t.categorie)}</small>
          </div>
        </div>`).join('') || empty('Aucun ticket correspondant')}
      </div>

      <div class="card">
        ${active ? `
          <div class="dossier-section-head">
            <div>
              <h3>${esc(active.numero_ticket)} — ${esc(active.sujet)}</h3>
              <small>${esc(entName(SA, active.entreprise_id))} · ${esc(active.categorie)} · Priorité ${esc(active.priorite)}</small>
            </div>
            <div>${sevBadge(active.statut)}</div>
          </div>
          <div class="acts">
            ${['EN_COURS', 'EN_ATTENTE_CLIENT', 'RESOLU', 'FERME'].map(s => `<button type="button" class="btn sm ${active.statut === s ? '' : 'alt'}" data-a="sapro_tktstat" data-id="${esc(active.id)}" data-statut="${s}">${s}</button>`).join('')}
          </div>
          <div class="sapro-thread">
            ${msgs.map(m => `<div class="sapro-msg ${m.is_internal ? 'internal' : ''}">
              <small><b>${esc(m.sender_nom || 'Utilisateur')}</b> (${esc(m.sender_role || '')}) ${m.is_internal ? '<span class="badge or">Note interne</span>' : ''} · ${fdt(m.created_at)}</small>
              <div>${esc(m.message)}</div>
            </div>`).join('') || '<small>Aucun message dans ce ticket.</small>'}
          </div>
          <form id="fsapro_tmsg" class="form" style="margin-top:12px">
            <input type="hidden" name="ticket_id" value="${esc(active.id)}">
            <input type="hidden" name="entreprise_id" value="${esc(active.entreprise_id || '')}">
            <label>Réponse / suivi<textarea name="message" rows="2" required placeholder="Rédigez une réponse ou note interne…"></textarea></label>
            <label class="check-row"><input type="checkbox" name="is_internal"><span>Note interne (visible uniquement par le SuperAdmin)</span></label>
            <button type="submit" class="btn">Envoyer la réponse</button>
          </form>
        ` : empty('Sélectionnez un ticket pour consulter les échanges')}
      </div>
    </div>`;
}

function renderOnboardingTab(saPro, SA) {
  const q = String(saPro.onbQ || '').trim().toLowerCase();
  const list = (saPro.onboarding || []).filter(o => !q || [o.nom_institution, o.responsable_nom, o.responsable_email].some(x => String(x || '').toLowerCase().includes(q)));
  const active = list.find(o => o.id === saPro.activeOnboardingId) || list[0] || null;
  const docs = active ? (saPro.onboardingDocs || []).filter(d => d.onboarding_id === active.id) : [];

  const checklistLabels = [
    ['identite_verifiee', 'Identité légale et existence vérifiées'],
    ['admin_prepare', 'Responsable / futur ADMIN validé'],
    ['plan_valide', 'Plan tarifaire et quotas approuvés'],
    ['conditions_acceptees', 'Conditions d\'utilisation signées'],
  ];

  return `
    <div class="bar">
      <input data-saprof="onbQ" placeholder="Rechercher une institution candidate…" value="${esc(saPro.onbQ || '')}">
      <button type="button" class="btn" data-a="sapro_onbnew">+ Nouveau dossier d'intégration</button>
    </div>

    <div class="sapro-grid">
      <div>
        ${list.map(o => {
          const p = computeOnboardingProgress(o);
          return `<div class="row ${active && active.id === o.id ? 'sapro-active' : ''}" style="cursor:pointer" data-a="sapro_onbview" data-id="${esc(o.id)}">
            <div style="flex:1">
              <b>${esc(o.nom_institution)}</b>${sevBadge(o.statut)}
              <small>${esc(o.responsable_nom)} · Plan ${esc(o.plan_cible)} · Étape ${esc(o.etape)}</small>
              <div class="meter"><i style="width:${p.pct}%"></i></div>
            </div>
            <div class="amt">${p.pct}%</div>
          </div>`;
        }).join('') || empty('Aucun dossier d\'intégration')}
      </div>

      <div class="card">
        ${active ? (() => {
          const p = computeOnboardingProgress(active);
          const chk = active.checklist_json || {};
          return `
            <div class="dossier-section-head">
              <div>
                <h3>${esc(active.nom_institution)}</h3>
                <small>Responsable : ${esc(active.responsable_nom)} (${esc(active.responsable_email)}) · Plan ${esc(active.plan_cible)} · ${esc(active.devise)}</small>
              </div>
              <div>${sevBadge(active.statut)}</div>
            </div>

            <div class="acts">
              ${['COLLECTE', 'VERIFICATION', 'CONFIGURATION', 'FORMATION', 'TERMINE'].map(et => `<button type="button" class="btn sm ${active.etape === et ? '' : 'alt'}" data-a="sapro_onbetape" data-id="${esc(active.id)}" data-etape="${et}">${et}</button>`).join('')}
            </div>

            <h3>Checklist de conformité (${p.done}/${p.total} — ${p.pct}%)</h3>
            <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:12px">
              ${checklistLabels.map(([k, lbl]) => `<button type="button" class="sapro-check ${chk[k] ? 'done' : ''}" data-a="sapro_onbchk" data-id="${esc(active.id)}" data-key="${k}">
                <span>${chk[k] ? '✓' : '○'}</span><span>${esc(lbl)}</span>
              </button>`).join('')}
            </div>

            <div class="dossier-section-head">
              <h3>Pièces justificatives (${docs.length})</h3>
              <button type="button" class="btn sm alt" data-a="sapro_onbdoc" data-id="${esc(active.id)}">+ Ajouter pièce</button>
            </div>
            ${docs.map(doc => `<div class="row wrap">
              <div><b>${esc(doc.titre)}</b><span class="badge">${esc(doc.type_doc)}</span>${sevBadge(doc.statut_verif)}</div>
              <div class="acts" style="margin:0">
                ${doc.statut_verif !== 'VALIDE' ? `<button type="button" class="btn sm green" data-a="sapro_onbdocstat" data-id="${esc(doc.id)}" data-statut="VALIDE">Valider</button>` : ''}
                ${doc.statut_verif !== 'REFUSE' ? `<button type="button" class="btn sm del" data-a="sapro_onbdocstat" data-id="${esc(doc.id)}" data-statut="REFUSE">Refuser</button>` : ''}
              </div>
            </div>`).join('') || '<small>Aucune pièce enregistrée pour ce dossier.</small>'}

            <div class="acts" style="margin-top:14px">
              ${!active.entreprise_id ? `<button type="button" class="btn green" data-a="sapro_onbconvert" data-id="${esc(active.id)}">Convertir en entreprise AYIFIN</button>` : `<a class="btn" href="#/entreprise/${esc(active.entreprise_id)}">Ouvrir l'entreprise créée (${esc(entName(SA, active.entreprise_id))})</a>`}
              ${active.statut !== 'REJETE' && !active.entreprise_id ? `<button type="button" class="btn del" data-a="sapro_onbreject" data-id="${esc(active.id)}">Rejeter le dossier</button>` : ''}
            </div>
          `;
        })() : empty('Sélectionnez un dossier d\'intégration')}
      </div>
    </div>`;
}

function renderAuditTab(saPro, SA) {
  const src = saPro.schemaReady && saPro.auditGlobal?.length ? saPro.auditGlobal : (SA.audit || []);
  const filtered = filterAuditLogs(src, {
    query: saPro.auditQ,
    entrepriseId: saPro.auditEnt,
    dateStart: saPro.auditStart,
    dateEnd: saPro.auditEnd,
  });
  const paged = paginateList(filtered, saPro.auditPage || 1, 25);

  return `
    <div class="bar">
      <input data-saprof="auditQ" placeholder="Rechercher utilisateur, action, table, détail…" value="${esc(saPro.auditQ || '')}">
      <select data-saprof="auditEnt" style="max-width:220px">
        <option value="">Toutes les institutions</option>
        ${(SA.entreprises || []).map(e => `<option value="${esc(e.id)}" ${saPro.auditEnt === e.id ? 'selected' : ''}>${esc(e.nom)}</option>`).join('')}
      </select>
      <input type="date" data-saprof="auditStart" value="${esc(saPro.auditStart || '')}" style="max-width:160px">
      <input type="date" data-saprof="auditEnd" value="${esc(saPro.auditEnd || '')}" style="max-width:160px">
      <button type="button" class="btn alt" data-a="sapro_auditcsv">${ico('download', 16)} Export CSV</button>
    </div>

    <small style="margin-bottom:8px">${paged.total} événement(s) filtré(s) · Page ${paged.page} / ${paged.totalPages}</small>
    <div class="card">
      <div class="table-wrap"><table>
        <thead><tr><th>Date</th><th>Institution</th><th>Utilisateur</th><th>Action</th><th>Table</th><th>Détails</th></tr></thead>
        <tbody>
          ${paged.items.map(a => `<tr>
            <td style="white-space:nowrap">${fdt(a.created_at)}</td>
            <td>${esc(entName(SA, a.entreprise_id))}</td>
            <td>${esc(a.username || 'Système')}</td>
            <td><span class="badge">${esc(a.action || '')}</span></td>
            <td>${esc(a.table_name || '—')}</td>
            <td>${esc(a.details || '')}</td>
          </tr>`).join('') || '<tr><td colspan="6">Aucun événement d\'audit</td></tr>'}
        </tbody>
      </table></div>
      <div class="acts" style="justify-content:space-between;margin-top:12px">
        <button type="button" class="btn sm alt" data-a="sapro_auditpage" data-id="${Math.max(1, paged.page - 1)}" ${paged.page <= 1 ? 'disabled' : ''}>← Précédent</button>
        <small>Page ${paged.page} sur ${paged.totalPages}</small>
        <button type="button" class="btn sm alt" data-a="sapro_auditpage" data-id="${Math.min(paged.totalPages, paged.page + 1)}" ${paged.page >= paged.totalPages ? 'disabled' : ''}>Suivant →</button>
      </div>
    </div>`;
}

function renderFlagsTab(saPro, SA) {
  const q = String(saPro.flagQ || '').trim().toLowerCase();
  const flags = (saPro.flags || []).filter(f => !q || [f.flag_key, f.nom, f.description].some(x => String(x || '').toLowerCase().includes(q)));
  const hist = saPro.flagHistory || [];

  return `
    <div class="bar">
      <input data-saprof="flagQ" placeholder="Rechercher une fonctionnalité (clé, nom)…" value="${esc(saPro.flagQ || '')}">
      <button type="button" class="btn" data-a="sapro_flagnew">+ Nouveau feature flag</button>
    </div>

    ${flags.map(f => `<div class="row wrap">
      <div style="flex:1;min-width:240px">
        <b>${esc(f.nom)}</b> <span class="badge">${esc(f.flag_key)}</span> <span class="badge blue">${esc(f.scope)}${f.scope === 'PLAN' ? ` · ${esc(f.plan_cible)}` : ''}${f.scope === 'ENTREPRISE' ? ` · ${esc(entName(SA, f.entreprise_id))}` : ''}</span>
        ${statutBadge(f.enabled ? 'ACTIF' : 'SUSPENDU')}
        ${f.description ? `<small>${esc(f.description)}</small>` : ''}
      </div>
      <div class="acts" style="margin:0">
        <button type="button" class="btn sm ${f.enabled ? 'del' : 'green'}" data-a="sapro_flagtoggle" data-id="${esc(f.id)}">${f.enabled ? 'Désactiver' : 'Activer'}</button>
        <button type="button" class="btn sm alt" data-a="sapro_flagedit" data-id="${esc(f.id)}">Configurer</button>
      </div>
    </div>`).join('') || empty('Aucun feature flag configuré')}

    <h2>Historique des changements (${hist.length})</h2>
    ${hist.slice(0, 15).map(h => `<div class="row">
      <div><b>${esc(h.flag_key)}</b> → ${h.new_state ? '<span class="green">ACTIVÉ</span>' : '<span class="red">DÉSACTIVÉ</span>'}<small>${esc(h.reason || '')} · ${fdt(h.created_at)}</small></div>
    </div>`).join('') || empty('Aucun historique')}`;
}

function renderIntegrityTab(saPro, SA) {
  const st = saPro.integrityStatus || {};
  const rec = saPro.globalReconciliation || null;
  const anom = saPro.globalAnomalies || null;
  const fEnt = saPro.reconEnt || '';
  const fStat = saPro.reconStatut || 'TOUS';
  const comptes = (rec?.comptes || []).filter(r => (!fEnt || r.entreprise_id === fEnt) && (fStat === 'TOUS' || r.statut_rapprochement === fStat));
  const anomalies = (anom?.anomalies || []).filter(a => !fEnt || a.entreprise_id === fEnt);
  const badgeCls = s => ({
    [RECON_STATUS.CONFORME]: 'green',
    [RECON_STATUS.ECART_DETECTE]: 'red',
    [RECON_STATUS.VERIFICATION_NECESSAIRE]: 'or',
    [RECON_STATUS.DONNEES_INSUFFISANTES]: '',
  }[s] || '');

  return `
    ${st.fix_deployed
      ? `<div class="alert success"><b>Correctif d'intégrité financière ACTIF en base Supabase :</b> garde-fou <code>trg_comptes_guard</code> corrigé, retrait atomique verrouillé et idempotence serveur vérifiés (${fdt(st.checked_at)}).</div>`
      : `<div class="alert danger"><b>Statut : EN ATTENTE DE DÉPLOIEMENT SQL</b> — Exécutez <code>AYIFIN_FINANCIAL_INTEGRITY_FIX.sql</code> dans <b>Supabase → SQL Editor</b>, puis cliquez sur « Actualiser » pour activer le rapprochement serveur et débloquer l'avis officiel 24h.</div>`}

    ${rec ? `<div class="kpi">
      <div class="card"><small>Comptes audités (global)</small><b class="n">${rec.total_comptes}</b><small>Dernier contrôle : ${fdt(rec.checked_at)}</small></div>
      <div class="card"><small>Conformes</small><b class="n green">${rec.conformes}</b></div>
      <div class="card"><small>Écarts détectés</small><b class="n ${rec.ecarts ? 'red' : 'green'}">${rec.ecarts}</b><small>Écart cumulé : ${money(rec.total_ecart_absolu)}</small></div>
      <div class="card"><small>Vérif. / Données insuf.</small><b class="n ${(rec.verifications + rec.insuffisants) ? 'or' : 'green'}">${rec.verifications} / ${rec.insuffisants}</b></div>
    </div>` : ''}

    ${anom ? (anomalies.length
      ? `<div class="card">
          <h3 style="margin-top:0">Audit global des anomalies financières (${anomalies.length})</h3>
          <small style="margin-bottom:8px">Audit en lecture seule : aucune écriture historique n'est modifiée automatiquement.</small>
          ${anomalies.slice(0, 25).map(a => `<div class="row">
            <div><b>${esc(a.categorie)}</b>${sevBadge(a.severite)}<span class="badge">${esc(entName(SA, a.entreprise_id))}</span><small style="color:var(--tx)">${esc(a.message)}</small></div>
          </div>`).join('')}
        </div>`
      : '<div class="alert success">Aucune anomalie structurelle détectée sur les comptes, prêts et doublons dans les institutions.</div>') : ''}

    <div class="card">
      <div class="bar">
        <h3 style="margin:0;flex:1">Rapprochement global des soldes (${comptes.length})</h3>
        <select data-saprof="reconEnt" style="max-width:220px">
          <option value="">Toutes les institutions</option>
          ${(SA.entreprises || []).map(e => `<option value="${esc(e.id)}" ${fEnt === e.id ? 'selected' : ''}>${esc(e.nom)}</option>`).join('')}
        </select>
        <select data-saprof="reconStatut" style="max-width:220px">
          <option value="TOUS" ${fStat === 'TOUS' ? 'selected' : ''}>Tous les états</option>
          ${Object.entries(RECON_LABELS).map(([k, l]) => `<option value="${k}" ${fStat === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}
        </select>
        <button type="button" class="btn alt sm" data-a="sapro_reconcsv" ${!rec ? 'disabled' : ''}>${ico('download', 15)} Export CSV</button>
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th>Institution</th><th>Compte</th><th>Client</th><th>État</th><th class="num">Dépôts</th><th class="num">Retraits</th><th class="num">Attendu</th><th class="num">Enregistré</th><th class="num">Écart</th><th class="num">Ops</th><th>Validation</th></tr></thead>
        <tbody>
          ${comptes.slice(0, 120).map(r => `<tr>
            <td>${esc(r.entreprise_nom || entName(SA, r.entreprise_id))}</td>
            <td><b>${esc(r.numero_compte_interne)}</b></td>
            <td>${esc(r.client_nom || '?')}</td>
            <td><span class="badge ${badgeCls(r.statut_rapprochement)}">${esc(RECON_LABELS[r.statut_rapprochement] || r.statut_rapprochement)}</span></td>
            <td class="num">${r2Display(r.total_depots)}</td>
            <td class="num">${r2Display(r.total_retraits)}</td>
            <td class="num"><b>${r2Display(r.solde_attendu_mouvements)}</b></td>
            <td class="num">${r2Display(r.solde_enregistre)}</td>
            <td class="num ${(+r.ecart || 0) === 0 ? 'green' : 'red'}"><b>${r2Display(r.ecart)}</b></td>
            <td class="num">${r.ops_examinees}</td>
            <td>${r.statut_rapprochement === RECON_STATUS.ECART_DETECTE ? `<button type="button" class="btn sm" data-a="reconadjust" data-id="${esc(r.compte_id)}" data-expected="${r.solde_attendu_mouvements}" data-num="${esc(r.numero_compte_interne)}">Corriger après validation</button>` : '—'}</td>
          </tr>`).join('') || `<tr><td colspan="11">${rec ? 'Aucun compte correspondant' : 'Exécutez AYIFIN_FINANCIAL_INTEGRITY_FIX.sql pour activer le rapprochement serveur global.'}</td></tr>`}
        </tbody>
      </table></div>
    </div>`;
}

function renderCommsTab(saPro) {
  const list = saPro.announcements || [];
  const fixReady = Boolean(saPro.integrityStatus?.fix_deployed);
  return `
    <div class="alert warning">${esc(EXTERNAL_LIMITATIONS.pushEmailSms)}</div>
    <div class="card">
      <div class="dossier-section-head">
        <div>
          <h3 style="margin:0">Avis officiel 24h — Correction de l'incident des retraits</h3>
          <small>Destinataires : espaces <b>ADMIN</b> et <b>AGENT</b> des institutions · Expiration automatique serveur : 24 heures après publication · Conservé dans l'historique.</small>
        </div>
        <span class="badge ${fixReady ? 'green' : 'red'}">${fixReady ? 'CORRECTIF DÉPLOYÉ ET VÉRIFIÉ' : 'EN ATTENTE DE DÉPLOIEMENT SQL'}</span>
      </div>
      ${fixReady
        ? `<div class="alert success">Le correctif SQL est vérifié actif dans Supabase. Vous pouvez publier l'avis officiel après confirmation.</div>`
        : `<div class="alert danger"><b>Publication bloquée :</b> la diffusion automatique est désactivée tant que <code>AYIFIN_FINANCIAL_INTEGRITY_FIX.sql</code> n'est pas déployé et vérifié dans Supabase.</div>`}
      <div class="sapro-msg" style="margin-bottom:10px">
        <b>${esc(OFFICIAL_24H_INCIDENT_NOTICE.titre)}</b>
        <div style="white-space:pre-line;margin-top:6px;font-size:0.88rem">${esc(OFFICIAL_24H_INCIDENT_NOTICE.contenu)}</div>
      </div>
      <div class="acts" style="margin:0">
        <button type="button" class="btn" data-a="sapro_publish24h" ${!fixReady ? 'disabled' : ''}>Publier l'avis officiel 24h (ADMIN &amp; AGENT)</button>
      </div>
    </div>

    <div class="bar">
      <b style="flex:1">${list.filter(a => a.actif).length} annonce(s) active(s)</b>
      <button type="button" class="btn" data-a="sapro_annnew">+ Publier une annonce</button>
    </div>

    ${list.map(a => {
      const expired = a.expires_at && new Date(a.expires_at).getTime() <= Date.now();
      return `<div class="row wrap">
      <div style="flex:1;min-width:240px">
        <b>${esc(a.titre)}</b>${a.is_important ? '<span class="badge red">IMPORTANT</span>' : ''}${sevBadge(a.type_message)}${statutBadge(a.actif && !expired ? 'ACTIF' : 'SUSPENDU')}
        <span class="badge">${esc(a.target_scope)}${a.target_plan ? ` · ${esc(a.target_plan)}` : ''}${Array.isArray(a.target_roles) && a.target_roles.length < 3 ? ` · ${esc(a.target_roles.join(', '))}` : ''}</span>
        <small style="color:var(--tx);white-space:pre-line">${esc(a.contenu)}</small>
        <small>Publié le ${fdt(a.created_at)}${a.expires_at ? ` · ${expired ? 'Expiré le' : 'Expire le'} ${fdt(a.expires_at)}` : ''}</small>
      </div>
      <div class="acts" style="margin:0">
        <button type="button" class="btn sm ${a.actif ? 'del' : 'green'}" data-a="sapro_anntoggle" data-id="${esc(a.id)}" data-actif="${a.actif ? '0' : '1'}">${a.actif ? 'Désactiver' : 'Réactiver'}</button>
      </div>
    </div>`;
    }).join('') || empty('Aucune annonce publiée')}`;
}

function renderMaintenanceTab(saPro) {
  const list = saPro.maintenance || [];
  const activeMaint = list.find(m => m.statut === 'EN_COURS' && m.maintenance_mode);

  return `
    <div class="alert warning">${esc(EXTERNAL_LIMITATIONS.cloudBackups)}</div>
    ${activeMaint ? `<div class="alert danger"><b>Mode maintenance applicatif ACTIF :</b> ${esc(activeMaint.titre)}</div>` : '<div class="alert success">Aucun mode maintenance bloquant actif. Plateforme en exploitation normale.</div>'}

    <div class="bar">
      <b style="flex:1">Fenêtres de maintenance & registre de continuité (${list.length})</b>
      <button type="button" class="btn" data-a="sapro_maintnew">+ Planifier maintenance / sauvegarde déclarée</button>
    </div>

    ${list.map(m => `<div class="row wrap">
      <div style="flex:1;min-width:240px">
        <b>${esc(m.titre)}</b><span class="badge">${esc(m.type_event)}</span>${sevBadge(m.statut)}
        ${m.maintenance_mode ? '<span class="badge red">Bandeau Maintenance</span>' : ''}
        <small>Début : ${fdt(m.debut_prevu)}${m.fin_prevue ? ` · Fin : ${fdt(m.fin_prevue)}` : ''}</small>
        ${m.notes ? `<small style="color:var(--tx)">${esc(m.notes)}</small>` : ''}
      </div>
      <div class="acts" style="margin:0">
        ${m.statut === 'PLANIFIE' ? `<button type="button" class="btn sm" data-a="sapro_maintstat" data-id="${esc(m.id)}" data-statut="EN_COURS">Démarrer</button>` : ''}
        ${['PLANIFIE', 'EN_COURS'].includes(m.statut) ? `<button type="button" class="btn sm green" data-a="sapro_maintstat" data-id="${esc(m.id)}" data-statut="TERMINE">Terminer</button>` : ''}
        ${m.statut === 'PLANIFIE' ? `<button type="button" class="btn sm del" data-a="sapro_maintstat" data-id="${esc(m.id)}" data-statut="ANNULE">Annuler</button>` : ''}
      </div>
    </div>`).join('') || empty('Aucun événement de continuité enregistré')}`;
}

export function renderSaProView(saPro, SA, role, currentUid) {
  if (role !== 'SUPERADMIN') {
    return empty('Accès refusé : AYIFIN SUPERADMIN PRO est strictement réservé au rôle SUPERADMIN.');
  }
  const td = today();
  const tab = SA_PRO_MODULES.some(m => m.key === saPro.tab) ? saPro.tab : 'overview';

  const schemaAlert = !saPro.schemaReady
    ? `<div class="alert danger">
        <b>Migration SQL SUPERADMIN PRO requise dans Supabase :</b> certaines tables ou fonctions <code>sa_pro_*</code> ne sont pas encore installées.
        Exécutez le fichier unique <code>AYIFIN_SUPERADMIN_PRO_MIGRATION.sql</code> dans <b>Supabase → SQL Editor</b>, puis cliquez sur « Actualiser ».
      </div>`
    : '';

  const tabsHtml = `<div class="sapro-tabs">
    ${SA_PRO_MODULES.map(m => `<button type="button" class="sapro-tab ${tab === m.key ? 'on' : ''}" data-a="sapro_tab" data-id="${m.key}" title="${esc(m.desc)}">${ico(m.icon, 15)}<span>${esc(m.label)}</span></button>`).join('')}
  </div>`;

  let body = '';
  if (tab === 'overview') body = renderOverviewTab(saPro, SA, td);
  else if (tab === 'health') body = renderHealthTab(saPro, SA);
  else if (tab === 'integrity') body = renderIntegrityTab(saPro, SA);
  else if (tab === 'security') body = renderSecurityTab(saPro, SA, td);
  else if (tab === 'billing') body = renderBillingTab(saPro, SA);
  else if (tab === 'support') body = renderSupportTab(saPro, SA);
  else if (tab === 'onboarding') body = renderOnboardingTab(saPro, SA);
  else if (tab === 'audit') body = renderAuditTab(saPro, SA);
  else if (tab === 'flags') body = renderFlagsTab(saPro, SA);
  else if (tab === 'comms') body = renderCommsTab(saPro);
  else if (tab === 'maintenance') body = renderMaintenanceTab(saPro);

  return `
    <div class="bar" style="justify-content:space-between">
      <div>
        <h2 style="margin:0">AYIFIN SUPERADMIN PRO</h2>
        <small>Centre de supervision multi-institutions · Opérateur : ${esc(currentUid ? 'SuperAdmin vérifié' : '—')}</small>
      </div>
      <button type="button" class="btn sm alt" data-a="sapro_refresh">Actualiser</button>
    </div>
    ${schemaAlert}
    ${tabsHtml}
    ${body}`;
}
