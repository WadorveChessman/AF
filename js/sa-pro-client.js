// Connecteur Supabase dédié à AYIFIN SUPERADMIN PRO (réutilise la session unique `sb`)
import { sb, sbRpc } from './supabase-client.js';
import { r2 } from './finance.js';
import { today } from './utils.js';

export function isMissingSaProError(err) {
  const code = String(err?.code || '');
  const msg = String(err?.message || err || '');
  return (
    code === '42P01' ||
    code === '42883' ||
    code === 'PGRST202' ||
    code === 'PGRST205' ||
    /sa_pro_|does not exist|Could not find the (table|function)/i.test(msg)
  );
}

async function fetchSaProTable(table, orderCol = 'created_at', ascending = false) {
  const { data, error } = await sb.from(table).select('*').order(orderCol, { ascending }).limit(400);
  if (error) {
    if (isMissingSaProError(error)) return { rows: [], missing: true };
    throw error;
  }
  return { rows: data || [], missing: false };
}

async function callOptionalSaProRpc(name, args = {}) {
  try {
    const data = await sbRpc(name, args);
    return { data, missing: false };
  } catch (err) {
    if (isMissingSaProError(err)) return { data: null, missing: true };
    throw err;
  }
}

export async function loadSaProData() {
  if (!sb) {
    return {
      schemaReady: false,
      metrics: null,
      securitySnapshot: null,
      auditGlobal: [],
      checks: [],
      incidents: [],
      securityAlerts: [],
      billing: [],
      tickets: [],
      ticketMessages: [],
      onboarding: [],
      onboardingDocs: [],
      flags: [],
      flagHistory: [],
      announcements: [],
      announcementTargets: [],
      maintenance: [],
      integrityStatus: { fix_deployed: false, missing_migration: true },
      globalReconciliation: null,
      globalAnomalies: null,
      lastLoadedAt: null,
    };
  }

  const [
    metricsRes,
    secSnapRes,
    auditRes,
    checksRes,
    incRes,
    secAlertsRes,
    billRes,
    tktRes,
    tmsgRes,
    onbRes,
    onbDocRes,
    flagsRes,
    fhistRes,
    annRes,
    anntgtRes,
    maintRes,
    integrityRes,
    reconRes,
    anomRes,
  ] = await Promise.all([
    callOptionalSaProRpc('sa_pro_dashboard_metrics'),
    callOptionalSaProRpc('sa_pro_security_snapshot'),
    callOptionalSaProRpc('sa_pro_global_audit', { p_limit: 500 }),
    fetchSaProTable('sa_pro_system_checks', 'created_at', false),
    fetchSaProTable('sa_pro_incidents', 'created_at', false),
    fetchSaProTable('sa_pro_security_alerts', 'created_at', false),
    fetchSaProTable('sa_pro_billing_records', 'created_at', false),
    fetchSaProTable('sa_pro_tickets', 'updated_at', false),
    fetchSaProTable('sa_pro_ticket_messages', 'created_at', true),
    fetchSaProTable('sa_pro_onboarding', 'created_at', false),
    fetchSaProTable('sa_pro_onboarding_documents', 'created_at', false),
    fetchSaProTable('sa_pro_feature_flags', 'flag_key', true),
    fetchSaProTable('sa_pro_feature_history', 'created_at', false),
    fetchSaProTable('sa_pro_announcements', 'created_at', false),
    fetchSaProTable('sa_pro_announcement_targets', 'id', true),
    fetchSaProTable('sa_pro_maintenance_events', 'debut_prevu', false),
    fetchIntegrityStatus().catch(() => ({ fix_deployed: false, missing_migration: true })),
    fetchGlobalReconciliation(null).catch(() => null),
    fetchGlobalAnomalies(null).catch(() => null),
  ]);

  const anyMissing = [
    metricsRes, secSnapRes, auditRes, checksRes, incRes, secAlertsRes,
    billRes, tktRes, tmsgRes, onbRes, onbDocRes, flagsRes, fhistRes,
    annRes, anntgtRes, maintRes,
  ].some(r => r.missing);

  return {
    schemaReady: !anyMissing,
    metrics: metricsRes.data,
    securitySnapshot: secSnapRes.data,
    auditGlobal: auditRes.data || [],
    checks: checksRes.rows,
    incidents: incRes.rows,
    securityAlerts: secAlertsRes.rows,
    billing: billRes.rows,
    tickets: tktRes.rows,
    ticketMessages: tmsgRes.rows,
    onboarding: onbRes.rows,
    onboardingDocs: onbDocRes.rows,
    flags: flagsRes.rows,
    flagHistory: fhistRes.rows,
    announcements: annRes.rows,
    announcementTargets: anntgtRes.rows,
    maintenance: maintRes.rows,
    integrityStatus: integrityRes,
    globalReconciliation: reconRes,
    globalAnomalies: anomRes,
    lastLoadedAt: new Date().toISOString(),
  };
}

