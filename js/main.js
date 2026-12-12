import {
  CLIENT_STATUSES,
  detectMissingColumn,
  EMERGENCY_COLUMNS,
  EMERGENCY_RELATIONS,
  getEmergencyContactInfo,
  OPTIONAL_V8_CLIENT_COLUMNS,
  validateAndBuildClientPayload,
} from './clients-validation.js';
import { buildAccountDocument, buildClientDocument, buildLoanDocument, buildReceiptDocument, openDocPreview } from './documents.js';
import { buildAmortization, computeImputation, hasPermission, r2, ROLE_LBL, ROLES, simul, SYM, T3 } from './finance.js';
import { idbClearNamespace, idbGetLatestSnapshot, idbLoadSnapshot, idbSaveSnapshot, makeNamespace } from './offline-db.js';
import { applyPreset, exportCurrentReport, exportReconciliationCsv, renderReportsView, REPORT_STATE, submitCashClosing } from './reports.js';
import { computeEffectiveAvailableBalance, OFFICIAL_24H_INCIDENT_NOTICE } from './reconciliation.js';
import {
  initSupabase, sb, sbApplyPlan, sbContratsAlertes, sbContratHistorique, sbCreateAuthUser,
  sbDeleteEntreprise, sbGetSession, sbLoadAll, sbLoadProfile, sbLoadSuper, sbOnAuth,
  sbResetPw, sbRpc, sbSignIn, sbSignOut, sbSignedUrl, sbSubscribe, sbSuspendExpired,
  sbUpdatePw, sbUploadPrivate, sbUploadPublic,
} from './supabase-client.js';
import {
  createSyncState, discardOutboxItem, enqueueOfflineOp, refreshSyncQueues,
  retryOutboxItem, runSyncQueue, SYNC_STATUS, updateBadgeStatus,
} from './sync-engine.js';
import {
  $, applyEnterpriseBranding, closeM, confirmDialog, errMsg, esc, exportCsv, fd, fdt, ico, iso,
  logoHtml, modal, promptDialog, setCurrency, statutBadge, theme, today, toast, money, uuid,
} from './utils.js';
import {
  addOnboardingDoc, addTicketMessage, applyValidatedAdjustment, createOnboarding, createTicket,
  loadActiveNotices, loadSaProData, markOnboardingConverted, publish24hIncidentNotice, runHealthDiagnostic,
  saveAnnouncement, saveBillingRecord, saveFeatureFlag, saveIncident,
  saveMaintenanceEvent, saveSecurityAlert, toggleAnnouncement, toggleFeatureFlag,
  updateBillingStatus, updateIncidentStatus, updateMaintenanceStatus,
  updateOnboardingChecklist, updateOnboardingDocStatus, updateSecurityAlertStatus,
  updateTicketStatus,
} from './sa-pro-client.js';
import {
  clearTrackedSessionId, fetchUserAuthDetail, loadAuthSecurityData, notifyAuthEvent,
  purgeExpiredAuthLogs, recordSecurityExport, revokeAllUserSessions, revokeAuthSession,
  saveAuthSettings, startAuthHeartbeat, stopAuthHeartbeat, suspendUserAuth,
  unbanUserAuth, updateAuthAlertStatus,
} from './auth-security-client.js';
import { AUTH_EVENT_LABELS, AUTH_SEC_TABS, filterAuthLogs } from './auth-security-logic.js';
import { filterAuditLogs, SA_PRO_MODULES } from './sa-pro-logic.js';
import { renderAuthSecurityView } from './views-auth-security.js';
import { renderSaProView, renderTenantNoticesBanner } from './views-sa-pro.js';
import { renderAccountDetailView, renderAccountsView, renderOperationsView } from './views-accounts.js';
import {
  renderEnterprisesView, renderEnterpriseDetailView, renderJournalView,
  renderNotificationsView, renderSettingsView, renderUsersView,
} from './views-admin.js';
import { renderClientDetailView, renderClientsList, renderClientsView } from './views-clients.js';
import { renderBlockedView, renderDashboardView, renderLoginView } from './views-dashboard.js';
import { renderEcheancesView, renderLoanDetailView, renderLoansView } from './views-loans.js';

const EMPTY = () => ({
  entreprise: null, user: null, blocked: null, offlineMode: false,
  clients: [], comptes: [], depots: [], retraits: [], transactions: [],
  prets: [], echeances: [], paiements_pret: [], garanties: [],
  types_compte: [], types_pret: [], notifications: [], users: [], audit: [],
  clotures_caisse: [], client_documents: [], agences: [],
});

let db = EMPTY();
let SA = { entreprises: [], users: [], audit: [] };
let saProState = {
  schemaReady: false,
  tab: 'overview',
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
  incStatut: 'TOUS',
  secStatut: 'TOUS',
  billQ: '',
  billStatut: 'TOUS',
  ticketQ: '',
  ticketStatut: 'TOUS',
  activeTicketId: '',
  onbQ: '',
  activeOnboardingId: '',
  auditQ: '',
  auditEnt: '',
  auditStart: '',
  auditEnd: '',
  auditPage: 1,
  flagQ: '',
  reconEnt: '',
  reconStatut: 'TOUS',
  integrityStatus: { fix_deployed: false, missing_migration: true },
  globalReconciliation: null,
  globalAnomalies: null,
};
const EMPTY_AUTH_SEC = () => ({
  schemaReady: false,
  edgeDeployed: false,
  edgeError: '',
  edgeStatus: 0,
  tab: 'overview',
  activeUserId: '',
  selectedAuthUser: null,
  settings: null,
  logs: [],
  sessions: [],
  alerts: [],
  authUsers: [],
  lastLoadedAt: null,
  logQ: '',
  logIp: '',
  logPeriod: 'all',
  logOutcome: 'all',
  logEnt: '',
  logEvent: '',
  logPage: 1,
  failPage: 1,
  sessQ: '',
  sessStatut: 'TOUS',
  sessEnt: '',
  alertStatut: 'TOUTES',
  alertSev: 'TOUTES',
  userQ: '',
  userEnt: '',
});
let authSecState = EMPTY_AUTH_SEC();
let activeNotices = { announcements: [], maintenance: null };
const F = { q: '', cstatut: 'Tous', pstatut: 'Tous', uq: '', dPreset: 'all', dStart: '', dEnd: '' };
let rt = null;
let offlineBootCandidate = null;
const syncState = createSyncState();
const pwaState = {
  deferredPrompt: null,
  isInstalled: typeof window !== 'undefined' && (window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true),
  isIOS: typeof navigator !== 'undefined' && /iphone|ipad|ipod/i.test(navigator.userAgent),
};

const role = () => (db.user ? db.user.role : '');
const isSA = () => role() === 'SUPERADMIN';
const isAdmin = () => role() === 'ADMIN';
const unread = () => db.notifications.filter(n => !n.lu).length;

const NAV_ALL = [
  ['dashboard', 'Accueil', 'home', ROLES],
  ['clients', 'Clients', 'users', T3],
  ['comptes', 'Épargne', 'card', T3],
  ['operations', 'Caisse', 'plus', T3],
  ['prets', 'Crédits', 'money', T3],
  ['echeances', 'Échéances', 'clock', T3],
  ['rapports', 'Rapports', 'chart', T3],
  ['notifications', 'Alertes', 'bell', T3],
  ['entreprises', 'Entreprises', 'building', ['SUPERADMIN']],
  ['sapro', 'SuperAdmin Pro', 'shield', ['SUPERADMIN']],
  ['authsec', 'Sécurité Auth', 'shield', ['SUPERADMIN']],
  ['utilisateurs', 'Utilisateurs', 'shield', ['SUPERADMIN', 'ADMIN']],
  ['journal', 'Journal', 'list', ['SUPERADMIN', 'ADMIN']],
  ['settings', 'Réglages', 'gear', ROLES],
];

const ACCESS = {
  dashboard: ROLES, clients: T3, client: T3, comptes: T3, compte: T3, operations: T3,
  prets: T3, pret: T3, echeances: T3, rapports: T3, notifications: T3,
  utilisateurs: ['SUPERADMIN', 'ADMIN'], journal: ['SUPERADMIN', 'ADMIN'],
  settings: ROLES, entreprises: ['SUPERADMIN'], entreprise: ['SUPERADMIN'],
  sapro: ['SUPERADMIN'], authsec: ['SUPERADMIN'],
};

function unsubscribe() {
  if (rt) {
    try { sb?.removeChannel(rt); } catch { /* ignore */ }
    rt = null;
  }
}

async function saveLocalCache() {
  if (!db.user || !db.entreprise || db.blocked) return;
  try {
    await idbSaveSnapshot(makeNamespace(db.entreprise.id, db.user.id), db);
  } catch (e) {
    console.warn('idbSaveSnapshot:', e);
  }
}

async function loadAll() {
  if (!db.entreprise) return;
  const d = await sbLoadAll(db.entreprise.id, isAdmin());
  Object.keys(d).forEach(k => { db[k] = d[k] || []; });
  activeNotices = await loadActiveNotices();
  await saveLocalCache();
}

async function loadSA(recordAuthVisit = false) {
  const [base, pro, authSec] = await Promise.all([
    sbLoadSuper(),
    loadSaProData(),
    loadAuthSecurityData(recordAuthVisit),
  ]);
  SA = base;
  Object.assign(saProState, pro);
  Object.assign(authSecState, authSec);
}

async function handleForcedSessionRevocation(reason) {
  stopAuthHeartbeat();
  clearTrackedSessionId();
  unsubscribe();
  await sbSignOut();
  db = EMPTY();
  SA = { entreprises: [], users: [], audit: [] };
  authSecState = EMPTY_AUTH_SEC();
  toast(reason || 'Votre session a été révoquée par le SuperAdmin.', true);
  location.hash = '';
  render();
}

async function refresh() {
  try {
    if (!db.user || db.blocked || !syncState.online) return;
    if (isSA()) await loadSA();
    else if (db.entreprise) await loadAll();
  } catch (e) {
    console.error('refresh:', e);
  }
}

function block(session, title, msg) {
  unsubscribe();
  db = EMPTY();
  db.user = { id: session.user.id, username: session.user.email, role: 'NONE' };
  db.blocked = { t: title, m: msg };
  render();
}

async function hydrateFromSnapshot(snap) {
  db = EMPTY();
  db.user = snap.user;
  db.entreprise = snap.entreprise;
  db.offlineMode = true;
  Object.keys(db).forEach(k => {
    if (Array.isArray(db[k]) && Array.isArray(snap[k])) db[k] = snap[k];
  });
  setCurrency(db.entreprise?.devise || 'HTG');
  applyEnterpriseBranding(db.entreprise);
  await refreshSyncQueues(syncState, db.entreprise.id, db.user.id);
}

async function initSession() {
  try {
    offlineBootCandidate = await idbGetLatestSnapshot();
    const session = syncState.online ? await sbGetSession() : null;

    if (!session) {
      stopAuthHeartbeat();
      unsubscribe();
      db = EMPTY();
      applyEnterpriseBranding(null);
      render();
      return;
    }

    let profile = null;
    try {
      profile = await sbLoadProfile(session.user.id);
    } catch (err) {
      console.error('profil:', err);
      const cached = await idbGetLatestSnapshot();
      if (cached && cached.user?.id === session.user.id) {
        await hydrateFromSnapshot(cached);
        render();
        return;
      }
    }

    if (!profile) return block(session, 'Profil introuvable', 'Votre compte est authentifié mais n\'a pas de profil AYIFIN.');
    if (!profile.actif) return block(session, 'Compte désactivé', 'Votre compte utilisateur a été désactivé.');

    if (profile.role === 'SUPERADMIN') {
      unsubscribe();
      setCurrency('HTG');
      applyEnterpriseBranding(null);
      db = EMPTY();
      db.user = profile;
      await loadSA(false);
      startAuthHeartbeat(handleForcedSessionRevocation);
      render();
      return;
    }

    const ent = profile.entreprises;
    if (!ent) return block(session, 'Entreprise introuvable', 'Aucune entreprise n\'est liée à votre compte.');
    if (!ent.actif) return block(session, 'Accès suspendu', `L'accès de « ${ent.nom} » à AYIFIN est suspendu.`);
    if (ent.date_contrat_fin && ent.date_contrat_fin < today()) {
      return block(session, 'Contrat expiré', `Le contrat de « ${ent.nom} » a expiré le ${fd(ent.date_contrat_fin)}.`);
    }

    db = EMPTY();
    db.user = profile;
    db.entreprise = ent;
    setCurrency(ent.devise);
    applyEnterpriseBranding(ent);

    try { await sbRpc('rpc_maj_retards'); } catch { /* ignore */ }
    await loadAll();
    await refreshSyncQueues(syncState, ent.id, profile.id);
    subscribeRealtime();
    startAuthHeartbeat(handleForcedSessionRevocation);
    render();

    // Lancer la synchronisation si des opérations étaient en attente
    runSyncQueue(syncState, db, loadAll, render).catch(() => {});
  } catch (err) {
    console.error('initSession:', err);
    toast('Erreur d\'initialisation : ' + errMsg(err), true);
    render();
  }
}

function scheduleReload() {
  clearTimeout(scheduleReload._t);
  scheduleReload._t = setTimeout(async () => {
    if (!db.entreprise || db.blocked || !syncState.online) return;
    try { await loadAll(); } catch { return; }
    const m = $('#modal');
    const ae = document.activeElement;
    const typing = ae && /^(INPUT|SELECT|TEXTAREA)$/.test(ae.tagName) && ae.closest('#app');
    if ((m && !m.hidden) || typing) return;
    render();
  }, 500);
}

function subscribeRealtime() {
  unsubscribe();
  if (!db.entreprise || !syncState.online) return;
  rt = sbSubscribe(db.entreprise.id, (t, p) => {
    if (t === 'entreprises' || (t === 'users' && p.new && p.new.id === db.user.id)) {
      initSession();
      return;
    }
    if (t === 'notifications' && p.eventType === 'INSERT' && p.new) {
      toast(p.new.message);
    }
    scheduleReload();
  });
}

// ==================== HELPERS FORMULAIRES ====================
const cancelBtn = '<button type="button" class="btn alt big" data-a="closeM">Annuler</button>';
const clientOpts = (pre = '') => `<option value="">— Choisir —</option>`
  + db.clients.slice().sort((a, b) => String(a.nom_complet || '').localeCompare(String(b.nom_complet || '')))
    .map(c => `<option value="${esc(c.id)}" ${c.id === pre ? 'selected' : ''}>${esc(c.nom_complet)}</option>`).join('');
const compteOptsFor = (clientId, pre = '') => `<option value="">— Choisir —</option>`
  + db.comptes.filter(c => c.statut === 'ACTIF' && (!clientId || clientId === '__none__' ? true : c.client_id === clientId))
    .map(c => {
      const cl = db.clients.find(x => x.id === c.client_id);
      return `<option value="${esc(c.id)}" ${c.id === pre ? 'selected' : ''}>${esc(c.numero_compte_interne || '')} — ${esc(cl ? cl.nom_complet : '?')}</option>`;
    }).join('');
const typeCompteOpts = () => db.types_compte.filter(t => t.actif)
  .map(t => `<option value="${t.id}">${esc(t.nom)} — min ${money(t.depot_min)}, frais ${money(t.frais_ouv)}</option>`).join('');
const typePretOpts = () => `<option value="">— Choisir —</option>`
  + db.types_pret.filter(t => t.actif).map(t => `<option value="${t.id}">${esc(t.nom)} (${t.taux_mensuel}%/mois, max ${t.duree_max} mois)</option>`).join('');