export async function loadActiveNotices() {
  if (!sb) return { announcements: [], maintenance: null, server_now: null };
  try {
    const res = await sbRpc('sa_pro_active_notices');
    return {
      announcements: Array.isArray(res?.announcements) ? res.announcements : [],
      maintenance: res?.maintenance || null,
      server_now: res?.server_now || null,
    };
  } catch {
    return { announcements: [], maintenance: null, server_now: null };
  }
}

export async function fetchIntegrityStatus() {
  if (!sb) return { fix_deployed: false, missing_migration: true };
  try {
    const res = await sbRpc('fin_integrity_status');
    return res || { fix_deployed: false };
  } catch (err) {
    if (isMissingSaProError(err) || /fin_integrity_status/i.test(String(err?.message || ''))) {
      return { fix_deployed: false, missing_migration: true };
    }
    throw err;
  }
}

export async function fetchGlobalReconciliation(entrepriseId = null) {
  try {
    return await sbRpc('fin_reconcile_accounts', { p_entreprise: entrepriseId || null });
  } catch (err) {
    if (isMissingSaProError(err) || /fin_reconcile_accounts/i.test(String(err?.message || ''))) {
      return null;
    }
    throw err;
  }
}

export async function fetchGlobalAnomalies(entrepriseId = null) {
  try {
    return await sbRpc('fin_audit_anomalies', { p_entreprise: entrepriseId || null });
  } catch (err) {
    if (isMissingSaProError(err) || /fin_audit_anomalies/i.test(String(err?.message || ''))) {
      return null;
    }
    throw err;
  }
}

export async function applyValidatedAdjustment({ compteId, motif, expectedSolde = null, opUuid = null }) {
  return sbRpc('fin_apply_validated_adjustment', {
    p_compte: compteId,
    p_motif: motif,
    p_expected_solde: expectedSolde,
    p_op_uuid: opUuid,
  });
}

export async function publish24hIncidentNotice({ titre, contenu, targetRoles = ['ADMIN', 'AGENT'] }) {
  return sbRpc('fin_publish_24h_incident_notice', {
    p_titre: titre,
    p_contenu: contenu,
    p_target_roles: targetRoles,
  });
}

function assertSchemaDeployed(err) {
  if (isMissingSaProError(err)) {
    throw new Error('Tables/RPC SUPERADMIN PRO absentes dans Supabase. Exécutez d\'abord AYIFIN_SUPERADMIN_PRO_MIGRATION.sql dans Supabase SQL Editor.');
  }
  throw err;
}

// 1. Santé système & incidents
export async function runHealthDiagnostic() {
  const t0 = performance.now();
  try {
    const res = await sbRpc('sa_pro_health_check');
    const rttMs = Math.max(1, Math.round(performance.now() - t0));
    return { ...res, client_rtt_ms: rttMs };
  } catch (err) {
    assertSchemaDeployed(err);
  }
}