const roleOpts = pre => ['ADMIN', 'AGENT', 'CAISSIER'].map(r => `<option value="${r}" ${pre === r ? 'selected' : ''}>${ROLE_LBL[r]}</option>`).join('');

function simPret(f) {
  if (!f) return;
  const box = f.querySelector('#sim');
  if (!box) return;
  const tp = db.types_pret.find(t => String(t.id) === f.elements.type_pret_id.value);
  const c = +f.elements.montant.value;
  const d = +f.elements.duree_mois.value;
  if (!tp) { box.textContent = 'Choisissez un type de prêt.'; return; }
  if (!(c > 0) || !(d > 0)) {
    box.innerHTML = `Taux <b>${tp.taux_mensuel}%</b>/mois · Montant ${money(tp.montant_min)}–${money(tp.montant_max)} · Durée max ${tp.duree_max} mois`;
    return;
  }
  const s = simul(c, tp.taux_mensuel, d);
  box.innerHTML = `Taux <b>${tp.taux_mensuel}%</b>/mois · Intérêt ${money(s.int)} · Total ${money(s.tot)} · <b>Mensualité ${money(s.mens)}</b> · Frais dossier ${money(tp.frais)}`;
}

function updateOpPreview(form) {
  const box = form?.querySelector('#op_preview');
  if (!box) return;
  const cp = db.comptes.find(x => x.id === form.elements.compte_id?.value);
  if (!cp) { box.style.display = 'none'; return; }
  const cl = db.clients.find(x => x.id === cp.client_id);
  const m = +form.elements.montant?.value || 0;
  const isRet = form.elements.type_op?.value === 'RETRAIT';
  const proj = isRet ? r2(+cp.solde - m) : r2(+cp.solde + m);
  box.style.display = 'block';
  box.className = proj < 0 ? 'alert danger' : 'alert success';
  box.innerHTML = `<b>Aperçu compte ${esc(cp.numero_compte_interne)}</b> (${esc(cl?.nom_complet || '?')}) : Solde actuel <b>${money(cp.solde)}</b> → Solde projeté : <b>${money(proj)}</b>`;
}

// ==================== GLOBAL SEARCH ====================
function openGlobalSearch() {
  modal(`<h2>Recherche globale AYIFIN</h2>
    <input id="gsearch_in" placeholder="Tapez un nom, téléphone, NIF/CIN, n° compte, n° prêt…" autofocus>
    <div id="gsearch_res" style="margin-top:12px"></div>`, true);
  const input = $('#gsearch_in');
  const res = $('#gsearch_res');
  const run = () => {
    const q = (input.value || '').trim().toLowerCase();
    if (!q) { res.innerHTML = '<small>Saisissez au moins 2 caractères pour rechercher dans les clients, comptes, prêts et transactions.</small>'; return; }
    const cls = db.clients.filter(c => [
      c.nom_complet, c.nif_cin, c.telephone, c.numero_client, c.contact_urgence_nom, c.contact_urgence_telephone,
    ].some(v => String(v || '').toLowerCase().includes(q))).slice(0, 6);
    const cps = db.comptes.filter(c => String(c.numero_compte_interne || '').toLowerCase().includes(q)).slice(0, 6);
    const prs = db.prets.filter(p => String(p.numero_pret || '').toLowerCase().includes(q)).slice(0, 6);
    const trxs = db.transactions.filter(t => [t.type_transaction, t.description, t.id].some(v => String(v || '').toLowerCase().includes(q))).slice(0, 5);
    const us = (db.users || []).filter(u => [u.nom_complet, u.username, u.email].some(v => String(v || '').toLowerCase().includes(q))).slice(0, 4);

    res.innerHTML = [
      cls.map(c => `<a class="row" href="#/client/${esc(c.id)}" data-a="closeM"><div><b>Client : ${esc(c.nom_complet)}</b><small>${esc(c.nif_cin)} · ${esc(c.telephone)}</small></div></a>`).join(''),
      cps.map(c => `<a class="row" href="#/compte/${esc(c.id)}" data-a="closeM"><div><b>Compte : ${esc(c.numero_compte_interne)}</b><small>Solde ${money(c.solde)}</small></div></a>`).join(''),
      prs.map(p => `<a class="row" href="#/pret/${esc(p.id)}" data-a="closeM"><div><b>Prêt : ${esc(p.numero_pret)}</b>${statutBadge(p.statut)}<small>Reste ${money(p.solde_restant)}</small></div></a>`).join(''),
      trxs.map(t => `<div class="row"><div><b>Transaction : ${esc(t.type_transaction)}</b><small>${fd(t.date_transaction)} · ${esc(t.description || '')}</small></div><div class="amt">${money(t.montant)}</div></div>`).join(''),
      us.map(u => `<div class="row"><div><b>Utilisateur : ${esc(u.nom_complet || u.username)}</b><small>${esc(u.role)}</small></div></div>`).join(''),
    ].filter(Boolean).join('') || '<div class="empty">Aucun résultat trouvé</div>';
  };
  input?.addEventListener('input', run);
  setTimeout(() => { input?.focus(); run(); }, 40);
}

// ==================== SUBMISSIONS ====================
const entFields = (e, sa) => `
  <label>Nom de l'institution *<input name="nom" required value="${esc(e.nom || '')}"></label>
  <label>Slogan<input name="slogan" value="${esc(e.slogan || '')}"></label>
  <label>Adresse<input name="adresse" value="${esc(e.adresse || '')}"></label>
  <label>Téléphone<input name="telephone" value="${esc(e.telephone || '')}"></label>
  <label>Email<input name="email" type="email" value="${esc(e.email || '')}"></label>
  <div class="form-grid">
    <label>Devise<select name="devise">${['HTG', 'USD', 'EUR'].map(v => `<option ${e.devise === v ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
    <label>Couleur institutionnelle<input name="couleur" type="color" value="${esc(e.couleur || '#0b2559')}"></label>
  </div>
  <label>Logo (image, 2 Mo max)<input name="logo_file" type="file" accept="image/*"></label>
  ${!sa ? `<h3>Modèles & Personnalisation des documents</h3>
    <div class="form-grid">
      <label>Préfixe numérotation documents<input name="doc_prefix" value="${esc(e.settings_json?.doc_prefix || 'AYF-DOC')}"></label>
      <label>Mention cachet<input name="cachet_text" value="${esc(e.settings_json?.cachet_text || e.nom || '')}"></label>
      <label>Intitulé signature responsable<input name="signature_label" value="${esc(e.settings_json?.signature_label || 'Le Responsable / Direction')}"></label>
    </div>
    <label>Pied de page des documents<input name="doc_footer" value="${esc(e.settings_json?.doc_footer || '')}"></label>` : ''}
  ${sa ? `<label>Utilisateurs max<input name="max_users" type="number" min="1" value="${e.max_users || 10}" required></label>
    <label>Plan<select name="plan">${['STANDARD', 'PRO', 'PREMIUM'].map(v => `<option ${e.plan === v ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
    <label>Fin du contrat (vide = illimité)<input name="date_contrat_fin" type="date" value="${esc(e.date_contrat_fin || '')}"></label>
    <label>Notes internes<textarea name="notes" rows="2">${esc(e.notes || '')}</textarea></label>` : ''}`;

const SUB = {
  async flogin(_f, d) {
    await sbSignIn(d.email.trim(), d.pw);
    await initSession();
  },
  async fclient(_f, d) {
    const id = d.client_id || '';
    const perm = id ? 'client.update' : 'client.create';
    if (!hasPermission(role(), perm)) throw new Error('Action non autorisée pour votre rôle.');

    const existing = id ? db.clients.find(x => x.id === id) : null;
    if (id && !existing) throw new Error('Client introuvable.');

    const { basePayload, emergencyPayload, optionalExtras } = validateAndBuildClientPayload(d, {
      existingClients: db.clients,
      editingClientId: id,
      existingClient: existing,
      todayIso: today(),
      requireEmergencyContact: true,
    });

    const fullPayload = { ...basePayload, ...emergencyPayload, ...optionalExtras };

    if (!syncState.online) {
      const localId = id || ('local-' + uuid());
      const offlinePayload = id
        ? { ...fullPayload, client_id: id, expected_updated_at: d.expected_updated_at || existing?.updated_at || existing?.created_at || '' }
        : { ...fullPayload, local_temp_id: localId };

      await enqueueOfflineOp(syncState, {
        entId: db.entreprise.id,
        userId: db.user.id,
        type: id ? 'CLIENT_UPDATE' : 'CLIENT_CREATE',
        payload: offlinePayload,
        summary: `${id ? 'Modification' : 'Création'} client : ${basePayload.nom_complet}`,
      });

      // Mise à jour optimiste du cache local pour consultation/impression immédiate hors ligne
      if (id && existing) {
        Object.assign(existing, fullPayload, { is_local_offline: true, updated_at: new Date().toISOString() });
      } else {
        db.clients.push({
          id: localId,
          entreprise_id: db.entreprise.id,
          ...fullPayload,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          is_local_offline: true,
        });
      }
      await saveLocalCache();
      toast('Dossier client enregistré en file hors ligne (en attente de confirmation serveur).');
      closeM();
      render();
      return;
    }

    const sendPayload = { ...fullPayload };
    const optionalSet = new Set(OPTIONAL_V8_CLIENT_COLUMNS);
    const emergencySet = new Set(EMERGENCY_COLUMNS);
    let savedOk = false;

    for (let i = 0; i <= optionalSet.size; i++) {
      const res = await (id
        ? sb.from('clients').update(sendPayload).eq('id', id)
        : sb.from('clients').insert({ ...sendPayload, entreprise_id: db.entreprise.id }));

      if (!res.error) {
        savedOk = true;
        break;
      }

      const missing = detectMissingColumn(res.error);
      if (missing && emergencySet.has(missing)) {
        throw new Error(`La colonne « ${missing} » du contact d'urgence est absente de votre base Supabase. Exécutez d'abord migrations/006_client_emergency_contact.sql dans Supabase SQL Editor.`);
      }
      if (missing && optionalSet.has(missing) && Object.prototype.hasOwnProperty.call(sendPayload, missing)) {
        delete sendPayload[missing];
        continue;
      }
      throw res.error;
    }

    if (!savedOk) throw new Error('Échec de l\'enregistrement du client.');
    toast('Dossier client enregistré.');
    closeM();
    await refresh();
    render();
  },

  async fclientdoc(f, d) {
    const file = f.querySelector('[name="doc_file"]')?.files?.[0];
    if (!file) throw new Error('Veuillez sélectionner un fichier.');
    const path = `${db.entreprise.id}/${d.client_id}/${Date.now()}-${file.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    await sbUploadPrivate('client-docs', path, file);
    const { error } = await sb.from('client_documents').insert({
      entreprise_id: db.entreprise.id,
      client_id: d.client_id,
      titre: d.titre.trim(),
      nom_fichier: file.name,
      storage_path: path,
      uploaded_by: db.user.id,
    });
    if (error) throw error;
    toast('Pièce justificative enregistrée dans le stockage privé.');
    await loadAll();
    render();
  },

  async fcompte(_f, d) {
    const opUuid = d.op_uuid || uuid();
    const args = { p_client: d.client_id, p_type: +d.type_compte_id, p_depot: r2(+d.depot_init || 0), p_date: d.date || today() };
    if (!syncState.online) {
      await enqueueOfflineOp(syncState, {
        entId: db.entreprise.id,
        userId: db.user.id,
        type: 'COMPTE_OPEN',
        payload: args,
        summary: `Ouverture de compte (dépôt ${money(args.p_depot)})`,
      });
      toast('Ouverture de compte mise en file hors ligne (EN ATTENTE DE CONFIRMATION DU SERVEUR).');
      closeM();
      render();
      return;
    }
    let newId;
    try {
      newId = await sbRpc('rpc_ouvrir_compte', { ...args, p_op_uuid: opUuid });
    } catch (rpcErr) {
      if (/PGRST202|p_op_uuid/i.test(String(rpcErr?.code || '') + ' ' + String(rpcErr?.message || ''))) {
        newId = await sbRpc('rpc_ouvrir_compte', args);
      } else {
        throw rpcErr;
      }
    }
    // Champs épargne programmée optionnels (si migration 002 appliquée)
    if (newId && d.categorie && d.categorie !== 'ORDINAIRE') {
      await sb.from('comptes').update({
        categorie: d.categorie,
        objectif_montant: +d.objectif_montant || null,
        objectif_date: d.objectif_date || null,
        frequence: d.frequence || null,
      }).eq('id', newId).then(() => {}, () => {});
    }
    toast('Compte créé.');
    closeM();
    await refresh();
    render();
  },

  async fop(f, d) {
    const isRet = d.type_op === 'RETRAIT';
    const opUuid = d.op_uuid || uuid();
    if (f?.elements?.op_uuid && !f.elements.op_uuid.value) {
      f.elements.op_uuid.value = opUuid;
    }
    const montant = r2(+d.montant);
    if (!(montant > 0)) throw new Error('Le montant doit être supérieur à 0.');
    const args = { p_compte: d.compte_id, p_montant: montant, p_date: d.date || today(), p_desc: d.description || null };
    const cp = db.comptes.find(x => x.id === d.compte_id);
    if (!cp) throw new Error('Compte introuvable.');
    if (cp.statut !== 'ACTIF') throw new Error('Ce compte n\'est pas actif.');
    const cl = db.clients.find(x => x.id === cp.client_id);

    if (!syncState.online) {
      const avail = computeEffectiveAvailableBalance(cp, syncState.outbox);
      if (isRet && montant > avail) {
        throw new Error(`Solde disponible insuffisant (${money(avail)} disponible compte tenu des opérations hors ligne en attente).`);
      }
      const op = await enqueueOfflineOp(syncState, {
        entId: db.entreprise.id,
        userId: db.user.id,
        type: isRet ? 'RETRAIT' : 'DEPOT',
        payload: args,
        summary: `${isRet ? 'Retrait' : 'Dépôt'} ${money(args.p_montant)} — ${cp?.numero_compte_interne || ''}`,
      });
      toast('Opération enregistrée hors ligne (EN ATTENTE DE CONFIRMATION DU SERVEUR).');
      closeM();
      render();
      const rec = buildReceiptDocument({
        title: `Reçu provisoire de ${isRet ? 'retrait' : 'dépôt'}`,
        refTag: 'PROV',
        amount: args.p_montant,
        clientName: cl?.nom_complet || '?',
        accountNum: cp?.numero_compte_interne || '',
        opDate: args.p_date,
        description: args.p_desc,
        operatorName: db.user?.nom_complet || db.user?.username,
        provisional: true,
      }, db);
      openDocPreview(rec.title, rec.html, { db, allowThermal: true, provisional: true, docType: 'RECU_PROVISOIRE' });
      return op;
    }

    if (isRet && montant > r2(cp.solde)) {
      throw new Error(`Solde insuffisant (${money(cp.solde)} disponible).`);
    }

    try {
      await sbRpc(isRet ? 'rpc_retrait' : 'rpc_depot', { ...args, p_op_uuid: opUuid });
    } catch (rpcErr) {
      if (/PGRST202|p_op_uuid|function .* does not exist/i.test(String(rpcErr?.code || '') + ' ' + String(rpcErr?.message || ''))) {
        throw new Error('Migration SQL AYIFIN_FINANCIAL_INTEGRITY_FIX.sql requise dans Supabase avant d\'exécuter des dépôts ou retraits sécurisés.');
      }
      throw rpcErr;
    }
    if (f?.elements?.op_uuid) f.elements.op_uuid.value = uuid();
    toast('Opération enregistrée et confirmée.');
    closeM();
    await refresh();
    render();
  },

  async fpret(_f, d) {
    const opUuid = d.op_uuid || uuid();
    const args = {
      p_client: d.client_id,
      p_compte: d.compte_id,
      p_type: +d.type_pret_id,
      p_montant: r2(+d.montant),
      p_duree: +d.duree_mois,
      p_date: d.date_debut || today(),
    };
    if (!syncState.online) {
      await enqueueOfflineOp(syncState, {
        entId: db.entreprise.id,
        userId: db.user.id,
        type: 'PRET_DEMANDE',
        payload: args,
        summary: `Demande de crédit ${money(args.p_montant)} (${args.p_duree} mois)`,
      });
      toast('Demande mise en file hors ligne (EN ATTENTE DE CONFIRMATION DU SERVEUR).');
      closeM();
      render();
      return;
    }
    let pretId;
    try {
      pretId = await sbRpc('rpc_creer_pret', { ...args, p_op_uuid: opUuid });
    } catch (rpcErr) {
      if (/PGRST202|p_op_uuid/i.test(String(rpcErr?.code || '') + ' ' + String(rpcErr?.message || ''))) {
        pretId = await sbRpc('rpc_creer_pret', args);
      } else {
        throw rpcErr;
      }
    }
    if (pretId && (d.revenus_mensuels || d.charges_mensuelles || d.motif_credit || d.commentaire_agent)) {
      await sb.from('prets').update({
        revenus_mensuels: +d.revenus_mensuels || null,
        charges_mensuelles: +d.charges_mensuelles || null,
        motif_credit: d.motif_credit || null,
        commentaire_agent: d.commentaire_agent || null,
      }).eq('id', pretId).then(() => {}, () => {});
    }
    toast('Demande enregistrée. En attente d\'approbation de l\'administrateur.');
    closeM();
    await refresh();
    render();
  },

  async fpaypret(f, d) {
    const opUuid = d.op_uuid || uuid();
    if (f?.elements?.op_uuid && !f.elements.op_uuid.value) f.elements.op_uuid.value = opUuid;
    const montant = r2(+d.montant);
    if (!(montant > 0)) throw new Error('Le montant doit être supérieur à 0.');
    const args = { p_pret: d.pret_id, p_montant: montant, p_date: d.date || today(), p_desc: d.description || null };
    if (!syncState.online) {
      await enqueueOfflineOp(syncState, {
        entId: db.entreprise.id,
        userId: db.user.id,
        type: 'PRET_PAIEMENT',
        payload: args,
        summary: `Remboursement prêt ${money(args.p_montant)}`,
      });
      toast('Paiement mis en file hors ligne (EN ATTENTE DE CONFIRMATION DU SERVEUR).');
      closeM();
      render();
      return;
    }
    try {
      await sbRpc('rpc_payer_pret', { ...args, p_op_uuid: opUuid });
    } catch (rpcErr) {
      if (/PGRST202|p_op_uuid/i.test(String(rpcErr?.code || '') + ' ' + String(rpcErr?.message || ''))) {
        await sbRpc('rpc_payer_pret', args);
      } else {
        throw rpcErr;
      }
    }
    toast('Paiement enregistré.');
    closeM();
    await refresh();
    render();
  },

  async fgarantie(_f, d) {
    const { error } = await sb.from('garanties').insert({
      entreprise_id: db.entreprise.id,
      pret_id: d.pret_id,
      type: d.type,
      description: d.description || null,
      valeur: +d.valeur || 0,
    });
    if (error) throw error;
    toast('Garantie ajoutée.');
    closeM();
    await loadAll();
    render();
  },

  async fcloture_caisse(_f, d) {
    if (!syncState.online) throw new Error('La clôture de caisse nécessite une connexion serveur.');
    await submitCashClosing(db, d);
    await loadAll();
    render();
  },

  async fent(f, d) {
    const id = d.ent_id;
    const ent = isSA() ? SA.entreprises.find(x => x.id === id) : db.entreprise;
    if (!ent) throw new Error('Entreprise introuvable');
    let logo_url = ent.logo_url;
    const file = f.querySelector('[name="logo_file"]')?.files?.[0];
    if (file) logo_url = await sbUploadPublic('logos', `${id}/logo-${Date.now()}.${(file.name.split('.').pop() || 'png').toLowerCase()}`, file);

    const p = {
      nom: d.nom.trim(), slogan: d.slogan || null, adresse: d.adresse || null,
      telephone: d.telephone || null, email: d.email || null,
      devise: d.devise || 'HTG', couleur: d.couleur || '#0b2559', logo_url,
    };
    const settings_json = {
      ...(ent.settings_json || {}),
      doc_prefix: d.doc_prefix || 'AYF-DOC',
      cachet_text: d.cachet_text || d.nom.trim(),
      signature_label: d.signature_label || 'Le Responsable / Direction',
      doc_footer: d.doc_footer || '',
    };
    if (isSA()) {
      p.max_users = Math.max(1, +d.max_users || 1);
      p.plan = d.plan || 'STANDARD';
      p.date_contrat_fin = d.date_contrat_fin || null;
      p.notes = d.notes || null;
    }
    let { error } = await sb.from('entreprises').update({ ...p, settings_json }).eq('id', id);
    if (error && /settings_json/i.test(error.message || '')) {
      ({ error } = await sb.from('entreprises').update(p).eq('id', id));
    }
    if (error) throw error;
    if (!isSA()) {
      Object.assign(db.entreprise, p, { settings_json });
      setCurrency(p.devise);
      applyEnterpriseBranding(db.entreprise);
    }
    toast('Institution mise à jour.');
    closeM();
    if (isSA()) await loadSA(); else await loadAll();
    render();
  },

  async fentnew(f, d) {
    const pw = d.admin_pw || '';
    if (pw.length < 8) throw new Error('Mot de passe administrateur : 8 caractères minimum.');
    const id = await sbRpc('sa_create_entreprise', {
      p_nom: d.nom, p_slogan: d.slogan || null, p_adresse: d.adresse || null,
      p_tel: d.telephone || null, p_email: d.email || null,
      p_devise: d.devise || 'HTG', p_max_users: +d.max_users || 10,
      p_date_fin: d.date_contrat_fin || null, p_plan: d.plan || 'STANDARD', p_notes: d.notes || null,
    });
    const file = f.querySelector('[name="logo_file"]')?.files?.[0];
    if (file) {
      try {
        const url = await sbUploadPublic('logos', `${id}/logo-${Date.now()}.${(file.name.split('.').pop() || 'png').toLowerCase()}`, file);
        await sb.from('entreprises').update({ logo_url: url }).eq('id', id);
      } catch { /* ignore */ }
    }
    try {
      const em = d.admin_email.trim().toLowerCase();
      const { userId, profileCreatedByEdge } = await sbCreateAuthUser(em, pw, {
        entreprise_id: id, username: em.split('@')[0], nom_complet: d.admin_nom, telephone: d.admin_tel || null, role: 'ADMIN',
      });
      if (!profileCreatedByEdge) {
        await sbRpc('register_profile', { p_id: userId, p_entreprise: id, p_username: em.split('@')[0], p_nom: d.admin_nom, p_tel: d.admin_tel || null, p_role: 'ADMIN', p_email: em });
      }
      toast('Entreprise et administrateur créés.');
    } catch (e) {
      toast('Entreprise créée, mais administrateur NON créé : ' + errMsg(e), true);
    }
    if (d.onboarding_id) {
      try { await markOnboardingConverted(d.onboarding_id, id); } catch { /* ignore */ }
    }
    closeM();
    await loadSA();
    location.hash = '#/entreprise/' + id;
    render();
  },

  async fuser(_f, d) {
    const em = (d.email || '').trim().toLowerCase();
    if ((d.pw || '').length < 8) throw new Error('Mot de passe : 8 caractères minimum.');
    await sbRpc('rpc_check_user_quota', { p_entreprise: d.ent_id });
    const { userId, profileCreatedByEdge } = await sbCreateAuthUser(em, d.pw, {
      entreprise_id: d.ent_id, username: em.split('@')[0], nom_complet: d.nom_complet, telephone: d.telephone || null, role: d.role,
    });
    if (!profileCreatedByEdge) {
      await sbRpc('register_profile', { p_id: userId, p_entreprise: d.ent_id, p_username: em.split('@')[0], p_nom: d.nom_complet, p_tel: d.telephone || null, p_role: d.role, p_email: em });
    }
    toast('Utilisateur créé.');
    closeM();
    if (isSA()) await loadSA(); else await loadAll();
    render();
  },

  async fuseredit(_f, d) {
    const { error } = await sb.from('users').update({ nom_complet: d.nom_complet || null, telephone: d.telephone || null, role: d.role, actif: d.actif === '1' }).eq('id', d.uid);
    if (error) throw error;
    toast('Utilisateur mis à jour.');
    closeM();
    if (isSA()) await loadSA(); else await loadAll();
    render();
  },

  async fprofil(f, d) {
    let avatar_url = db.user.avatar_url;
    const file = f.querySelector('[name="avatar_file"]')?.files?.[0];
    if (file) avatar_url = await sbUploadPublic('avatars', `${db.user.id}/avatar-${Date.now()}.${(file.name.split('.').pop() || 'png').toLowerCase()}`, file);
    const p = { nom_complet: d.nom_complet || null, telephone: d.telephone || null, avatar_url };
    const { error } = await sb.from('users').update(p).eq('id', db.user.id);
    if (error) throw error;
    Object.assign(db.user, p);
    toast('Profil mis à jour.');
    closeM();
    render();
  },

  async fpw(_f, d) {
    if ((d.pw || '').length < 8) throw new Error('8 caractères minimum.');
    if (d.pw !== d.pw2) throw new Error('Les mots de passe ne correspondent pas.');
    await sbUpdatePw(d.pw);
    notifyAuthEvent('password_changed').catch(() => {});
    toast('Mot de passe modifié.');
    closeM();
  },

  async ftc(_f, d) {
    const p = {
      nom: (d.nom || '').trim(),
      taux: parseFloat(d.taux) || 0,
      depot_min: parseFloat(d.depot_min) || 0,
      frais_ouv: parseFloat(d.frais_ouv) || 0,
      frais_mens: parseFloat(d.frais_mens) || 0,
      actif: d.actif === '1',
    };
    if (!p.nom) throw new Error('Le nom est obligatoire.');
    const { error } = d.id
      ? await sb.from('types_compte').update(p).eq('id', +d.id)
      : await sb.from('types_compte').insert({ ...p, entreprise_id: db.entreprise.id });
    if (error) throw error;
    toast('Type de compte enregistré.');
    closeM();
    await loadAll();
    render();
  },

  async ftp(_f, d) {
    const p = {
      nom: (d.nom || '').trim(),
      taux_mensuel: parseFloat(d.taux_mensuel) || 0,
      duree_max: parseInt(d.duree_max, 10) || 1,
      montant_min: parseFloat(d.montant_min) || 0,
      montant_max: parseFloat(d.montant_max) || 0,
      frais: parseFloat(d.frais) || 0,
      actif: d.actif === '1',
    };
    if (!p.nom) throw new Error('Le nom est obligatoire.');
    if (p.taux_mensuel <= 0) throw new Error('Le taux mensuel doit être supérieur à 0.');
    if (p.montant_max < p.montant_min) throw new Error('Le montant maximum doit être supérieur au minimum.');
    const { error } = d.id
      ? await sb.from('types_pret').update(p).eq('id', +d.id)
      : await sb.from('types_pret').insert({ ...p, entreprise_id: db.entreprise.id });
    if (error) throw error;
    toast('Type de prêt enregistré.');
    closeM();
    await loadAll();
    render();
  },

  async fentplan(_f, d) {
    const plan = d.plan;
    const duree = plan === 'CUSTOM' ? parseInt(d.duree_mois, 10) : null;
    const prix = plan === 'CUSTOM' ? parseFloat(d.prix) : null;
    const maxu = plan === 'CUSTOM' && d.max_users ? parseInt(d.max_users, 10) : null;
    await sbApplyPlan(d.ent_id, plan, duree, prix, maxu);
    toast('Plan appliqué et contrat mis à jour.');
    closeM();
    await loadSA();
    render();
  },

  async fagence(_f, d) {
    const { error } = await sb.from('agences').insert({
      entreprise_id: db.entreprise.id,
      nom: d.nom.trim(),
      adresse: d.adresse || null,
      telephone: d.telephone || null,
      actif: true,
    });
    if (error) throw error;
    toast('Agence ajoutée.');
    closeM();
    await loadAll();
    render();
  },

  // AYIFIN SUPERADMIN PRO Forms
  async fsapro_inc(_f, d) {
    if (!isSA()) throw new Error('Action réservée au SuperAdmin.');
    await saveIncident(d, db.user.id);
    toast('Incident enregistré.');
    closeM();
    await loadSA();
    render();
  },
  async fsapro_sec(_f, d) {
    if (!isSA()) throw new Error('Action réservée au SuperAdmin.');
    await saveSecurityAlert(d, db.user.id);
    toast('Alerte sécurité créée.');
    closeM();
    await loadSA();
    render();
  },
  async fsapro_bill(_f, d) {
    if (!isSA()) throw new Error('Action réservée au SuperAdmin.');
    await saveBillingRecord(d, db.user.id);
    toast('Facture enregistrée.');
    closeM();
    await loadSA();
    render();
  },
  async fsapro_tkt(_f, d) {
    if (!isSA()) throw new Error('Action réservée au SuperAdmin.');
    const t = await createTicket(d, db.user);
    if (t?.id) saProState.activeTicketId = t.id;
    toast('Ticket de support créé.');
    closeM();
    await loadSA();
    render();
  },
  async fsapro_tmsg(f, d) {
    if (!isSA()) throw new Error('Action réservée au SuperAdmin.');
    await addTicketMessage(d.ticket_id, d.entreprise_id || null, d.message, Boolean(d.is_internal), db.user);
    f.reset();
    toast('Message ajouté au ticket.');
    await loadSA();
    render();
  },
  async fsapro_onb(_f, d) {
    if (!isSA()) throw new Error('Action réservée au SuperAdmin.');
    await createOnboarding(d, db.user.id);
    toast('Dossier d\'intégration créé.');
    closeM();
    await loadSA();
    render();
  },
  async fsapro_onbdoc(_f, d) {
    if (!isSA()) throw new Error('Action réservée au SuperAdmin.');
    await addOnboardingDoc(d.onboarding_id, d);
    toast('Pièce d\'intégration ajoutée.');
    closeM();
    await loadSA();
    render();
  },
  async fsapro_flag(_f, d) {
    if (!isSA()) throw new Error('Action réservée au SuperAdmin.');
    await saveFeatureFlag(d, db.user.id);
    toast('Feature flag enregistré.');
    closeM();
    await loadSA();
    render();
  },
  async fsapro_ann(f, d) {
    if (!isSA()) throw new Error('Action réservée au SuperAdmin.');
    const targets = Array.from(f.querySelectorAll('[name="target_ents"]:checked')).map(x => x.value);
    await saveAnnouncement(d, targets, db.user.id);
    toast('Annonce publiée.');
    closeM();
    await loadSA();
    render();
  },
  async fsapro_maint(_f, d) {
    if (!isSA()) throw new Error('Action réservée au SuperAdmin.');
    await saveMaintenanceEvent(d, db.user.id);
    toast('Événement de continuité enregistré.');
    closeM();
    await loadSA();
    render();
  },

  // Centre de Sécurité Auth (SUPERADMIN)
  async fauthsec_settings(_f, d) {
    if (!isSA()) throw new Error('Action réservée au SuperAdmin.');
    await saveAuthSettings(d, db.user.id);
    toast('Paramètres de surveillance Auth enregistrés.');
    await loadSA();
    render();
  },
};

// ==================== ACTIONS ====================
const findUser = id => (isSA() ? SA.users : db.users).find(x => x.id === id);

const ACT = {
  closeM,
  gsearch: openGlobalSearch,

  async offlineboot() {
    const snap = offlineBootCandidate || (await idbGetLatestSnapshot());
    if (!snap) throw new Error('Aucune sauvegarde locale trouvée sur cet appareil.');
    await hydrateFromSnapshot(snap);
    toast('Session hors ligne ouverte (données en cache).');
    render();
  },

  async logout() {
    closeM();
    stopAuthHeartbeat();
    await notifyAuthEvent('logout').catch(() => {});
    clearTrackedSessionId();
    unsubscribe();
    await sbSignOut();
    db = EMPTY();
    SA = { entreprises: [], users: [], audit: [] };
    activeNotices = { announcements: [], maintenance: null };
    saProState.tab = 'overview';
    saProState.schemaReady = false;
    authSecState = EMPTY_AUTH_SEC();
    setCurrency('HTG');
    applyEnterpriseBranding(null);
    location.hash = '';
    render();
  },

  async forgot() {
    const em = await promptDialog('Mot de passe oublié', 'Entrez votre adresse email', '', true, 'nom@institution.ht');
    if (!em) return;
    await sbResetPw(em.trim());
    toast('Si ce compte existe, un lien de réinitialisation a été envoyé.');
  },

  newpw() {
    modal(`<h2>Nouveau mot de passe</h2><form id="fpw" class="form">
      <label>Nouveau mot de passe<input name="pw" type="password" minlength="8" required autocomplete="new-password"></label>
      <label>Confirmer<input name="pw2" type="password" minlength="8" required autocomplete="new-password"></label>
      <button class="btn big">Enregistrer</button></form>`);
  },
  chpw() { ACT.newpw(); },

  cform(id) {
    const perm = id ? 'client.update' : 'client.create';
    if (!hasPermission(role(), perm)) throw new Error('Action non autorisée pour votre rôle.');
    const c = db.clients.find(x => x.id === id) || {};
    const urg = getEmergencyContactInfo(c);
    const relationOpts = `<option value="">— Sélectionner le lien —</option>`
      + EMERGENCY_RELATIONS.map(rel => `<option value="${esc(rel)}" ${urg.lien === rel ? 'selected' : ''}>${esc(rel.charAt(0).toUpperCase() + rel.slice(1))}</option>`).join('');
    const statusOpts = CLIENT_STATUSES.map(st => `<option value="${st}" ${(c.statut || 'ACTIF') === st ? 'selected' : ''}>${st}</option>`).join('');

    modal(`<h2>${id ? 'Modifier le dossier client' : 'Nouveau dossier client'}</h2>
      <form id="fclient" class="form">
        <input type="hidden" name="client_id" value="${esc(id || '')}">
        <input type="hidden" name="expected_updated_at" value="${esc(c.updated_at || c.created_at || '')}">

        <h3>Informations personnelles</h3>
        <div class="form-grid">
          <label>Nom complet *<input name="nom_complet" required minlength="2" value="${esc(c.nom_complet || '')}"></label>
          <label>Code client<input name="numero_client" value="${esc(c.numero_client || '')}" placeholder="Optionnel"></label>
          <label>NIF / CIN *<input name="nif_cin" required minlength="3" value="${esc(c.nif_cin || '')}"></label>
          <label>Téléphone personnel *<input name="telephone" type="tel" required value="${esc(c.telephone || '')}" placeholder="Ex: +509 3700 0000"></label>
          <label>Email<input name="email" type="email" value="${esc(c.email || '')}"></label>
          <label>Date de naissance<input name="date_naissance" type="date" max="${today()}" value="${esc(c.date_naissance || '')}"></label>
          <label>Sexe<select name="sexe">${[['M', 'Masculin'], ['F', 'Féminin'], ['O', 'Autre'], ['N', 'Non précisé']].map(([v, l]) => `<option value="${v}" ${(c.sexe || 'N') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
          <label>Statut du client<select name="statut">${statusOpts}</select></label>
          <label>Ville<input name="ville" value="${esc(c.ville || '')}"></label>
          <label>Profession<input name="profession" value="${esc(c.profession || '')}"></label>
          <label>Employeur<input name="employeur" value="${esc(c.employeur || '')}"></label>
          <label>Personne de référence<input name="personne_reference" value="${esc(c.personne_reference || '')}"></label>
        </div>
        <label>Adresse complète<input name="adresse" value="${esc(c.adresse || '')}"></label>

        <fieldset class="emergency-fieldset">
          <legend>CONTACT D'URGENCE</legend>
          ${id && !urg.isComplete ? '<div class="alert warning" style="margin-bottom:10px">Veuillez renseigner ou compléter le contact d\'urgence (distinct du téléphone personnel du client).</div>' : ''}
          <div class="form-grid">
            <label>Nom complet du contact d'urgence *
              <input name="contact_urgence_nom" required minlength="2" value="${esc(urg.nom)}" placeholder="Nom et prénom du contact">
            </label>
            <label>Lien avec le client *
              <select name="contact_urgence_lien" required>${relationOpts}</select>
            </label>
            <label>Téléphone principal du contact *
              <input name="contact_urgence_telephone" type="tel" required value="${esc(urg.telephone)}" placeholder="Différent du téléphone du client">
            </label>
            <label>Téléphone secondaire (facultatif)
              <input name="contact_urgence_telephone_secondaire" type="tel" value="${esc(urg.telephone_secondaire)}">
            </label>
          </div>
          <label style="margin-top:10px">Adresse du contact (facultative)
            <input name="contact_urgence_adresse" value="${esc(urg.adresse)}">
          </label>
          <label style="margin-top:10px">Remarque complémentaire (facultative)
            <textarea name="contact_urgence_note" rows="2" placeholder="Précisions utiles (horaires joignables, etc.)">${esc(urg.note)}</textarea>
          </label>
          <label class="check-row" style="margin-top:10px">
            <input type="checkbox" name="contact_urgence_consentement" ${urg.consentement ? 'checked' : ''}>
            <span>Le contact d'urgence a autorisé le client à communiquer ses coordonnées à l'établissement.</span>
          </label>
        </fieldset>

        <button class="btn big">Enregistrer le dossier</button>${cancelBtn}
      </form>`, true);
  },

  async delc(id) {
    if (!isAdmin()) throw new Error('Seul l\'administrateur peut supprimer un client.');
    if (db.comptes.some(c => c.client_id === id) || db.prets.some(p => p.client_id === id)) {
      throw new Error('Impossible : ce client a des comptes ou des prêts.');
    }
    if (!(await confirmDialog('Supprimer le client', 'Confirmer la suppression définitive de ce client ?', 'Supprimer', true))) return;
    const { error } = await sb.from('clients').delete().eq('id', id);
    if (error) throw error;
    toast('Client supprimé.');
    location.hash = '#/clients';
    await loadAll();
    render();
  },

  ccompte(clientId) {
    modal(`<h2>Ouvrir un compte d'épargne</h2><form id="fcompte" class="form">
      <input type="hidden" name="op_uuid" value="${esc(uuid())}">
      <label>Client<select name="client_id" required>${clientOpts(clientId)}</select></label>
      <label>Type de compte<select name="type_compte_id" required>${typeCompteOpts()}</select></label>
      <div class="form-grid">
        <label>Dépôt initial<input name="depot_init" type="number" step="0.01" min="0" value="0"></label>
        <label>Date d'ouverture<input name="date" type="date" value="${today()}" required></label>
      </div>
      <label>Catégorie d'épargne<select name="categorie">
        <option value="ORDINAIRE">Épargne ordinaire</option>
        <option value="PROGRAMMEE">Épargne programmée</option>
        <option value="OBJECTIF">Épargne à objectif</option>
        <option value="TERME">Épargne à terme (selon produit)</option>
      </select></label>
      <div class="form-grid">
        <label>Montant cible (si objectif)<input name="objectif_montant" type="number" step="0.01" min="0"></label>
        <label>Date cible (si objectif)<input name="objectif_date" type="date"></label>
      </div>
      <label>Fréquence prévue<select name="frequence"><option value="">—</option><option value="HEBDO">Hebdomadaire</option><option value="MENSUEL">Mensuelle</option></select></label>
      <button class="btn big">Créer le compte</button>${cancelBtn}</form>`);
  },

  cdepot(compteId) {
    modal(`<h2>Dépôt sur compte</h2><form id="fop" class="form">
      <input type="hidden" name="op_uuid" value="${esc(uuid())}">
      <input type="hidden" name="type_op" value="DEPOT"><input type="hidden" name="compte_id" value="${esc(compteId)}">
      <div id="op_preview" class="alert" style="display:none"></div>
      <label>Montant<input name="montant" type="number" step="0.01" min="0.01" required></label>
      <label>Date<input name="date" type="date" value="${today()}" required></label>
      <label>Description<input name="description"></label>
      <button class="btn big">Valider le dépôt</button>${cancelBtn}</form>`);
    setTimeout(() => updateOpPreview($('#fop')), 30);
  },

  cretrait(compteId) {
    modal(`<h2>Retrait sur compte</h2><form id="fop" class="form">
      <input type="hidden" name="op_uuid" value="${esc(uuid())}">
      <input type="hidden" name="type_op" value="RETRAIT"><input type="hidden" name="compte_id" value="${esc(compteId)}">
      <div id="op_preview" class="alert" style="display:none"></div>
      <label>Montant<input name="montant" type="number" step="0.01" min="0.01" required></label>
      <label>Date<input name="date" type="date" value="${today()}" required></label>
      <label>Description<input name="description"></label>
      <button class="btn big">Valider le retrait</button>${cancelBtn}</form>`);
    setTimeout(() => updateOpPreview($('#fop')), 30);
  },

  async ccloture(id) {
    if (!syncState.online) throw new Error('Clôture impossible hors ligne : validation serveur et vérification de caisse obligatoires.');
    const cp = db.comptes.find(x => x.id === id);
    if (!cp) return;
    if (!(await confirmDialog('Clôturer le compte', `Clôturer ${cp.numero_compte_interne} ? Le solde de ${money(cp.solde)} sera remis au client.`, 'Clôturer', true))) return;
    const opUuid = uuid();
    try {
      await sbRpc('rpc_cloturer_compte', { p_compte: id, p_op_uuid: opUuid });
    } catch (rpcErr) {
      if (/PGRST202|p_op_uuid|function .* does not exist/i.test(String(rpcErr?.code || '') + ' ' + String(rpcErr?.message || ''))) {
        throw new Error('Migration SQL AYIFIN_FINANCIAL_INTEGRITY_FIX.sql requise dans Supabase avant de clôturer un compte.');
      }
      throw rpcErr;
    }
    toast('Compte clôturé.');
    await loadAll();
    render();
  },

  async ctoggle(id) {
    if (!syncState.online) throw new Error('Connexion requise.');
    const cp = db.comptes.find(x => x.id === id);
    if (!cp) return;
    const next = cp.statut === 'ACTIF' ? 'SUSPENDU' : 'ACTIF';
    const { error } = await sb.from('comptes').update({ statut: next }).eq('id', id);
    if (error) throw error;
    toast(`Statut du compte mis à jour : ${next}.`);
    await loadAll();
    render();
  },

  cpret() {
    modal(`<h2>Nouvelle demande de crédit</h2><form id="fpret" class="form">
      <input type="hidden" name="op_uuid" value="${esc(uuid())}">
      <div class="form-grid">
        <label>Client *<select name="client_id" required>${clientOpts()}</select></label>
        <label>Compte épargne associé *<select name="compte_id" required>${compteOptsFor('__none__')}</select></label>
        <label>Type de prêt *<select name="type_pret_id" required>${typePretOpts()}</select></label>
        <label>Montant demandé *<input name="montant" type="number" step="0.01" min="0.01" required></label>
        <label>Durée (mois) *<input name="duree_mois" type="number" min="1" value="12" required></label>
        <label>Date de début<input name="date_debut" type="date" value="${today()}" required></label>
        <label>Revenus mensuels déclarés<input name="revenus_mensuels" type="number" step="0.01" min="0"></label>
        <label>Charges mensuelles déclarées<input name="charges_mensuelles" type="number" step="0.01" min="0"></label>
      </div>
      <label>Motif du crédit<input name="motif_credit" placeholder="Ex: Fonds de roulement commerce"></label>
      <label>Commentaires de l'agent<textarea name="commentaire_agent" rows="2"></textarea></label>
      <div id="sim" class="alert warning"></div>
      <button class="btn big">Créer la demande</button>${cancelBtn}</form>`, true);
    setTimeout(() => simPret($('#fpret')), 50);
  },

  simcomp() {
    modal(`<h2>Simulateur comparatif de crédit</h2>
      <form id="fsimcomp" class="form">
        <div class="form-grid">
          <label>Produit de prêt<select id="sc_tp">${typePretOpts()}</select></label>
          <label>Montant principal<input id="sc_amt" type="number" value="25000" min="1"></label>
        </div>
        <div id="sc_out"></div>
      </form>`, true);
    const run = () => {
      const tp = db.types_pret.find(t => String(t.id) === $('#sc_tp').value) || db.types_pret[0];
      const amt = +$('#sc_amt').value || 25000;
      if (!tp) { $('#sc_out').innerHTML = '<small>Aucun produit de prêt configuré.</small>'; return; }
      const durs = [3, 6, 12, 18, 24, 36].filter(d => d <= tp.duree_max);
      if (!durs.length) durs.push(tp.duree_max);
      $('#sc_out').innerHTML = `<table><thead><tr><th>Durée</th><th class="num">Taux/mois</th><th class="num">Intérêt</th><th class="num">Total dû</th><th class="num">Mensualité</th></tr></thead><tbody>
        ${durs.map(d => {
          const s = simul(amt, tp.taux_mensuel, d);
          return `<tr><td>${d} mois</td><td class="num">${tp.taux_mensuel} %</td><td class="num">${money(s.int)}</td><td class="num"><b>${money(s.tot)}</b></td><td class="num green"><b>${money(s.mens)}</b></td></tr>`;
        }).join('')}
      </tbody></table>`;
    };
    $('#sc_tp')?.addEventListener('change', run);
    $('#sc_amt')?.addEventListener('input', run);
    setTimeout(run, 30);
  },

  async apret(id) {
    if (!syncState.online) throw new Error('L\'approbation et le décaissement sont strictement impossibles hors ligne.');
    const p = db.prets.find(x => x.id === id);
    if (!p || p.statut !== 'DEMANDE') throw new Error('Ce prêt n\'est plus en attente.');
    const net = r2(+p.montant - (+p.frais_dossier || 0));
    if (!(await confirmDialog('Approuver et décaisser', `Approuver ${p.numero_pret} et décaisser ${money(net)} (frais de dossier ${money(p.frais_dossier)} retenus) ?`, 'Approuver & décaisser'))) return;
    const opUuid = uuid();
    try {
      await sbRpc('rpc_approuver_pret', { p_pret: id, p_op_uuid: opUuid });
    } catch (rpcErr) {
      if (/PGRST202|p_op_uuid/i.test(String(rpcErr?.code || '') + ' ' + String(rpcErr?.message || ''))) {
        await sbRpc('rpc_approuver_pret', { p_pret: id });
      } else {
        throw rpcErr;
      }
    }
    toast('Prêt approuvé et décaissé.');
    await loadAll();
    render();
  },

  async rpret(id) {
    if (!syncState.online) throw new Error('Le rejet d\'un prêt nécessite une connexion serveur.');
    const p = db.prets.find(x => x.id === id);
    if (!p || p.statut !== 'DEMANDE') throw new Error('Ce prêt n\'est pas rejetable.');
    const motif = await promptDialog('Rejeter la demande', 'Motif du rejet', '', true);
    if (motif === null) return;
    await sbRpc('rpc_rejeter_pret', { p_pret: id, p_motif: motif });
    toast('Prêt rejeté.');
    await loadAll();
    render();
  },

  ppay(id) {
    const p = db.prets.find(x => x.id === id);
    if (!p) return;
    modal(`<h2>Paiement ${esc(p.numero_pret)}</h2><form id="fpaypret" class="form">
      <input type="hidden" name="op_uuid" value="${esc(uuid())}">
      <input type="hidden" name="pret_id" value="${esc(id)}">
      <div class="alert">Reste à payer : <b>${money(p.solde_restant)}</b> · Mensualité : ${money(p.mensualite)}</div>
      <label>Montant<input name="montant" type="number" step="0.01" min="0.01" max="${p.solde_restant}" value="${Math.min(p.mensualite, p.solde_restant)}" required></label>
      <label>Date<input name="date" type="date" value="${today()}" required></label>
      <label>Description<input name="description"></label>
      <button class="btn big">Valider le paiement</button>${cancelBtn}</form>`);
  },

  earlypay(id) {
    const p = db.prets.find(x => x.id === id);
    if (!p) return;
    const pays = db.paiements_pret.filter(x => x.pret_id === id);
    const sim = computeImputation(p.solde_restant, p, pays);
    modal(`<h2>Calcul de remboursement anticipé (${esc(p.numero_pret)})</h2>
      <div class="alert">
        Solde contractuel restant pour solder intégralement le prêt : <b>${money(p.solde_restant)}</b><br>
        Imputation prévue : Intérêt restant <b>${money(sim.interet_paye)}</b> + Capital restant <b>${money(sim.capital_rembourse)}</b>.<br>
        <small>Note : les paiements historiques ne sont jamais modifiés rétroactivement.</small>
      </div>
      <div class="acts"><button class="btn" data-a="ppay" data-id="${esc(id)}">Encaisser le solde</button>${cancelBtn}</div>`);
  },

  addgar(id) {
    modal(`<h2>Ajouter une garantie</h2><form id="fgarantie" class="form">
      <input type="hidden" name="pret_id" value="${esc(id)}">
      <label>Type de garantie<select name="type"><option value="EPARGNE">Épargne bloquée / Espèces</option><option value="MATERIEL">Bien matériel</option><option value="IMMOBILIER">Bien immobilier</option><option value="CAUTION">Caution solidaire</option></select></label>
      <label>Description *<textarea name="description" required></textarea></label>
      <label>Valeur estimée<input name="valeur" type="number" step="0.01" min="0" value="0" required></label>
      <button class="btn big">Enregistrer</button>${cancelBtn}</form>`);
  },

  // Documents triggers
  cdoc(id, ds) {
    const doc = buildClientDocument(ds.kind, id, db);
    openDocPreview(doc.title, doc.html, { db, docType: 'CLIENT_' + ds.kind });
  },
  accdoc(id, ds) {
    const s = $(`#rel_start_${id}`)?.value || '';
    const e = $(`#rel_end_${id}`)?.value || '';
    const doc = buildAccountDocument(ds.kind, id, db, s, e);
    openDocPreview(doc.title, doc.html, { db, docType: 'COMPTE_' + ds.kind });
  },
  ldoc(id, ds) {
    const doc = buildLoanDocument(ds.kind, id, db);
    openDocPreview(doc.title, doc.html, { db, allowThermal: !!doc.allowThermal, docType: 'PRET_' + ds.kind });
  },
  trxrecu(id) {
    const t = db.transactions.find(x => x.id === id);
    if (!t) return;
    const cp = db.comptes.find(x => x.id === t.compte_id);
    const cl = cp ? db.clients.find(c => c.id === cp.client_id) : null;
    const doc = buildReceiptDocument({
      title: `Justificatif — ${t.type_transaction}`,
      refTag: 'TRX',
      amount: Math.abs(t.montant || 0),
      clientName: cl?.nom_complet || '—',
      accountNum: cp?.numero_compte_interne || '',
      opDate: t.date_transaction,
      description: t.description,
      operatorName: db.user?.nom_complet || db.user?.username,
    }, db);
    openDocPreview(doc.title, doc.html, { db, allowThermal: true, docType: 'RECU_TRX' });
  },
  oprecu(id, ds) {
    const list = ds.kind === 'D' ? db.depots : db.retraits;
    const o = list.find(x => x.id === id);
    if (!o) return;
    const cp = db.comptes.find(x => x.id === o.compte_id);
    const cl = cp ? db.clients.find(c => c.id === cp.client_id) : null;
    const doc = buildReceiptDocument({
      title: ds.kind === 'D' ? 'Reçu de dépôt' : 'Reçu de retrait',
      refTag: ds.kind === 'D' ? 'DEP' : 'RET',
      amount: o.montant,
      clientName: cl?.nom_complet || '?',
      accountNum: cp?.numero_compte_interne || '',
      opDate: o.date_operation,
      description: o.description,
      operatorName: db.user?.nom_complet || db.user?.username,
    }, db);
    openDocPreview(doc.title, doc.html, { db, allowThermal: true, docType: 'RECU_OP' });
  },
  offrecu(id) {
    const op = syncState.outbox.find(x => x.uuid === id);
    if (!op) return;
    const cp = db.comptes.find(x => x.id === op.payload?.p_compte);
    const cl = cp ? db.clients.find(c => c.id === cp.client_id) : null;
    const doc = buildReceiptDocument({
      title: `Reçu provisoire (${op.type})`,
      refTag: 'PROV',
      amount: op.payload?.p_montant || 0,
      clientName: cl?.nom_complet || '—',
      accountNum: cp?.numero_compte_interne || '',
      opDate: op.payload?.p_date || today(),
      description: op.payload?.p_desc || '',
      operatorName: db.user?.nom_complet || db.user?.username,
      provisional: true,
    }, db);
    openDocPreview(doc.title, doc.html, { db, allowThermal: true, provisional: true, docType: 'RECU_PROVISOIRE' });
  },
  async viewprivdoc(path) {
    const url = await sbSignedUrl('client-docs', path, 120);
    modal(`<h2>Pièce justificative sécurisée</h2>
      <p>Ce lien temporaire expire automatiquement dans 2 minutes.</p>
      <div class="acts"><a class="btn" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Télécharger / Ouvrir le document</a>${cancelBtn}</div>`);
  },

  // Rapports & rapprochement exports
  rprint: () => exportCurrentReport('print', db),
  rcsv: () => exportCurrentReport('csv', db),
  rxls: () => exportCurrentReport('xls', db),
  reconcsv: () => exportReconciliationCsv(db, syncState),
  async reconadjust(id, ds) {
    if (!isAdmin() && !isSA()) throw new Error('Action réservée à l\'administrateur ou au SuperAdmin.');
    if (!syncState.online) throw new Error('Connexion serveur requise pour valider un ajustement de rapprochement.');
    const expected = ds.expected !== undefined ? r2(+ds.expected) : null;
    const motif = await promptDialog(
      'Validation manuelle de rapprochement',
      `Compte ${ds.num || id} — Solde attendu d'après le grand livre : ${money(expected)}. Saisissez le motif comptable de régularisation (5 car. min.) :`,
      'Régularisation post-audit rapprochement comptable',
      true
    );
    if (!motif) return;
    if (motif.trim().length < 5) throw new Error('Motif trop court (5 caractères minimum).');
    if (!(await confirmDialog('Confirmer l\'alignement du solde', `Aligner le solde enregistré du compte ${ds.num || ''} sur ${money(expected)} ? Cette opération est tracée dans audit_log.`, 'Confirmer la régularisation', true))) return;
    const res = await applyValidatedAdjustment({ compteId: id, motif: motif.trim(), expectedSolde: expected, opUuid: uuid() });
    toast(res?.adjusted ? `Compte régularisé : ${money(res.old_solde)} → ${money(res.new_solde)}.` : (res?.message || 'Aucune modification requise.'));
    if (isSA()) await loadSA(); else await loadAll();
    render();
  },

  // Notifications
  async nread(id) {
    const { error } = await sb.from('notifications').update({ lu: true }).eq('id', id);
    if (error) throw error;
    await loadAll();
    render();
  },
  async nreadall() {
    const { error } = await sb.from('notifications').update({ lu: true }).eq('entreprise_id', db.entreprise.id).eq('lu', false);
    if (error) throw error;
    await loadAll();
    render();
  },

  // Sync & PWA & QA
  async syncnow() {
    await runSyncQueue(syncState, db, loadAll, render);
    toast('Synchronisation terminée.');
  },
  async syncretry(id) {
    await retryOutboxItem(syncState, db.entreprise.id, db.user.id, id);
    await runSyncQueue(syncState, db, loadAll, render);
  },
  async syncdiscard(id) {
    if (!(await confirmDialog('Annuler l\'opération locale', 'Supprimer cette opération en attente de la file locale ?', 'Annuler l\'opération', true))) return;
    await discardOutboxItem(syncState, db.entreprise.id, db.user.id, id);
    render();
  },
  async clearlocal() {
    if (!db.entreprise || !db.user) return;
    if (!(await confirmDialog('Vider le cache local', 'Effacer les données mises en cache sur cet appareil pour cette session ?', 'Vider', true))) return;
    await idbClearNamespace(makeNamespace(db.entreprise.id, db.user.id));
    syncState.outbox = [];
    syncState.history = [];
    toast('Cache local nettoyé.');
    render();
  },
  async pwainstall() {
    if (pwaState.deferredPrompt) {
      await pwaState.deferredPrompt.prompt();
      pwaState.deferredPrompt = null;
      render();
    } else if (pwaState.isIOS) {
      modal(`<h2>Installer AYIFIN sur iPhone / iPad</h2>
        <p>1. Touchez le bouton <b>Partager</b> dans Safari.<br>2. Sélectionnez <b>Sur l'écran d'accueil</b>.</p>${cancelBtn}`);
    }
  },
  runqa() {
    const s = simul(10000, 2, 6);
    const amo = buildAmortization(10000, 2, 6, '2026-01-01');
    const sumAmo = r2(amo.reduce((a, r) => a + r.montant_echeance, 0));
    const ok = s.int === 1200 && s.tot === 11200 && sumAmo === 11200;
    modal(`<h2>Diagnostics QA AYIFIN 8.0</h2>
      <div class="alert ${ok ? 'success' : 'danger'}">
        Calcul intérêt simple (10 000 à 2%/mois × 6) : <b>${ok ? 'VALIDE' : 'ERREUR'}</b><br>
        Somme échéancier amortissement : <b>${sumAmo}</b> (attendu 11 200)<br>
        IndexedDB disponible : <b>${typeof indexedDB !== 'undefined' ? 'OUI' : 'NON'}</b><br>
        Service Worker : <b>${'serviceWorker' in navigator ? 'SUPPORTÉ' : 'NON'}</b>
      </div>${cancelBtn}`);
  },

  // Settings, Users, Products, SuperAdmin
  cent() {
    const e = db.entreprise;
    if (!e) return;
    modal(`<h2>Configurer l'institution</h2><form id="fent" class="form"><input type="hidden" name="ent_id" value="${esc(e.id)}">${entFields(e, false)}<button class="btn big">Enregistrer</button>${cancelBtn}</form>`, true);
  },
  tcform(id) {
    const t = db.types_compte.find(x => String(x.id) === String(id)) || { actif: true };
    modal(`<h2>${id ? 'Modifier' : 'Nouveau'} type de compte</h2><form id="ftc" class="form"><input type="hidden" name="id" value="${esc(id || '')}">
      <label>Nom *<input name="nom" required value="${esc(t.nom || '')}"></label>
      <div class="form-grid">
        <label>Taux annuel (%)<input name="taux" type="number" step="0.01" min="0" value="${t.taux ?? 0}"></label>
        <label>Dépôt minimum<input name="depot_min" type="number" step="0.01" min="0" value="${t.depot_min ?? 0}"></label>
        <label>Frais d'ouverture<input name="frais_ouv" type="number" step="0.01" min="0" value="${t.frais_ouv ?? 0}"></label>
        <label>Frais mensuels<input name="frais_mens" type="number" step="0.01" min="0" value="${t.frais_mens ?? 0}"></label>
      </div>
      <label>Statut<select name="actif"><option value="1" ${t.actif !== false ? 'selected' : ''}>Actif</option><option value="0" ${t.actif === false ? 'selected' : ''}>Inactif</option></select></label>
      <button class="btn big" type="submit">Enregistrer</button>${cancelBtn}</form>`);
  },
  tpform(id) {
    const t = db.types_pret.find(x => String(x.id) === String(id)) || { actif: true, taux_mensuel: 1, duree_max: 12, montant_min: 1000, montant_max: 50000, frais: 0 };
    modal(`<h2>${id ? 'Modifier' : 'Nouveau'} type de prêt</h2><form id="ftp" class="form"><input type="hidden" name="id" value="${esc(id || '')}">
      <label>Nom *<input name="nom" required value="${esc(t.nom || '')}"></label>
      <div class="form-grid">
        <label>Taux mensuel (%)<input name="taux_mensuel" type="number" step="0.01" min="0.01" value="${t.taux_mensuel}" required></label>
        <label>Durée maximale (mois)<input name="duree_max" type="number" min="1" value="${t.duree_max}" required></label>
        <label>Montant minimum<input name="montant_min" type="number" step="0.01" min="0" value="${t.montant_min}" required></label>
        <label>Montant maximum<input name="montant_max" type="number" step="0.01" min="0" value="${t.montant_max}" required></label>
      </div>
      <label>Frais de dossier<input name="frais" type="number" step="0.01" min="0" value="${t.frais}"></label>
      <label>Statut<select name="actif"><option value="1" ${t.actif !== false ? 'selected' : ''}>Actif</option><option value="0" ${t.actif === false ? 'selected' : ''}>Inactif</option></select></label>
      <button class="btn big" type="submit">Enregistrer</button>${cancelBtn}</form>`);
  },
  addagence() {
    modal(`<h2>Nouvelle agence</h2><form id="fagence" class="form">
      <label>Nom de l'agence *<input name="nom" required></label>
      <label>Adresse<input name="adresse"></label>
      <label>Téléphone<input name="telephone"></label>
      <button class="btn big" type="submit">Ajouter</button>${cancelBtn}</form>`);
  },
  unew(entId) {
    const eid = isSA() ? entId : db.entreprise.id;
    modal(`<h2>Nouvel utilisateur</h2><form id="fuser" class="form"><input type="hidden" name="ent_id" value="${esc(eid)}">
      <label>Nom complet *<input name="nom_complet" required></label>
      <label>Email *<input name="email" type="email" required autocomplete="off"></label>
      <label>Téléphone<input name="telephone"></label>
      <label>Rôle<select name="role">${roleOpts('AGENT')}</select></label>
      <label>Mot de passe initial (8 car. min.)<input name="pw" type="text" minlength="8" required autocomplete="off"></label>
      <button class="btn big">Créer l'utilisateur</button>${cancelBtn}</form>`);
  },
  uedit(id) {
    const u = findUser(id);
    if (!u) return;
    modal(`<h2>Modifier l'utilisateur</h2><small>${esc(u.email || '')}</small><form id="fuseredit" class="form"><input type="hidden" name="uid" value="${esc(id)}">
      <label>Nom complet<input name="nom_complet" value="${esc(u.nom_complet || '')}"></label>
      <label>Téléphone<input name="telephone" value="${esc(u.telephone || '')}"></label>
      <label>Rôle<select name="role">${roleOpts(u.role)}</select></label>
      <label>Statut<select name="actif"><option value="1" ${u.actif ? 'selected' : ''}>Actif</option><option value="0" ${u.actif ? '' : 'selected'}>Désactivé</option></select></label>
      <button class="btn big">Enregistrer</button>
      <button type="button" class="btn alt big" data-a="uresetpw" data-id="${esc(id)}">Envoyer un lien de réinitialisation</button>${cancelBtn}</form>`);
  },
  async utoggle(id) {
    const u = findUser(id);
    if (!u) return;
    if (!(await confirmDialog('Statut utilisateur', `${u.actif ? 'Désactiver' : 'Réactiver'} ${u.nom_complet || u.username} ?`, u.actif ? 'Désactiver' : 'Réactiver', u.actif))) return;
    const { error } = await sb.from('users').update({ actif: !u.actif }).eq('id', id);
    if (error) throw error;
    toast(u.actif ? 'Utilisateur désactivé.' : 'Utilisateur réactivé.');
    if (isSA()) await loadSA(); else await loadAll();
    render();
  },
  async uresetpw(id) {
    const u = findUser(id);
    if (!u || !u.email) return;
    await sbResetPw(u.email);
    toast('Lien envoyé à ' + u.email);
  },
  profil() {
    const u = db.user;
    modal(`<h2>Mon profil</h2><form id="fprofil" class="form">
      <label>Nom complet<input name="nom_complet" value="${esc(u.nom_complet || '')}" required></label>
      <label>Téléphone<input name="telephone" value="${esc(u.telephone || '')}"></label>
      <label>Photo (2 Mo max)<input name="avatar_file" type="file" accept="image/*"></label>
      <button class="btn big">Enregistrer</button>${cancelBtn}</form>`);
  },
  entnew() {
    modal(`<h2>Nouvelle entreprise</h2><form id="fentnew" class="form">
      ${entFields({ devise: 'HTG', max_users: 10, plan: 'STANDARD', couleur: '#0b2559' }, true)}
      <h3>Administrateur initial</h3>
      <label>Nom complet *<input name="admin_nom" required></label>
      <label>Email *<input name="admin_email" type="email" required autocomplete="off"></label>
      <label>Téléphone<input name="admin_tel"></label>
      <label>Mot de passe (8 car. min.)<input name="admin_pw" type="text" minlength="8" required autocomplete="off"></label>
      <button class="btn big">Créer l'entreprise</button>${cancelBtn}</form>`, true);
  },
  entedit(id) {
    const e = SA.entreprises.find(x => x.id === id);
    if (!e) return;
    modal(`<h2>Modifier l'entreprise</h2><form id="fent" class="form"><input type="hidden" name="ent_id" value="${esc(id)}">${entFields(e, true)}<button class="btn big">Enregistrer</button>${cancelBtn}</form>`, true);
  },
  async enttoggle(id) {
    const e = SA.entreprises.find(x => x.id === id);
    if (!e) return;
    if (!(await confirmDialog('Accès entreprise', e.actif ? `Suspendre l'accès de « ${e.nom} » ?` : `Réactiver « ${e.nom} » ?`, e.actif ? 'Suspendre' : 'Réactiver', e.actif))) return;
    await sbRpc('sa_toggle_entreprise', { p_id: id, p_actif: !e.actif });
    toast(e.actif ? 'Accès suspendu.' : 'Accès réactivé.');
    await loadSA();
    render();
  },
  async entdelete(id) {
    const e = SA.entreprises.find(x => x.id === id);
    if (!e) return;
    const saisie = await promptDialog('Suppression définitive', `Tapez le nom exact « ${e.nom} » pour confirmer la suppression :`, '', true);
    if (saisie === null) return;
    if (saisie.trim() !== e.nom) { toast('Nom incorrect. Suppression annulée.', true); return; }
    await sbDeleteEntreprise(id);
    toast('Entreprise supprimée.');
    await loadSA();
    location.hash = '#/entreprises';
    render();
  },
  entplan(id) {
    const e = SA.entreprises.find(x => x.id === id);
    if (!e) return;
    modal(`<h2>Plan / Renouvellement — ${esc(e.nom)}</h2>
      <form id="fentplan" class="form"><input type="hidden" name="ent_id" value="${esc(id)}">
      <label>Plan<select name="plan" required>
        <option value="STANDARD">STANDARD — 4 500 HTG / 3 mois / 3 users</option>
        <option value="PRO">PRO — 15 000 HTG / 6 mois / 8 users</option>
        <option value="PREMIUM">PREMIUM — 48 000 HTG / 12 mois / 20 users</option>
        <option value="CUSTOM">LICENCE PERSONNALISÉE</option>
      </select></label>
      <label>Durée (mois) — CUSTOM<input name="duree_mois" type="number" min="1" value="${e.duree_mois || 3}"></label>
      <label>Prix (HTG) — CUSTOM<input name="prix" type="number" step="0.01" min="0" value="${e.prix_contrat || 0}"></label>
      <label>Utilisateurs max — CUSTOM<input name="max_users" type="number" min="1" value="${e.max_users || 10}"></label>
      <button class="btn big" type="submit">Appliquer</button>${cancelBtn}</form>`);
  },
  async contratsalertes() {
    const rows = await sbContratsAlertes();
    if (!rows || !rows.length) { toast('Aucun contrat à surveiller.'); return; }
    modal(`<h2>Alertes contrats</h2><div class="card">${rows.map(r => `<div class="row"><div><b>${esc(r.nom)}</b><small>${esc(r.plan)} · fin ${fd(r.date_fin)}</small></div><div class="amt">${r.jours_restants} j</div></div>`).join('')}</div>${cancelBtn}`);
  },
  async suspendexpired() {
    if (!(await confirmDialog('Suspension automatique', 'Suspendre toutes les entreprises dont le contrat est expiré ?', 'Suspendre', true))) return;
    const n = await sbSuspendExpired();
    toast(`${n ?? 0} entreprise(s) suspendue(s).`);
    await loadSA();
    render();
  },
  async enthisto(id) {
    const rows = await sbContratHistorique(id);
    if (!rows || !rows.length) { toast('Aucun historique de contrat.'); return; }
    modal(`<h2>Historique contrats</h2><div class="card">${rows.map(r => `<div class="row"><div><b>${esc(r.plan)}</b><small>${fd(r.date_debut)} → ${fd(r.date_fin)} · ${r.duree_mois} mois</small></div><div class="amt green">${money(r.prix)}</div></div>`).join('')}</div>${cancelBtn}`);
  },

  // AYIFIN SUPERADMIN PRO Actions
  sapro_tab(id) {
    if (!isSA()) return;
    if (SA_PRO_MODULES.some(m => m.key === id)) {
      saProState.tab = id;
      location.hash = '#/sapro/' + id;
      render();
    }
  },
  async sapro_refresh() {
    if (!isSA()) return;
    await loadSA();
    toast('Données SUPERADMIN PRO actualisées.');
    render();
  },
  async sapro_health() {
    if (!isSA()) return;
    const res = await runHealthDiagnostic();
    toast(`Diagnostic DB : ${res.status} (SQL ${res.latency_ms} ms · RTT ${res.client_rtt_ms} ms)`);
    await loadSA();
    render();
  },
  sapro_incnew() {
    if (!isSA()) return;
    const entOpts = `<option value="">— Plateforme globale —</option>` + SA.entreprises.map(e => `<option value="${esc(e.id)}">${esc(e.nom)}</option>`).join('');
    modal(`<h2>Déclarer un incident système</h2><form id="fsapro_inc" class="form">
      <label>Titre *<input name="titre" required minlength="3"></label>
      <div class="form-grid">
        <label>Institution concernée<select name="entreprise_id">${entOpts}</select></label>
        <label>Sévérité<select name="severite"><option value="BASSE">BASSE</option><option value="MOYENNE" selected>MOYENNE</option><option value="HAUTE">HAUTE</option><option value="CRITIQUE">CRITIQUE</option></select></label>
      </div>
      <label>Description<textarea name="description" rows="3"></textarea></label>
      <button class="btn big" type="submit">Enregistrer l'incident</button>${cancelBtn}</form>`);
  },
  async sapro_incstat(id, ds) {
    if (!isSA()) return;
    let res = null;
    if (ds.statut === 'RESOLU') {
      res = await promptDialog('Résolution d\'incident', 'Note de résolution (optionnel)', '', false);
      if (res === null) return;
    }
    await updateIncidentStatus(id, ds.statut, res);
    toast('Statut de l\'incident mis à jour.');
    await loadSA();
    render();
  },
  sapro_secnew() {
    if (!isSA()) return;
    const entOpts = `<option value="">— Plateforme globale —</option>` + SA.entreprises.map(e => `<option value="${esc(e.id)}">${esc(e.nom)}</option>`).join('');
    modal(`<h2>Nouvelle alerte de sécurité</h2><form id="fsapro_sec" class="form">
      <label>Titre *<input name="titre" required minlength="3"></label>
      <div class="form-grid">
        <label>Institution<select name="entreprise_id">${entOpts}</select></label>
        <label>Catégorie<select name="categorie"><option value="ACCES">ACCES</option><option value="ROLE">ROLE</option><option value="CONTRAT">CONTRAT</option><option value="QUOTA">QUOTA</option><option value="INTEGRITE">INTEGRITE</option><option value="AUTRE">AUTRE</option></select></label>
        <label>Niveau<select name="niveau"><option value="FAIBLE">FAIBLE</option><option value="MOYEN" selected>MOYEN</option><option value="ELEVE">ELEVE</option><option value="CRITIQUE">CRITIQUE</option></select></label>
      </div>
      <label>Détails<textarea name="details" rows="3"></textarea></label>
      <button class="btn big" type="submit">Créer l'alerte</button>${cancelBtn}</form>`);
  },
  async sapro_secstat(id, ds) {
    if (!isSA()) return;
    await updateSecurityAlertStatus(id, ds.statut, db.user.id);
    toast('Alerte sécurité mise à jour.');
    await loadSA();
    render();
  },
  sapro_billnew(id) {
    if (!isSA()) return;
    const rec = id ? saProState.billing.find(x => x.id === id) : null;
    const entOpts = `<option value="">— Choisir une institution —</option>` + SA.entreprises.map(e => `<option value="${esc(e.id)}" ${rec?.entreprise_id === e.id ? 'selected' : ''}>${esc(e.nom)} (${esc(e.plan)})</option>`).join('');
    modal(`<h2>${rec ? 'Modifier la facture' : 'Nouvelle facture / abonnement'}</h2><form id="fsapro_bill" class="form">
      <input type="hidden" name="id" value="${esc(rec?.id || '')}">
      <label>Institution *<select name="entreprise_id" required>${entOpts}</select></label>
      <div class="form-grid">
        <label>Référence<input name="reference" value="${esc(rec?.reference || '')}" placeholder="Auto si vide"></label>
        <label>Plan<select name="plan">${['STANDARD', 'PRO', 'PREMIUM', 'CUSTOM'].map(p => `<option value="${p}" ${(rec?.plan || 'STANDARD') === p ? 'selected' : ''}>${p}</option>`).join('')}</select></label>
        <label>Montant *<input name="montant" type="number" step="0.01" min="0" required value="${rec?.montant ?? 4500}"></label>
        <label>Devise<select name="devise">${['HTG', 'USD', 'EUR'].map(d => `<option value="${d}" ${(rec?.devise || 'HTG') === d ? 'selected' : ''}>${d}</option>`).join('')}</select></label>
        <label>Début période<input name="periode_debut" type="date" value="${esc(rec?.periode_debut || today())}"></label>
        <label>Fin période<input name="periode_fin" type="date" value="${esc(rec?.periode_fin || '')}"></label>
        <label>Statut<select name="statut">${['EN_ATTENTE', 'PAYE', 'EN_RETARD', 'ANNULE'].map(s => `<option value="${s}" ${(rec?.statut || 'EN_ATTENTE') === s ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
        <label>Mode de règlement<input name="mode_paiement" value="${esc(rec?.mode_paiement || '')}" placeholder="Virement, Chèque, Espèces…"></label>
      </div>
      <label>Notes<textarea name="notes" rows="2">${esc(rec?.notes || '')}</textarea></label>
      <button class="btn big" type="submit">Enregistrer</button>${cancelBtn}</form>`, true);
  },
  sapro_billedit(id) { ACT.sapro_billnew(id); },
  async sapro_billstat(id, ds) {
    if (!isSA()) return;
    let mode = null;
    if (ds.statut === 'PAYE') {
      mode = await promptDialog('Valider le règlement', 'Mode de paiement (Virement, Chèque, Espèces…)', 'Virement bancaire', false);
      if (mode === null) return;
    }
    await updateBillingStatus(id, ds.statut, mode);
    toast('Statut de facturation mis à jour.');
    await loadSA();
    render();
  },
  sapro_billcsv() {
    if (!isSA()) return;
    const rows = saProState.billing.map(b => {
      const e = SA.entreprises.find(x => x.id === b.entreprise_id);
      return [b.reference, e?.nom || '', b.plan, b.periode_debut, b.periode_fin || '', b.montant, b.devise, b.statut, b.mode_paiement || '', b.date_paiement || ''];
    });
    exportCsv(`ayifin-facturation-${today()}.csv`, [['Référence', 'Institution', 'Plan', 'Début', 'Fin', 'Montant', 'Devise', 'Statut', 'Mode', 'Date paiement'], ...rows]);
  },
  sapro_tktnew() {
    if (!isSA()) return;
    const entOpts = `<option value="">— Plateforme / Interne —</option>` + SA.entreprises.map(e => `<option value="${esc(e.id)}">${esc(e.nom)}</option>`).join('');
    modal(`<h2>Nouveau ticket de support</h2><form id="fsapro_tkt" class="form">
      <label>Sujet *<input name="sujet" required minlength="3"></label>
      <div class="form-grid">
        <label>Institution<select name="entreprise_id">${entOpts}</select></label>
        <label>Catégorie<select name="categorie">${['TECHNIQUE', 'FACTURATION', 'ACCES', 'DONNEES', 'FORMATION', 'AUTRE'].map(c => `<option value="${c}">${c}</option>`).join('')}</select></label>
        <label>Priorité<select name="priorite">${['BASSE', 'NORMALE', 'HAUTE', 'URGENTE'].map(p => `<option value="${p}" ${p === 'NORMALE' ? 'selected' : ''}>${p}</option>`).join('')}</select></label>
      </div>
      <label>Description détaillée<textarea name="description" rows="3"></textarea></label>
      <button class="btn big" type="submit">Créer le ticket</button>${cancelBtn}</form>`);
  },
  sapro_tktview(id) {
    saProState.activeTicketId = id;
    render();
  },
  async sapro_tktstat(id, ds) {
    if (!isSA()) return;
    await updateTicketStatus(id, ds.statut);
    toast('Statut du ticket mis à jour.');
    await loadSA();
    render();
  },
  sapro_onbnew() {
    if (!isSA()) return;
    modal(`<h2>Nouveau dossier d'intégration</h2><form id="fsapro_onb" class="form">
      <div class="form-grid">
        <label>Nom de l'institution *<input name="nom_institution" required minlength="2"></label>
        <label>Slogan<input name="slogan"></label>
        <label>Email institution<input name="email" type="email"></label>
        <label>Téléphone institution<input name="telephone"></label>
        <label>Devise<select name="devise"><option value="HTG">HTG</option><option value="USD">USD</option><option value="EUR">EUR</option></select></label>
        <label>Plan cible<select name="plan_cible"><option value="STANDARD">STANDARD</option><option value="PRO">PRO</option><option value="PREMIUM">PREMIUM</option></select></label>
      </div>
      <label>Adresse<input name="adresse"></label>
      <h3>Responsable / Futur Administrateur</h3>
      <div class="form-grid">
        <label>Nom du responsable *<input name="responsable_nom" required></label>
        <label>Email du responsable *<input name="responsable_email" type="email" required></label>
        <label>Téléphone du responsable<input name="responsable_tel"></label>
      </div>
      <label>Notes<textarea name="notes" rows="2"></textarea></label>
      <button class="btn big" type="submit">Créer le dossier</button>${cancelBtn}</form>`, true);
  },
  sapro_onbview(id) {
    saProState.activeOnboardingId = id;
    render();
  },
  async sapro_onbchk(id, ds) {
    if (!isSA()) return;
    const item = saProState.onboarding.find(x => x.id === id);
    if (!item) return;
    const chk = { ...(item.checklist_json || {}), [ds.key]: !item.checklist_json?.[ds.key] };
    await updateOnboardingChecklist(id, chk, null, item.statut === 'BROUILLON' ? 'EN_VERIFICATION' : null);
    await loadSA();
    render();
  },
  async sapro_onbetape(id, ds) {
    if (!isSA()) return;
    await updateOnboardingChecklist(id, null, ds.etape, null);
    toast('Étape d\'intégration mise à jour.');
    await loadSA();
    render();
  },
  async sapro_onbreject(id) {
    if (!isSA()) return;
    if (!(await confirmDialog('Rejeter le dossier', 'Confirmer le rejet de ce dossier d\'intégration ?', 'Rejeter', true))) return;
    await updateOnboardingChecklist(id, null, null, 'REJETE');
    await loadSA();
    render();
  },
  sapro_onbdoc(id) {
    if (!isSA()) return;
    modal(`<h2>Ajouter une pièce d'intégration</h2><form id="fsapro_onbdoc" class="form">
      <input type="hidden" name="onboarding_id" value="${esc(id)}">
      <label>Type de document<select name="type_doc"><option value="STATUTS">Statuts légaux</option><option value="PATENTE">Patente / Licence</option><option value="PIECE_ADMIN">Pièce identité responsable</option><option value="CONTRAT">Contrat signé</option><option value="AUTRE">Autre</option></select></label>
      <label>Intitulé *<input name="titre" required></label>
      <label>Commentaire<textarea name="commentaire" rows="2"></textarea></label>
      <button class="btn big" type="submit">Ajouter</button>${cancelBtn}</form>`);
  },
  async sapro_onbdocstat(id, ds) {
    if (!isSA()) return;
    await updateOnboardingDocStatus(id, ds.statut, db.user.id);
    await loadSA();
    render();
  },
  sapro_onbconvert(id) {
    if (!isSA()) return;
    const o = saProState.onboarding.find(x => x.id === id);
    if (!o) return;
    modal(`<h2>Convertir en entreprise AYIFIN</h2><form id="fentnew" class="form">
      <input type="hidden" name="onboarding_id" value="${esc(o.id)}">
      ${entFields({
        nom: o.nom_institution, slogan: o.slogan || '', adresse: o.adresse || '',
        telephone: o.telephone || '', email: o.email || '', devise: o.devise || 'HTG',
        max_users: o.plan_cible === 'PREMIUM' ? 20 : o.plan_cible === 'PRO' ? 8 : 3,
        plan: o.plan_cible || 'STANDARD', couleur: '#0b2559',
      }, true)}
      <h3>Administrateur initial</h3>
      <label>Nom complet *<input name="admin_nom" required value="${esc(o.responsable_nom || '')}"></label>
      <label>Email *<input name="admin_email" type="email" required value="${esc(o.responsable_email || '')}" autocomplete="off"></label>
      <label>Téléphone<input name="admin_tel" value="${esc(o.responsable_tel || '')}"></label>
      <label>Mot de passe (8 car. min.)<input name="admin_pw" type="text" minlength="8" required autocomplete="off"></label>
      <button class="btn big">Créer et activer l'institution</button>${cancelBtn}</form>`, true);
  },
  sapro_auditcsv() {
    if (!isSA()) return;
    const src = saProState.schemaReady && saProState.auditGlobal?.length ? saProState.auditGlobal : (SA.audit || []);
    const filtered = filterAuditLogs(src, {
      query: saProState.auditQ, entrepriseId: saProState.auditEnt,
      dateStart: saProState.auditStart, dateEnd: saProState.auditEnd,
    });
    const rows = filtered.map(a => {
      const e = SA.entreprises.find(x => x.id === a.entreprise_id);
      return [fdt(a.created_at), e?.nom || 'Plateforme', a.username || '', a.action || '', a.table_name || '', a.details || ''];
    });
    exportCsv(`ayifin-audit-global-${today()}.csv`, [['Date', 'Institution', 'Utilisateur', 'Action', 'Table', 'Détails'], ...rows]);
  },
  sapro_auditpage(id) {
    saProState.auditPage = Math.max(1, parseInt(id, 10) || 1);
    render();
  },
  sapro_flagnew(id) {
    if (!isSA()) return;
    const f = id ? saProState.flags.find(x => x.id === id) : null;
    const entOpts = `<option value="">— Toutes —</option>` + SA.entreprises.map(e => `<option value="${esc(e.id)}" ${f?.entreprise_id === e.id ? 'selected' : ''}>${esc(e.nom)}</option>`).join('');
    modal(`<h2>${f ? 'Configurer' : 'Nouveau'} feature flag</h2><form id="fsapro_flag" class="form">
      <input type="hidden" name="id" value="${esc(f?.id || '')}">
      <div class="form-grid">
        <label>Clé technique *<input name="flag_key" required value="${esc(f?.flag_key || '')}" placeholder="ex: module_sms_rappel" ${f ? 'readonly' : ''}></label>
        <label>Nom fonctionnel *<input name="nom" required value="${esc(f?.nom || '')}"></label>
        <label>Portée<select name="scope">${['GLOBAL', 'PLAN', 'ENTREPRISE'].map(s => `<option value="${s}" ${(f?.scope || 'GLOBAL') === s ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
        <label>Plan ciblé (si scope PLAN)<select name="plan_cible">${['STANDARD', 'PRO', 'PREMIUM'].map(p => `<option value="${p}" ${(f?.plan_cible || 'PRO') === p ? 'selected' : ''}>${p}</option>`).join('')}</select></label>
      </div>
      <label>Institution ciblée (si scope ENTREPRISE)<select name="entreprise_id">${entOpts}</select></label>
      <label>Description<textarea name="description" rows="2">${esc(f?.description || '')}</textarea></label>
      <label>Motif du changement<input name="reason" placeholder="Optionnel"></label>
      <label class="check-row"><input type="checkbox" name="enabled" ${f?.enabled ? 'checked' : ''}><span>Fonctionnalité activée</span></label>
      <button class="btn big" type="submit">Enregistrer</button>${cancelBtn}</form>`, true);
  },
  sapro_flagedit(id) { ACT.sapro_flagnew(id); },
  async sapro_flagtoggle(id) {
    if (!isSA()) return;
    const f = saProState.flags.find(x => x.id === id);
    if (!f) return;
    await toggleFeatureFlag(f, db.user.id);
    toast(`Flag « ${f.flag_key} » ${f.enabled ? 'désactivé' : 'activé'}.`);
    await loadSA();
    render();
  },
  sapro_annnew() {
    if (!isSA()) return;
    const entCheckboxes = SA.entreprises.map(e => `<label class="check-row"><input type="checkbox" name="target_ents" value="${esc(e.id)}"><span>${esc(e.nom)}</span></label>`).join('');
    modal(`<h2>Nouvelle annonce plateforme</h2><form id="fsapro_ann" class="form">
      <label>Titre *<input name="titre" required></label>
      <div class="form-grid">
        <label>Type<select name="type_message"><option value="INFO">INFO</option><option value="ALERTE">ALERTE</option><option value="MAINTENANCE">MAINTENANCE</option><option value="FACTURATION">FACTURATION</option></select></label>
        <label>Ciblage<select name="target_scope"><option value="ALL">Toutes les institutions</option><option value="ACTIVE">Institutions actives</option><option value="PLAN">Par plan</option><option value="SPECIFIC">Institutions sélectionnées</option></select></label>
        <label>Plan ciblé (si PLAN)<select name="target_plan"><option value="STANDARD">STANDARD</option><option value="PRO">PRO</option><option value="PREMIUM">PREMIUM</option></select></label>
        <label>Date d'expiration<input name="expires_at" type="date"></label>
      </div>
      <label>Message *<textarea name="contenu" rows="3" required></textarea></label>
      ${SA.entreprises.length ? `<h3>Ciblage spécifique (si SPECIFIC)</h3><div style="max-height:140px;overflow:auto;display:grid;gap:6px">${entCheckboxes}</div>` : ''}
      <button class="btn big" type="submit">Publier l'annonce</button>${cancelBtn}</form>`, true);
  },
  async sapro_anntoggle(id, ds) {
    if (!isSA()) return;
    await toggleAnnouncement(id, ds.actif === '1');
    toast('Annonce mise à jour.');
    await loadSA();
    render();
  },
  sapro_maintnew() {
    if (!isSA()) return;
    modal(`<h2>Nouvel événement de continuité / maintenance</h2><form id="fsapro_maint" class="form">
      <label>Titre *<input name="titre" required minlength="3"></label>
      <div class="form-grid">
        <label>Type<select name="type_event"><option value="MAINTENANCE">Fenêtre de maintenance</option><option value="SAUVEGARDE_DECLAREE">Sauvegarde déclarée</option><option value="TEST_CONTINUITE">Test de continuité</option><option value="PLAN_REPRISE">Plan de reprise</option></select></label>
        <label>Statut initial<select name="statut"><option value="PLANIFIE">PLANIFIE</option><option value="EN_COURS">EN_COURS</option><option value="TERMINE">TERMINE</option></select></label>
        <label>Début prévu<input name="debut_prevu" type="datetime-local"></label>
        <label>Fin prévue<input name="fin_prevue" type="datetime-local"></label>
      </div>
      <label class="check-row"><input type="checkbox" name="maintenance_mode"><span>Afficher le bandeau de maintenance aux institutions lorsque EN_COURS</span></label>
      <label>Notes techniques<textarea name="notes" rows="2"></textarea></label>
      <button class="btn big" type="submit">Enregistrer</button>${cancelBtn}</form>`, true);
  },
  async sapro_maintstat(id, ds) {
    if (!isSA()) return;
    await updateMaintenanceStatus(id, ds.statut, ds.statut === 'TERMINE' || ds.statut === 'ANNULE' ? false : null);
    toast('Événement mis à jour.');
    await loadSA();
    render();
  },
  sapro_reconcsv() {
    if (!isSA()) return;
    const rows = (saProState.globalReconciliation?.comptes || []).map(r => [
      r.entreprise_nom || '', r.numero_compte_interne || '', r.client_nom || '', r.statut_compte || '',
      r.statut_rapprochement || '', r.total_depots, r.total_retraits, r.solde_attendu_mouvements,
      r.solde_enregistre, r.ecart, r.ops_examinees,
    ]);
    exportCsv(`ayifin-rapprochement-global-${today()}.csv`, [
      ['Institution', 'Compte', 'Client', 'Statut compte', 'État', 'Dépôts', 'Retraits', 'Solde attendu', 'Solde enregistré', 'Écart', 'Opérations'],
      ...rows,
    ]);
  },
  async sapro_publish24h() {
    if (!isSA()) return;
    if (!saProState.integrityStatus?.fix_deployed) {
      throw new Error('Publication bloquée : exécutez d\'abord AYIFIN_FINANCIAL_INTEGRITY_FIX.sql dans Supabase puis actualisez.');
    }
    const ok = await confirmDialog(
      'Publier l\'avis officiel 24 heures',
      'Confirmer la diffusion de l\'avis important « CORRECTION D\'UN INCIDENT FINANCIER » aux espaces ADMIN et AGENT de toutes les institutions pendant 24 heures ?',
      'Publier pendant 24h',
      false
    );
    if (!ok) return;
    const res = await publish24hIncidentNotice(OFFICIAL_24H_INCIDENT_NOTICE);
    toast(`Avis officiel publié pour 24h (expire le ${fdt(res?.expires_at)}).`);
    await loadSA();
    render();
  },

  // Centre de Sécurité Supabase Auth Actions (SUPERADMIN exclusivement)
  authsec_tab(id) {
    if (!isSA()) return;
    if (AUTH_SEC_TABS.some(t => t.key === id)) {
      authSecState.tab = id;
      authSecState.activeUserId = '';
      location.hash = '#/authsec/' + id;
      render();
    }
  },
  async authsec_refresh() {
    if (!isSA()) return;
    await loadSA(false);
    toast('Centre de sécurité Auth actualisé.');
    render();
  },
  authsec_reset() {
    if (!isSA()) return;
    authSecState.logQ = '';
    authSecState.logIp = '';
    authSecState.logPeriod = 'all';
    authSecState.logOutcome = 'all';
    authSecState.logEnt = '';
    authSecState.logEvent = '';
    authSecState.logPage = 1;
    authSecState.failPage = 1;
    render();
  },
  authsec_page(id, ds) {
    const p = Math.max(1, parseInt(id, 10) || 1);
    if (ds.tab === 'failures') authSecState.failPage = p;
    else authSecState.logPage = p;
    render();
  },
  authsec_filterip(ip) {
    if (!isSA()) return;
    authSecState.activeUserId = '';
    authSecState.tab = 'logins';
    authSecState.logIp = ip || '';
    authSecState.logPage = 1;
    location.hash = '#/authsec/logins';
    render();
  },
  async authsec_userdetail(uid) {
    if (!isSA() || !uid) return;
    const u = await fetchUserAuthDetail(uid);
    if (!u) {
      toast('Métadonnées Auth indisponibles (vérifiez le déploiement de auth-security-admin).', true);
      return;
    }
    authSecState.selectedAuthUser = u;
    toast('Métadonnées Supabase Auth actualisées.');
    render();
  },
  async authsec_revokesess(id) {
    if (!isSA()) return;
    if (!(await confirmDialog('Révoquer la session AYIFIN', 'Confirmer la révocation de cette session ? L\'utilisateur sera déconnecté au prochain contrôle.', 'Révoquer', true))) return;
    const res = await revokeAuthSession(id, 'Révocation manuelle SUPERADMIN');
    toast(res?.scope_note || 'Session AYIFIN révoquée.');
    await loadSA();
    render();
  },
  async authsec_revokeuser(uid) {
    if (!isSA()) return;
    if (!(await confirmDialog('Fermer toutes les sessions', 'Fermer toutes les sessions AYIFIN actives de cet utilisateur ?', 'Fermer les sessions', true))) return;
    const res = await revokeAllUserSessions(uid, 'Fermeture globale par SUPERADMIN');
    toast(`${res?.sessions_closed ?? 0} session(s) AYIFIN révoquée(s).`);
    await loadSA();
    render();
  },
  async authsec_banuser(uid) {
    if (!isSA()) return;
    const reason = await promptDialog('Bloquer l\'accès Supabase Auth', 'Motif du blocage (enregistré dans l\'audit)', 'Mesure de sécurité préventive', true);
    if (reason === null) return;
    await suspendUserAuth(uid, '876000h', reason);
    toast('Compte bloqué dans Supabase Auth et désactivé dans AYIFIN.');
    await loadSA();
    render();
  },
  async authsec_unbanuser(uid) {
    if (!isSA()) return;
    if (!(await confirmDialog('Débloquer l\'accès Auth', 'Lever le blocage Supabase Auth et réactiver ce compte utilisateur ?', 'Débloquer', false))) return;
    await unbanUserAuth(uid, true);
    toast('Accès Supabase Auth rétabli.');
    await loadSA();
    render();
  },
  async authsec_alertstat(id, ds) {
    if (!isSA()) return;
    await updateAuthAlertStatus(id, ds.statut, db.user.id);
    toast('Statut de l\'alerte mis à jour.');
    await loadSA();
    render();
  },
  async authsec_purge() {
    if (!isSA()) return;
    if (!(await confirmDialog('Purge des journaux Auth expirés', `Supprimer définitivement les journaux Auth et sessions fermées plus anciens que ${authSecState.settings?.retention_jours || 90} jours ?`, 'Purger', true))) return;
    const res = await purgeExpiredAuthLogs();
    toast(`Purge terminée : ${res?.logs_deleted ?? 0} log(s) et ${res?.sessions_deleted ?? 0} session(s) supprimé(s).`);
    await loadSA();
    render();
  },
  authsec_csv(kind) {
    if (!isSA()) return;
    const entName = id => SA.entreprises.find(x => x.id === id)?.nom || 'Plateforme';
    if (kind === 'sessions') {
      const rows = (authSecState.sessions || []).map(s => [
        fdt(s.started_at), fdt(s.last_seen_at), s.ended_at ? fdt(s.ended_at) : '',
        s.user_nom || '', s.user_email || '', s.user_role || '', entName(s.entreprise_id),
        s.statut, s.verification_level, s.ip_address || '', s.device_type || '', s.browser || '', s.os || '',
      ]);
      exportCsv(`ayifin-auth-sessions-${today()}.csv`, [['Début', 'Dernière activité', 'Fin', 'Nom', 'Email', 'Rôle', 'Institution', 'Statut', 'Niveau vérif', 'IP', 'Appareil', 'Navigateur', 'OS'], ...rows]);
      recordSecurityExport('SESSIONS_CSV', rows.length).catch(() => {});
      return;
    }
    if (kind === 'alerts') {
      const rows = (authSecState.alerts || []).map(a => [
        fdt(a.created_at), a.rule_code, a.severite, a.statut, a.titre,
        entName(a.entreprise_id), a.ip_address || '', a.email_masked || '', a.occurrence_count || 1, a.details || '',
      ]);
      exportCsv(`ayifin-auth-alertes-${today()}.csv`, [['Date', 'Règle', 'Sévérité', 'Statut', 'Titre', 'Institution', 'IP', 'Email masqué', 'Occurrences', 'Détails'], ...rows]);
      recordSecurityExport('ALERTES_CSV', rows.length).catch(() => {});
      return;
    }
    const isFail = kind === 'failures';
    const filtered = filterAuthLogs(authSecState.logs, {
      outcome: isFail ? 'failed' : authSecState.logOutcome,
      eventType: isFail ? 'CONNEXION_ECHOUEE' : authSecState.logEvent,
      period: authSecState.logPeriod,
      entrepriseId: authSecState.logEnt,
      ip: authSecState.logIp,
      query: authSecState.logQ,
    });
    const rows = filtered.map(l => [
      fdt(l.created_at), AUTH_EVENT_LABELS[l.event_type] || l.event_type, l.success ? 'OUI' : 'NON',
      l.user_nom || '', l.email_masked || '', l.user_role || '', entName(l.entreprise_id),
      l.ip_address || '', l.ip_source || '', l.device_type || '', l.browser || '', l.os || '',
      l.failure_reason || '', l.verification_source || '',
    ]);
    exportCsv(`ayifin-auth-${kind || 'logs'}-${today()}.csv`, [['Date', 'Événement', 'Réussi', 'Utilisateur', 'Email masqué', 'Rôle', 'Institution', 'IP', 'Source IP', 'Appareil', 'Navigateur', 'OS', 'Motif échec', 'Source'], ...rows]);
    recordSecurityExport(isFail ? 'ECHECS_CSV' : 'CONNEXIONS_CSV', rows.length).catch(() => {});
  },
};

// ==================== ROUTER & RENDER ====================
const VIEWS = {
  dashboard: () => renderDashboardView(db, SA, role(), F),
  clients: () => renderClientsView(db, role(), F),
  client: arg => renderClientDetailView(arg, db, role()),
  comptes: () => renderAccountsView(db, role()),
  compte: arg => renderAccountDetailView(arg, db, role()),
  operations: () => renderOperationsView(db, syncState),
  prets: () => renderLoansView(db, role(), F),
  pret: arg => renderLoanDetailView(arg, db, role()),
  echeances: () => renderEcheancesView(db),
  rapports: () => renderReportsView(db, syncState, role()),
  notifications: () => renderNotificationsView(db, syncState),
  utilisateurs: () => renderUsersView(db, SA, role(), F),
  journal: () => renderJournalView(db, SA, role()),
  settings: () => renderSettingsView(db, role(), syncState, pwaState),
  entreprises: () => renderEnterprisesView(SA, F),
  entreprise: arg => renderEnterpriseDetailView(arg, SA, db.user.id),
  sapro: arg => {
    if (arg && SA_PRO_MODULES.some(m => m.key === arg)) saProState.tab = arg;
    return renderSaProView(saProState, SA, role(), db.user?.id);
  },
  authsec: (arg, arg2) => {
    if (arg === 'user' && arg2) {
      authSecState.activeUserId = arg2;
    } else if (arg && AUTH_SEC_TABS.some(t => t.key === arg)) {
      authSecState.tab = arg;
      authSecState.activeUserId = '';
    } else {
      authSecState.activeUserId = '';
    }
    return renderAuthSecurityView(authSecState, SA, role(), db.user?.id);
  },
};

const TITLES = { client: 'Fiche client', compte: 'Compte d\'épargne', pret: 'Dossier crédit', entreprise: 'Entreprise', authsec: 'Sécurité Auth' };

function render() {
  theme();
  const app = $('#app');
  if (!app) return;
  if (db.blocked) { app.innerHTML = renderBlockedView(db.blocked); return; }
  if (!db.user) { app.innerHTML = renderLoginView(offlineBootCandidate); return; }

  const parts = (location.hash.slice(2) || 'dashboard').split('/');
  let key = Object.prototype.hasOwnProperty.call(VIEWS, parts[0]) ? parts[0] : 'dashboard';
  if (!ACCESS[key] || !ACCESS[key].includes(role())) key = 'dashboard';
  const arg = parts[1] || '';
  const arg2 = parts[2] || '';
  const cur = { client: 'clients', compte: 'comptes', pret: 'prets', entreprise: 'entreprises' }[key] || key;
  const nav = NAV_ALL.filter(n => n[3].includes(role()));
  const un = unread();

  const link = (n, showLabel) => `<a href="#/${n[0]}" class="${cur === n[0] ? 'on' : ''}">${ico(n[2])}${showLabel ? n[1] : ''}${n[0] === 'notifications' && un ? `<i class="dot">${un}</i>` : ''}</a>`;
  const ti = TITLES[key] || (nav.find(n => n[0] === cur) || [0, 'AYIFIN 8.0'])[1];
  const e = db.entreprise;
  const brand = e
    ? `<div class="brandbox">${logoHtml(e, 36)}<div style="flex:1;min-width:0"><div class="bn">${esc(e.nom || 'AYIFIN')}</div><div class="bs">${esc(e.slogan || 'AYIFIN 8.0')}</div></div></div>`
    : `<div class="brandbox"><div class="ava sq" style="width:36px;height:36px;background:rgba(255,255,255,0.14)">AY</div><div style="flex:1;min-width:0"><div class="bn">AYIFIN 8.0</div><div class="bs">Super Administration</div></div></div>`;

  const pillCls = !syncState.online ? 'offline' : syncState.syncing ? 'syncing' : syncState.status === SYNC_STATUS.ERROR ? 'error' : '';
  const pendingCount = (syncState.outbox || []).filter(x => x.status === 'PENDING').length;
  const syncPill = `<button type="button" class="sync-pill ${pillCls}" data-a="syncnow" title="État de synchronisation">
    <span class="sdot"></span>${esc(syncState.status)}${pendingCount ? ` (${pendingCount})` : ''}
  </button>`;

  const offlineWarn = !syncState.online
    ? `<div class="offline-banner"><span>MODE HORS LIGNE — Données consultées depuis IndexedDB. Les opérations saisies seront mises en attente de confirmation serveur.</span><a href="#/settings">Gérer la file (${pendingCount})</a></div>`
    : '';
  const noticesHtml = (!isSA() && activeNotices) ? renderTenantNoticesBanner(activeNotices, role()) : '';

  const content = VIEWS[key](arg, arg2);
  app.innerHTML = `
    <aside class="side">${brand}${nav.map(n => link(n, true)).join('')}<div class="me">${esc(db.user.nom_complet || db.user.username)}<br>${esc(ROLE_LBL[role()] || '')}</div></aside>
    <main>
      <header class="top">
        <div class="top-left"><h1>${esc(ti)}</h1></div>
        <div class="top-actions">
          ${T3.includes(role()) ? `<button type="button" class="icon-btn" data-a="gsearch" title="Recherche globale (Ctrl+K)">${ico('search', 19)}</button>` : ''}
          ${syncPill}
          <div class="topi">${nav.slice(5).map(n => link(n, false)).join('')}</div>
        </div>
      </header>
      <section class="view">${offlineWarn}${noticesHtml}${content}</section>
    </main>
    <nav class="bot">${nav.slice(0, 5).map(n => link(n, true)).join('')}</nav>`;

  if (render._h !== location.hash) { window.scrollTo(0, 0); render._h = location.hash; }
  document.title = `AYIFIN 8.0 — ${ti}`;
}

// ==================== GLOBAL EVENTS ====================
document.addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target;
  if (!(f instanceof HTMLFormElement)) return;
  const key = f.getAttribute('id') || '';
  const h = SUB[key];
  if (typeof h !== 'function') return;
  const btn = f.querySelector('button.big,button[type="submit"]');
  if (btn) btn.disabled = true;
  try {
    await h(f, Object.fromEntries(new FormData(f)));
  } catch (err) {
    console.error('submit [' + key + ']:', err);
    toast(errMsg(err), true);
  } finally {
    if (btn) btn.disabled = false;
  }
});

document.addEventListener('click', e => {
  if (e.target.id === 'modal') return closeM();

  const rtab = e.target.closest('[data-rtab]');
  if (rtab) { REPORT_STATE.tab = rtab.dataset.rtab; render(); return; }

  const b = e.target.closest('[data-a]');
  if (!b) return;
  const fn = ACT[b.dataset.a];
  if (typeof fn !== 'function') return;
  if (b.dataset.busy === '1') return;
  b.dataset.busy = '1';
  const prevDisabled = b.disabled;
  if ('disabled' in b) b.disabled = true;
  Promise.resolve()
    .then(() => fn(b.dataset.id, b.dataset))
    .catch(err => {
      console.error('action [' + b.dataset.a + ']:', err);
      toast(errMsg(err), true);
    })
    .finally(() => {
      b.dataset.busy = '0';
      if ('disabled' in b && b.isConnected) b.disabled = prevDisabled;
    });
});

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeM();
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && T3.includes(role())) {
    e.preventDefault();
    openGlobalSearch();
  }
});

document.addEventListener('input', e => {
  const t = e.target;
  const form = t.closest?.('form');
  if (form?.id === 'fpret') {
    if (t.name === 'client_id') form.elements.compte_id.innerHTML = compteOptsFor(t.value || '__none__');
    simPret(form);
  }
  if (form?.id === 'fop') {
    if (t.name !== 'op_uuid' && form.elements?.op_uuid) {
      form.elements.op_uuid.value = uuid();
    }
    updateOpPreview(form);
  }

  if (t.dataset?.rfilter) {
    const k = t.dataset.rfilter;
    if (k === 'preset') applyPreset(t.value);
    else REPORT_STATE[k] = t.value;
    if (k === 'start' || k === 'end') REPORT_STATE.preset = 'custom';
    render();
    return;
  }

  if (t.dataset?.saprof) {
    const k = t.dataset.saprof;
    const pos = typeof t.selectionStart === 'number' ? t.selectionStart : null;
    saProState[k] = t.value;
    if (k.startsWith('audit')) saProState.auditPage = 1;
    render();
    const el = document.querySelector(`[data-saprof="${k}"]`);
    if (el) {
      el.focus();
      if (pos !== null && typeof el.setSelectionRange === 'function') {
        try { el.setSelectionRange(pos, pos); } catch { /* ignore */ }
      }
    }
    return;
  }

  if (t.dataset?.authsecf) {
    const k = t.dataset.authsecf;
    const pos = typeof t.selectionStart === 'number' ? t.selectionStart : null;
    authSecState[k] = t.value;
    if (k.startsWith('log')) { authSecState.logPage = 1; authSecState.failPage = 1; }
    render();
    const el = document.querySelector(`[data-authsecf="${k}"]`);
    if (el) {
      el.focus();
      if (pos !== null && typeof el.setSelectionRange === 'function') {
        try { el.setSelectionRange(pos, pos); } catch { /* ignore */ }
      }
    }
    return;
  }

  const n = t.dataset?.f;
  if (!n) return;
  if (n === 'theme') { localStorage.setItem('ayf_theme', t.value); return theme(); }
  F[n] = t.value;

  if (n === 'dPreset') {
    const td = today();
    if (t.value === 'today') { F.dStart = td; F.dEnd = td; }
    else if (t.value === 'month') { F.dStart = iso(new Date(new Date().getFullYear(), new Date().getMonth(), 1)); F.dEnd = td; }
    else if (t.value === 'year') { F.dStart = `${new Date().getFullYear()}-01-01`; F.dEnd = td; }
    else if (t.value === 'all') { F.dStart = ''; F.dEnd = ''; }
    render();
  } else if (n === 'dStart' || n === 'dEnd') {
    F.dPreset = 'custom';
    render();
  } else if ((n === 'q' || n === 'cstatut') && $('#clist')) {
    $('#clist').innerHTML = renderClientsList(db, F);
  } else if (n === 'q' || n === 'cstatut' || n === 'uq' || n === 'pstatut') {
    render();
  }
});

// ==================== BOOT & NETWORK LISTENERS ====================
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  pwaState.deferredPrompt = e;
  render();
});

window.addEventListener('appinstalled', () => {
  pwaState.isInstalled = true;
  pwaState.deferredPrompt = null;
  toast('AYIFIN 8.0 installé sur votre appareil.');
  render();
});

window.addEventListener('online', async () => {
  syncState.online = true;
  updateBadgeStatus(syncState);
  toast('Connexion rétablie. Synchronisation en cours…');
  render();
  if (!db.user) await initSession();
  else await runSyncQueue(syncState, db, loadAll, render);
});

window.addEventListener('offline', () => {
  syncState.online = false;
  updateBadgeStatus(syncState);
  toast('Connexion perdue — Passage en mode hors ligne.', true);
  render();
});

window.addEventListener('hashchange', render);

window.addEventListener('DOMContentLoaded', async () => {
  theme();
  const ok = initSupabase();
  if (!ok && navigator.onLine) {
    const snap = await idbGetLatestSnapshot();
    if (!snap) {
      const a = $('#app');
      if (a) a.innerHTML = '<div class="auth-wrap"><div class="auth"><h1>AYIFIN 8.0</h1><div class="alert danger">Impossible de charger Supabase. Vérifiez votre connexion internet.</div></div></div>';
      return;
    }
  }
  if (ok) {
    sbOnAuth(ev => {
      if (ev === 'PASSWORD_RECOVERY') setTimeout(() => ACT.newpw(), 300);
      if (ev === 'TOKEN_REFRESHED' && db.user && !db.offlineMode) {
        notifyAuthEvent('session_refresh').catch(() => {});
      }
      if (ev === 'SIGNED_OUT' && db.user && !db.offlineMode) {
        setTimeout(() => { stopAuthHeartbeat(); unsubscribe(); db = EMPTY(); render(); }, 0);
      }
    });
  }
  await initSession();
});