export async function saveIncident(d, uid) {
  const titre = String(d.titre || '').trim();
  if (titre.length < 3) throw new Error('Le titre de l\'incident doit contenir au moins 3 caractères.');
  const payload = {
    entreprise_id: d.entreprise_id || null,
    titre,
    severite: ['BASSE', 'MOYENNE', 'HAUTE', 'CRITIQUE'].includes(d.severite) ? d.severite : 'MOYENNE',
    statut: ['OUVERT', 'EN_COURS', 'RESOLU', 'FERME'].includes(d.statut) ? d.statut : 'OUVERT',
    description: String(d.description || '').trim() || null,
    resolution: String(d.resolution || '').trim() || null,
  };
  if (payload.statut === 'RESOLU' || payload.statut === 'FERME') {
    payload.resolved_at = new Date().toISOString();
  }
  const q = d.id
    ? sb.from('sa_pro_incidents').update(payload).eq('id', d.id)
    : sb.from('sa_pro_incidents').insert({ ...payload, opened_by: uid });
  const { error } = await q;
  if (error) assertSchemaDeployed(error);
}

export async function updateIncidentStatus(id, statut, resolution = null) {
  const patch = { statut };
  if (resolution !== null) patch.resolution = String(resolution).trim() || null;
  if (statut === 'RESOLU' || statut === 'FERME') patch.resolved_at = new Date().toISOString();
  const { error } = await sb.from('sa_pro_incidents').update(patch).eq('id', id);
  if (error) assertSchemaDeployed(error);
}

// 2. Centre de sécurité
export async function saveSecurityAlert(d, uid) {
  const titre = String(d.titre || '').trim();
  if (titre.length < 3) throw new Error('Le titre de l\'alerte est obligatoire.');
  const payload = {
    entreprise_id: d.entreprise_id || null,
    titre,
    categorie: ['ACCES', 'ROLE', 'CONTRAT', 'QUOTA', 'INTEGRITE', 'AUTRE'].includes(d.categorie) ? d.categorie : 'ACCES',
    niveau: ['FAIBLE', 'MOYEN', 'ELEVE', 'CRITIQUE'].includes(d.niveau) ? d.niveau : 'MOYEN',
    statut: 'OUVERTE',
    details: String(d.details || '').trim() || null,
    created_by: uid,
  };
  const { error } = await sb.from('sa_pro_security_alerts').insert(payload);
  if (error) assertSchemaDeployed(error);
}

export async function updateSecurityAlertStatus(id, statut, uid) {
  const patch = { statut };
  if (statut === 'RESOLUE' || statut === 'IGNOREE') {
    patch.resolved_by = uid;
    patch.resolved_at = new Date().toISOString();
  }
  const { error } = await sb.from('sa_pro_security_alerts').update(patch).eq('id', id);
  if (error) assertSchemaDeployed(error);
}

// 3. Facturation & abonnements
export async function saveBillingRecord(d, uid) {
  if (!d.entreprise_id) throw new Error('Veuillez sélectionner une entreprise.');
  const montant = r2(parseFloat(d.montant));
  if (!(montant >= 0)) throw new Error('Montant invalide.');
  const reference = String(d.reference || '').trim() || `FAC-${today().replace(/-/g, '')}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const statut = ['EN_ATTENTE', 'PAYE', 'EN_RETARD', 'ANNULE'].includes(d.statut) ? d.statut : 'EN_ATTENTE';
  const payload = {
    entreprise_id: d.entreprise_id,
    reference,
    plan: String(d.plan || 'STANDARD').trim(),
    periode_debut: d.periode_debut || today(),
    periode_fin: d.periode_fin || null,
    montant,
    devise: ['HTG', 'USD', 'EUR'].includes(d.devise) ? d.devise : 'HTG',
    statut,
    mode_paiement: String(d.mode_paiement || '').trim() || null,
    date_paiement: statut === 'PAYE' ? (d.date_paiement || today()) : (d.date_paiement || null),
    notes: String(d.notes || '').trim() || null,
  };
  const q = d.id
    ? sb.from('sa_pro_billing_records').update(payload).eq('id', d.id)
    : sb.from('sa_pro_billing_records').insert({ ...payload, created_by: uid });
  const { error } = await q;
  if (error) assertSchemaDeployed(error);
}

export async function updateBillingStatus(id, statut, modePaiement = null) {
  const patch = { statut };
  if (statut === 'PAYE') patch.date_paiement = today();
  if (modePaiement) patch.mode_paiement = modePaiement;
  const { error } = await sb.from('sa_pro_billing_records').update(patch).eq('id', id);
  if (error) assertSchemaDeployed(error);
}

// 4. Support technique (tickets & messages)
export async function createTicket(d, user) {
  const sujet = String(d.sujet || '').trim();
  if (sujet.length < 3) throw new Error('Le sujet du ticket est obligatoire.');
  const numero = `TKT-${today().replace(/-/g, '')}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const payload = {
    numero_ticket: numero,
    entreprise_id: d.entreprise_id || user?.entreprise_id || null,
    created_by: user?.id || null,
    sujet,
    categorie: ['TECHNIQUE', 'FACTURATION', 'ACCES', 'DONNEES', 'FORMATION', 'AUTRE'].includes(d.categorie) ? d.categorie : 'TECHNIQUE',
    priorite: ['BASSE', 'NORMALE', 'HAUTE', 'URGENTE'].includes(d.priorite) ? d.priorite : 'NORMALE',
    statut: 'OUVERT',
    description: String(d.description || '').trim() || null,
  };
  const { data, error } = await sb.from('sa_pro_tickets').insert(payload).select().single();
  if (error) assertSchemaDeployed(error);
  if (data && payload.description) {
    await sb.from('sa_pro_ticket_messages').insert({
      ticket_id: data.id,
      entreprise_id: payload.entreprise_id,
      sender_id: user?.id || null,
      sender_nom: user?.nom_complet || user?.username || 'SuperAdmin',
      sender_role: user?.role || 'SUPERADMIN',
      message: payload.description,
      is_internal: false,
    }).then(() => {}, () => {});
  }
  return data;
}

export async function addTicketMessage(ticketId, entId, message, isInternal, user) {
  const txt = String(message || '').trim();
  if (!txt) throw new Error('Le message ne peut pas être vide.');
  const { error } = await sb.from('sa_pro_ticket_messages').insert({
    ticket_id: ticketId,
    entreprise_id: entId || null,
    sender_id: user?.id || null,
    sender_nom: user?.nom_complet || user?.username || 'SuperAdmin',
    sender_role: user?.role || 'SUPERADMIN',
    message: txt,
    is_internal: Boolean(isInternal),
  });
  if (error) assertSchemaDeployed(error);
  await sb.from('sa_pro_tickets').update({ updated_at: new Date().toISOString() }).eq('id', ticketId).then(() => {}, () => {});
}

export async function updateTicketStatus(id, statut) {
  const { error } = await sb.from('sa_pro_tickets').update({ statut }).eq('id', id);
  if (error) assertSchemaDeployed(error);
}

// 5. Intégration des institutions (Onboarding)
export async function createOnboarding(d, uid) {
  const nom = String(d.nom_institution || '').trim();
  const respNom = String(d.responsable_nom || '').trim();
  const respEmail = String(d.responsable_email || '').trim().toLowerCase();
  if (nom.length < 2) throw new Error('Nom de l\'institution obligatoire.');
  if (respNom.length < 2 || !respEmail.includes('@')) throw new Error('Nom et email valides du responsable obligatoires.');

  const payload = {
    nom_institution: nom,
    slogan: String(d.slogan || '').trim() || null,
    adresse: String(d.adresse || '').trim() || null,
    telephone: String(d.telephone || '').trim() || null,
    email: String(d.email || '').trim() || null,
    devise: ['HTG', 'USD', 'EUR'].includes(d.devise) ? d.devise : 'HTG',
    responsable_nom: respNom,
    responsable_email: respEmail,
    responsable_tel: String(d.responsable_tel || '').trim() || null,
    plan_cible: String(d.plan_cible || 'STANDARD').trim(),
    notes: String(d.notes || '').trim() || null,
    created_by: uid,
  };
  const { error } = await sb.from('sa_pro_onboarding').insert(payload);
  if (error) assertSchemaDeployed(error);
}

export async function updateOnboardingChecklist(id, checklist, etape, statut) {
  const patch = {};
  if (checklist) patch.checklist_json = checklist;
  if (etape) patch.etape = etape;
  if (statut) patch.statut = statut;
  const { error } = await sb.from('sa_pro_onboarding').update(patch).eq('id', id);
  if (error) assertSchemaDeployed(error);
}

export async function addOnboardingDoc(onboardingId, d) {
  const titre = String(d.titre || '').trim();
  if (!titre) throw new Error('Le titre du document est obligatoire.');
  const { error } = await sb.from('sa_pro_onboarding_documents').insert({
    onboarding_id: onboardingId,
    type_doc: ['STATUTS', 'PATENTE', 'PIECE_ADMIN', 'CONTRAT', 'AUTRE'].includes(d.type_doc) ? d.type_doc : 'AUTRE',
    titre,
    statut_verif: 'EN_ATTENTE',
    commentaire: String(d.commentaire || '').trim() || null,
  });
  if (error) assertSchemaDeployed(error);
}

export async function updateOnboardingDocStatus(docId, statutVerif, uid) {
  const { error } = await sb.from('sa_pro_onboarding_documents').update({
    statut_verif: statutVerif,
    verified_by: uid,
  }).eq('id', docId);
  if (error) assertSchemaDeployed(error);
}

export async function markOnboardingConverted(onboardingId, entrepriseId) {
  const { error } = await sb.from('sa_pro_onboarding').update({
    entreprise_id: entrepriseId,
    etape: 'TERMINE',
    statut: 'VALIDE',
  }).eq('id', onboardingId);
  if (error) throw error;
}

// 6. Feature flags
export async function saveFeatureFlag(d, uid) {
  const key = String(d.flag_key || '').trim().toLowerCase().replace(/[^a-z0-9_.-]/g, '_');
  const nom = String(d.nom || '').trim();
  if (!key || !nom) throw new Error('Clé technique et nom du flag obligatoires.');
  const scope = ['GLOBAL', 'PLAN', 'ENTREPRISE'].includes(d.scope) ? d.scope : 'GLOBAL';
  const enabled = d.enabled === '1' || d.enabled === true || d.enabled === 'on';
  const payload = {
    flag_key: key,
    nom,
    description: String(d.description || '').trim() || null,
    scope,
    plan_cible: scope === 'PLAN' ? (d.plan_cible || 'PRO') : null,
    entreprise_id: scope === 'ENTREPRISE' ? (d.entreprise_id || null) : null,
    enabled,
    updated_by: uid,
  };
  const { data, error } = d.id
    ? await sb.from('sa_pro_feature_flags').update(payload).eq('id', d.id).select().single()
    : await sb.from('sa_pro_feature_flags').insert(payload).select().single();
  if (error) assertSchemaDeployed(error);
  if (data) {
    await sb.from('sa_pro_feature_history').insert({
      flag_id: data.id,
      flag_key: data.flag_key,
      entreprise_id: data.entreprise_id,
      previous_state: d.id ? !enabled : null,
      new_state: enabled,
      reason: String(d.reason || (d.id ? 'Modification manuelle' : 'Création initiale')).trim(),
      changed_by: uid,
    }).then(() => {}, () => {});
  }
}

export async function toggleFeatureFlag(flag, uid) {
  const next = !flag.enabled;
  const { error } = await sb.from('sa_pro_feature_flags').update({ enabled: next, updated_by: uid }).eq('id', flag.id);
  if (error) assertSchemaDeployed(error);
  await sb.from('sa_pro_feature_history').insert({
    flag_id: flag.id,
    flag_key: flag.flag_key,
    entreprise_id: flag.entreprise_id,
    previous_state: Boolean(flag.enabled),
    new_state: next,
    reason: 'Bascule rapide SuperAdmin Pro',
    changed_by: uid,
  }).then(() => {}, () => {});
}

// 7. Communication globale
export async function saveAnnouncement(d, targetEntIds, uid) {
  const titre = String(d.titre || '').trim();
  const contenu = String(d.contenu || '').trim();
  if (!titre || !contenu) throw new Error('Titre et contenu du message obligatoires.');
  const targetScope = ['ALL', 'ACTIVE', 'PLAN', 'SPECIFIC'].includes(d.target_scope) ? d.target_scope : 'ALL';
  const payload = {
    titre,
    contenu,
    type_message: ['INFO', 'ALERTE', 'MAINTENANCE', 'FACTURATION'].includes(d.type_message) ? d.type_message : 'INFO',
    target_scope: targetScope,
    target_plan: targetScope === 'PLAN' ? (d.target_plan || 'STANDARD') : null,
    actif: true,
    expires_at: d.expires_at ? new Date(d.expires_at + 'T23:59:59Z').toISOString() : null,
    created_by: uid,
  };
  const { data, error } = await sb.from('sa_pro_announcements').insert(payload).select().single();
  if (error) assertSchemaDeployed(error);
  if (data && targetScope === 'SPECIFIC' && Array.isArray(targetEntIds) && targetEntIds.length) {
    const rows = targetEntIds.map(eid => ({ announcement_id: data.id, entreprise_id: eid }));
    await sb.from('sa_pro_announcement_targets').insert(rows).then(() => {}, () => {});
  }
}

export async function toggleAnnouncement(id, actif) {
  const { error } = await sb.from('sa_pro_announcements').update({ actif }).eq('id', id);
  if (error) assertSchemaDeployed(error);
}

// 8. Continuité & maintenance
export async function saveMaintenanceEvent(d, uid) {
  const titre = String(d.titre || '').trim();
  if (titre.length < 3) throw new Error('Titre de l\'événement obligatoire.');
  const payload = {
    titre,
    type_event: ['MAINTENANCE', 'SAUVEGARDE_DECLAREE', 'TEST_CONTINUITE', 'PLAN_REPRISE'].includes(d.type_event) ? d.type_event : 'MAINTENANCE',
    statut: ['PLANIFIE', 'EN_COURS', 'TERMINE', 'ANNULE'].includes(d.statut) ? d.statut : 'PLANIFIE',
    maintenance_mode: d.maintenance_mode === '1' || d.maintenance_mode === 'on' || d.maintenance_mode === true,
    debut_prevu: d.debut_prevu ? new Date(d.debut_prevu).toISOString() : new Date().toISOString(),
    fin_prevue: d.fin_prevue ? new Date(d.fin_prevue).toISOString() : null,
    notes: String(d.notes || '').trim() || null,
    created_by: uid,
  };
  const { error } = await sb.from('sa_pro_maintenance_events').insert(payload);
  if (error) assertSchemaDeployed(error);
}

export async function updateMaintenanceStatus(id, statut, maintenanceMode = null) {
  const patch = { statut };
  if (maintenanceMode !== null) patch.maintenance_mode = Boolean(maintenanceMode);
  const { error } = await sb.from('sa_pro_maintenance_events').update(patch).eq('id', id);
  if (error) assertSchemaDeployed(error);
}
