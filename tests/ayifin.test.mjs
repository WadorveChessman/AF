import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getEmergencyContactInfo,
  validateAndBuildClientPayload,
} from '../js/clients-validation.js';
import {
  buildAccountDocument,
  buildClientDocument,
  buildLoanDocument,
  buildReceiptDocument,
} from '../js/documents.js';
import {
  buildAmortization,
  computeCaisse,
  computeGlobalStats,
  computeImputation,
  computePAR,
  hasPermission,
  r2,
  simul,
} from '../js/finance.js';
import {
  createSyncState,
  OFFLINE_ALLOWED_OPS,
  SERVER_ONLY_OPS,
  SYNC_STATUS,
  updateBadgeStatus,
} from '../js/sync-engine.js';
import { renderClientDetailView, renderClientsList } from '../js/views-clients.js';

test('simul calculates simple monthly interest accurately', () => {
  const res = simul(10000, 5, 4);
  assert.equal(res.int, 2000);
  assert.equal(res.tot, 12000);
  assert.equal(res.mens, 3000);
});

test('buildAmortization sums exactly to capital and total interest after final rounding', () => {
  const rows = buildAmortization(1000, 3.5, 3, '2026-01-15');
  assert.equal(rows.length, 3);
  const sumCap = r2(rows.reduce((s, x) => s + x.capital, 0));
  const sumInt = r2(rows.reduce((s, x) => s + x.interet, 0));
  assert.equal(sumCap, 1000);
  assert.equal(sumInt, 105);
  assert.equal(rows[2].solde_restant, 0);
  assert.equal(rows[0].date_echeance, '2026-02-15');
});

test('computeImputation prioritizes interest before capital and prevents overpayment', () => {
  const pret = { id: 'p1', statut: 'EN_COURS', montant: 1000, montant_interet: 150, solde_restant: 1150 };
  const p1 = computeImputation(200, pret, []);
  assert.equal(p1.interet_paye, 150);
  assert.equal(p1.capital_rembourse, 50);
  assert.equal(p1.nouveau_solde, 950);

  const pretUpdated = { ...pret, solde_restant: 950 };
  const p2 = computeImputation(300, pretUpdated, [p1]);
  assert.equal(p2.interet_paye, 0);
  assert.equal(p2.capital_rembourse, 300);
  assert.equal(p2.nouveau_solde, 650);

  assert.throws(() => computeImputation(1000, pretUpdated, [p1]), /dépasse le solde restant/);
  assert.throws(() => computeImputation(100, { ...pret, statut: 'DEMANDE' }, []), /n'accepte pas de paiement/);
});

test('computeCaisse matches SQL _caisse formula including dossier fees', () => {
  const depots = [{ montant: 5000 }, { montant: 3000 }];
  const retraits = [{ montant: 1000 }];
  const prets = [
    { statut: 'EN_COURS', montant: 4000, frais_dossier: 200 },
    { statut: 'DEMANDE', montant: 2000, frais_dossier: 100 },
  ];
  const paiements = [{ montant: 500 }];
  assert.equal(computeCaisse(depots, retraits, prets, paiements), 3700);
});

test('computePAR evaluates PAR 1/30/60/90 without double-counting loans with multiple late installments', () => {
  const prets = [
    { id: 'L1', statut: 'RETARD', solde_restant: 600 },
    { id: 'L2', statut: 'EN_COURS', solde_restant: 400 },
  ];
  const echeances = [
    { pret_id: 'L1', statut: 'RETARD', date_echeance: '2026-01-01' },
    { pret_id: 'L1', statut: 'RETARD', date_echeance: '2026-02-01' },
    { pret_id: 'L2', statut: 'EN_ATTENTE', date_echeance: '2026-05-01' },
  ];
  const par = computePAR(prets, echeances, '2026-04-06');
  assert.equal(par.encoursTotal, 1000);
  assert.equal(par.par1, 600);
  assert.equal(par.par30, 600);
  assert.equal(par.par60, 600);
  assert.equal(par.par90, 600);
  assert.equal(par.pct30, 60);
});

test('computeGlobalStats aggregates all core microfinance KPIs accurately', () => {
  const db = {
    clients: [{ id: 'c1' }, { id: 'c2' }],
    comptes: [{ id: 'a1', statut: 'ACTIF', solde: 5000 }],
    depots: [{ id: 'd1', montant: 5000, date_operation: '2026-04-06' }],
    retraits: [{ id: 'r1', montant: 1000, date_operation: '2026-04-06' }],
    transactions: [{ type_transaction: 'FRAIS', montant: -50, date_transaction: '2026-04-06' }],
    prets: [{ id: 'p1', statut: 'EN_COURS', montant: 2000, frais_dossier: 100, solde_restant: 1800, date_decaissement: '2026-04-06' }],
    echeances: [{ pret_id: 'p1', statut: 'EN_ATTENTE', date_echeance: '2026-04-06' }],
    paiements_pret: [{ pret_id: 'p1', montant: 400, interet_paye: 100, capital_rembourse: 300, date_paiement: '2026-04-06' }],
    users: [{ id: 'u1', actif: true }, { id: 'u2', actif: false }],
  };
  const s = computeGlobalStats(db, '2026-04-06');
  assert.equal(s.clients, 2);
  assert.equal(s.comptes_actifs, 1);
  assert.equal(s.solde_total, 5000);
  assert.equal(s.depots_jour, 5000);
  assert.equal(s.retraits_jour, 1000);
  assert.equal(s.decaissements_total, 1900);
  assert.equal(s.caisse, 2500);
  assert.equal(s.interets_gagnes, 100);
  assert.equal(s.frais_percus, 150);
  assert.equal(s.capital_restant, 1700);
  assert.equal(s.echeances_jour, 1);
  assert.equal(s.users_actifs, 1);
});

test('Role permissions enforce 4-role separation cleanly including client create/update/delete', () => {
  assert.equal(hasPermission('ADMIN', 'pret.approve'), true);
  assert.equal(hasPermission('AGENT', 'pret.approve'), false);
  assert.equal(hasPermission('CAISSIER', 'pret.approve'), false);
  assert.equal(hasPermission('ADMIN', 'client.create'), true);
  assert.equal(hasPermission('AGENT', 'client.create'), true);
  assert.equal(hasPermission('CAISSIER', 'client.create'), true);
  assert.equal(hasPermission('CAISSIER', 'client.update'), true);
  assert.equal(hasPermission('CAISSIER', 'client.delete'), false);
  assert.equal(hasPermission('AGENT', 'client.delete'), false);
  assert.equal(hasPermission('ADMIN', 'client.delete'), true);
  assert.equal(hasPermission('SUPERADMIN', 'sa.manage'), true);
  assert.equal(hasPermission('ADMIN', 'sa.manage'), false);
});

test('Sync engine strictly separates offline-allowed ops and server-only sensitive ops', () => {
  for (const sensitive of ['PRET_APPROVE', 'PRET_REJECT', 'COMPTE_CLOSE', 'USER_MANAGE', 'CLOTURE_CAISSE']) {
    assert.equal(SERVER_ONLY_OPS.has(sensitive), true);
    assert.equal(OFFLINE_ALLOWED_OPS.has(sensitive), false);
  }
  assert.equal(OFFLINE_ALLOWED_OPS.has('DEPOT'), true);
  assert.equal(OFFLINE_ALLOWED_OPS.has('CLIENT_CREATE'), true);
  assert.equal(OFFLINE_ALLOWED_OPS.has('CLIENT_UPDATE'), true);
  assert.equal(OFFLINE_ALLOWED_OPS.has('PRET_PAIEMENT'), true);

  const st = createSyncState();
  st.online = false;
  updateBadgeStatus(st);
  assert.equal(st.status, SYNC_STATUS.OFFLINE);

  st.online = true;
  st.outbox = [{ status: 'CONFLICT' }];
  updateBadgeStatus(st);
  assert.equal(st.status, SYNC_STATUS.ERROR);
});

test('Client validation builds complete structured emergency contact payload and accepts empty optional fields', () => {
  const { basePayload, emergencyPayload, optionalExtras } = validateAndBuildClientPayload({
    nom_complet: '  Jean-Baptiste Paul  ',
    nif_cin: '001-234-567-8',
    telephone: '+509 3711 2233',
    sexe: 'M',
    statut: 'ACTIF',
    contact_urgence_nom: 'Marie Paul',
    contact_urgence_lien: 'conjoint(e)',
    contact_urgence_telephone: '+509 3844 5566',
    contact_urgence_telephone_secondaire: '',
    contact_urgence_adresse: '',
    contact_urgence_note: '',
    contact_urgence_consentement: 'on',
  }, { existingClients: [], todayIso: '2026-12-04' });

  assert.equal(basePayload.nom_complet, 'Jean-Baptiste Paul');
  assert.equal(basePayload.email, null);
  assert.equal(emergencyPayload.contact_urgence_nom, 'Marie Paul');
  assert.equal(emergencyPayload.contact_urgence_lien, 'conjoint(e)');
  assert.equal(emergencyPayload.contact_urgence_telephone, '+509 3844 5566');
  assert.equal(emergencyPayload.contact_urgence_telephone_secondaire, null);
  assert.equal(emergencyPayload.contact_urgence_adresse, null);
  assert.equal(emergencyPayload.contact_urgence_note, null);
  assert.equal(emergencyPayload.contact_urgence_consentement, true);
  assert.equal(optionalExtras.statut, 'ACTIF');
});

test('Client validation prevents confusing client personal phone with emergency contact phone and enforces duplicates/dates', () => {
  const baseValid = {
    nom_complet: 'Claire Joseph',
    nif_cin: '002-999-888-1',
    telephone: '+509 3700 1111',
    contact_urgence_nom: 'Marc Joseph',
    contact_urgence_lien: 'frère',
    contact_urgence_telephone: '50937001111',
  };
  assert.throws(
    () => validateAndBuildClientPayload(baseValid, { existingClients: [], todayIso: '2026-12-04' }),
    /doit être différent du téléphone personnel/
  );

  assert.throws(
    () => validateAndBuildClientPayload({
      ...baseValid,
      contact_urgence_telephone: '+509 3800 2222',
      contact_urgence_telephone_secondaire: '+509 3800 2222',
    }, { existingClients: [], todayIso: '2026-12-04' }),
    /différent du téléphone principal/
  );

  assert.throws(
    () => validateAndBuildClientPayload({
      ...baseValid,
      contact_urgence_telephone: '+509 3800 2222',
      date_naissance: '2028-01-01',
    }, { existingClients: [], todayIso: '2026-12-04' }),
    /futur/
  );

  const existing = [{ id: 'c-1', nom_complet: 'Autre Client', nif_cin: '002-999-888-1', telephone: '+509 3999 0000' }];
  assert.throws(
    () => validateAndBuildClientPayload({
      ...baseValid,
      contact_urgence_telephone: '+509 3800 2222',
    }, { existingClients: existing, todayIso: '2026-12-04' }),
    /Doublon détecté/
  );

  // Editing the same client ID must allow keeping the same NIF/CIN and preserve emergency contact
  const edited = validateAndBuildClientPayload({
    ...baseValid,
    ville: 'Delmas',
    contact_urgence_telephone: '+509 3800 2222',
    contact_urgence_consentement: true,
  }, { existingClients: existing, editingClientId: 'c-1', existingClient: existing[0], todayIso: '2026-12-04' });
  assert.equal(edited.basePayload.ville, 'Delmas');
  assert.equal(edited.emergencyPayload.contact_urgence_nom, 'Marc Joseph');
  assert.equal(edited.emergencyPayload.contact_urgence_consentement, true);
});

test('Legacy clients without emergency contact remain accessible and gracefully flagged', () => {
  const legacyClient = {
    id: 'c-old',
    nom_complet: 'Ancien Client',
    nif_cin: '001-000-000-0',
    telephone: '+509 3611 0000',
    created_at: '2025-01-10T10:00:00Z',
  };
  const info = getEmergencyContactInfo(legacyClient);
  assert.equal(info.hasData, false);
  assert.equal(info.isComplete, false);

  const db = {
    entreprise: { id: 'e1', nom: 'AYIFIN Micro', devise: 'HTG' },
    user: { id: 'u1', nom_complet: 'Agent Test' },
    clients: [legacyClient],
    comptes: [],
    depots: [],
    retraits: [],
    transactions: [],
    prets: [],
    echeances: [],
    paiements_pret: [],
    garanties: [],
    types_compte: [],
    types_pret: [],
    client_documents: [],
  };
  const detailHtml = renderClientDetailView('c-old', db, 'AGENT');
  assert.match(detailHtml, /A\. Informations personnelles/);
  assert.match(detailHtml, /B\. Contact d'urgence/);
  assert.match(detailHtml, /C\. Situation financière/);
  assert.match(detailHtml, /D\. Documents du client/);
  assert.match(detailHtml, /Aucun contact d'urgence n'est encore enregistré/);
});

test('Client search matches emergency contact and documents include emergency contact only on dossier/admin docs, not financial receipts', () => {
  const client = {
    id: 'c-new',
    nom_complet: 'Nadège Pierre',
    numero_client: 'CL-0042',
    nif_cin: '004-111-222-3',
    telephone: '+509 3777 8899',
    statut: 'ACTIF',
    created_at: '2026-02-01T08:00:00Z',
    contact_urgence_nom: 'Ronald Pierre',
    contact_urgence_lien: 'père',
    contact_urgence_telephone: '+509 3444 5566',
    contact_urgence_adresse: 'Pétion-Ville',
    contact_urgence_note: 'Joignable après 14h',
    contact_urgence_consentement: true,
  };
  const db = {
    entreprise: { id: 'e1', nom: 'AYIFIN Micro', devise: 'HTG' },
    user: { id: 'u1', nom_complet: 'Agent Test' },
    clients: [client],
    comptes: [{ id: 'cp1', client_id: 'c-new', numero_compte_interne: 'AYF-2026-000001', statut: 'ACTIF', solde: 2500, date_ouverture: '2026-02-01' }],
    depots: [],
    retraits: [],
    transactions: [],
    prets: [{ id: 'pr1', client_id: 'c-new', compte_id: 'cp1', numero_pret: 'PR2026000001', statut: 'DEMANDE', montant: 10000, taux_interet_mensuel: 2, duree_mois: 6, montant_interet: 1200, montant_total: 11200, mensualite: 1866.67, frais_dossier: 100, solde_restant: 11200, date_debut: '2026-02-01', date_fin: '2026-08-01' }],
    echeances: [],
    paiements_pret: [],
    garanties: [],
    types_compte: [],
    types_pret: [],
    client_documents: [],
  };

  // Recherche par nom ou téléphone du contact d'urgence
  const listByUrg = renderClientsList(db, { q: 'Ronald' });
  assert.match(listByUrg, /Nadège Pierre/);
  assert.match(listByUrg, /Urgence : Ronald Pierre/);

  // Documents administratifs -> incluent le contact d'urgence
  const fiche = buildClientDocument('fiche', 'c-new', db);
  assert.match(fiche.html, /Ronald Pierre/);
  assert.match(fiche.html, /\+509 3444 5566/);
  assert.match(fiche.html, /Oui \(autorisé par le contact\)/);

  const insc = buildClientDocument('inscription', 'c-new', db);
  assert.match(insc.html, /Ronald Pierre/);

  const carte = buildClientDocument('carte', 'c-new', db);
  assert.match(carte.html, /Ronald Pierre/);

  const loanDossier = buildLoanDocument('dossier', 'pr1', db);
  assert.match(loanDossier.html, /Ronald Pierre/);

  // Reçus financiers & attestations de solde -> NE doivent PAS inclure le contact d'urgence
  const recu = buildReceiptDocument({
    title: 'Reçu de dépôt',
    amount: 500,
    clientName: client.nom_complet,
    accountNum: 'AYF-2026-000001',
    opDate: '2026-02-02',
    description: 'Versement mensuel',
  }, db);
  assert.doesNotMatch(recu.html, /Ronald Pierre/);
  assert.doesNotMatch(recu.html, /3444 5566/);

  const attSolde = buildAccountDocument('solde', 'cp1', db);
  assert.doesNotMatch(attSolde.html, /Ronald Pierre/);
});

import fs from 'node:fs';
import path from 'node:path';
import {
  computeBillingStats,
  computeOnboardingProgress,
  computeSaProOverview,
  detectSecurityFindings,
  filterAuditLogs,
  isFeatureFlagActive,
  paginateList,
  SA_PRO_MODULES,
} from '../js/sa-pro-logic.js';
import { renderSaProView, renderTenantNoticesBanner } from '../js/views-sa-pro.js';

test('SUPERADMIN PRO pure logic computes overview, security findings, billing stats, onboarding, audit filters, pagination, and feature flags', () => {
  const SA = {
    entreprises: [
      { id: 'e1', nom: 'Caisse Sud', actif: true, plan: 'PRO', max_users: 2, date_contrat_fin: '2026-12-20', nb_clients: 10, nb_comptes: 12, epargne: 50000, encours: 20000 },
      { id: 'e2', nom: 'Micro Nord', actif: true, plan: 'STANDARD', max_users: 1, date_contrat_fin: '2026-11-01', nb_clients: 5, nb_comptes: 5, epargne: 15000, encours: 8000 },
    ],
    users: [
      { id: 'u1', entreprise_id: 'e1', actif: true, role: 'ADMIN', email: 'a@e1.ht' },
      { id: 'u2', entreprise_id: 'e2', actif: true, role: 'ADMIN', email: 'a@e2.ht' },
      { id: 'u3', entreprise_id: 'e2', actif: true, role: 'AGENT', email: 'b@e2.ht' },
    ],
    audit: [
      { id: 'a1', entreprise_id: 'e1', username: 'admin', action: 'clients.create', table_name: 'clients', details: 'Client créé', created_at: '2026-12-01T10:00:00Z' },
      { id: 'a2', entreprise_id: 'e2', username: 'admin2', action: 'users.update', table_name: 'users', details: 'Rôle modifié AGENT -> ADMIN', created_at: '2026-12-03T12:00:00Z' },
    ],
  };
  const saPro = {
    tickets: [{ id: 't1', statut: 'OUVERT' }, { id: 't2', statut: 'FERME' }],
    incidents: [{ id: 'i1', statut: 'EN_COURS' }],
    securityAlerts: [{ id: 's1', statut: 'OUVERTE' }],
    onboarding: [{ id: 'o1', statut: 'EN_VERIFICATION', checklist_json: { identite_verifiee: true, admin_prepare: true, plan_valide: false, conditions_acceptees: false } }],
    billing: [
      { id: 'b1', montant: 4500, statut: 'PAYE' },
      { id: 'b2', montant: 15000, statut: 'EN_ATTENTE' },
      { id: 'b3', montant: 4500, statut: 'EN_RETARD' },
    ],
    flags: [
      { flag_key: 'rapports_avances', scope: 'GLOBAL', enabled: false },
      { flag_key: 'rapports_avances', scope: 'PLAN', plan_cible: 'PRO', enabled: true },
      { flag_key: 'export_auto', scope: 'ENTREPRISE', entreprise_id: 'e1', enabled: true },
    ],
    announcements: [{ id: 'ann1', actif: true }],
    maintenance: [{ id: 'm1', statut: 'EN_COURS', maintenance_mode: true }],
  };

  const ov = computeSaProOverview(SA, saPro, '2026-12-04');
  assert.equal(ov.entreprisesTotal, 2);
  assert.equal(ov.entreprisesExpirees, 1);
  assert.equal(ov.entreprisesExpirationProche, 1);
  assert.equal(ov.epargneTotale, 65000);
  assert.equal(ov.ticketsOuverts, 1);
  assert.equal(ov.montantImpaye, 19500);
  assert.equal(ov.maintenanceActive, true);

  const findings = detectSecurityFindings(SA, '2026-12-04');
  assert.equal(findings.some(f => f.categorie === 'CONTRAT'), true);
  assert.equal(findings.some(f => f.categorie === 'QUOTA'), true);
  assert.equal(findings.some(f => f.categorie === 'ROLE'), true);

  const bStats = computeBillingStats(saPro.billing);
  assert.equal(bStats.totalPaid, 4500);
  assert.equal(bStats.totalPending, 15000);
  assert.equal(bStats.totalOverdue, 4500);

  const prog = computeOnboardingProgress(saPro.onboarding[0]);
  assert.equal(prog.done, 2);
  assert.equal(prog.pct, 50);

  const filtered = filterAuditLogs(SA.audit, { entrepriseId: 'e2', query: 'Rôle' });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, 'a2');

  const paged = paginateList(Array.from({ length: 30 }, (_, i) => i), 2, 25);
  assert.equal(paged.items.length, 5);
  assert.equal(paged.totalPages, 2);

  assert.equal(isFeatureFlagActive(saPro.flags, 'rapports_avances', SA.entreprises[0]), true);
  assert.equal(isFeatureFlagActive(saPro.flags, 'rapports_avances', SA.entreprises[1]), false);
  assert.equal(isFeatureFlagActive(saPro.flags, 'export_auto', SA.entreprises[0]), true);
});

test('SUPERADMIN PRO views render all 10 modules and enforce strict SUPERADMIN role access', () => {
  const denied = renderSaProView({ tab: 'overview' }, { entreprises: [], users: [], audit: [] }, 'ADMIN', 'u1');
  assert.match(denied, /Accès refusé/);

  const SA = {
    entreprises: [{ id: 'e1', nom: 'Ayiti Fin', actif: true, plan: 'PRO', max_users: 8, epargne: 12000, nb_clients: 4, nb_comptes: 5 }],
    users: [{ id: 'u1', entreprise_id: 'e1', actif: true, role: 'ADMIN' }],
    audit: [{ id: 'a1', entreprise_id: 'e1', username: 'admin', action: 'clients.create', details: 'Test', created_at: '2026-12-04T10:00:00Z' }],
  };
  const state = {
    schemaReady: false,
    tab: 'overview',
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
    maintenance: [],
  };

  for (const mod of SA_PRO_MODULES) {
    const html = renderSaProView({ ...state, tab: mod.key }, SA, 'SUPERADMIN', 'sa-1');
    assert.match(html, /AYIFIN SUPERADMIN PRO/);
    assert.match(html, /AYIFIN_SUPERADMIN_PRO_MIGRATION\.sql/);
  }

  const noticeHtml = renderTenantNoticesBanner({
    maintenance: { titre: 'Mise à jour nocturne', notes: 'Fenêtre courte' },
    announcements: [{ type_message: 'INFO', titre: 'Nouveau module', contenu: 'Disponible' }],
  });
  assert.match(noticeHtml, /Mise à jour nocturne/);
  assert.match(noticeHtml, /Nouveau module/);
});

test('AYIFIN_SUPERADMIN_PRO_MIGRATION.sql satisfies strict non-destructive and RLS security constraints', () => {
  const sqlRaw = fs.readFileSync(path.resolve('AYIFIN_SUPERADMIN_PRO_MIGRATION.sql'), 'utf8');
  // Retirer uniquement les lignes de commentaires SQL pour inspecter les instructions réelles
  const sqlCode = sqlRaw
    .split('\n')
    .filter(line => !line.trim().startsWith('--'))
    .join('\n')
    .toLowerCase();

  for (const forbidden of [
    /\bdrop\s+table\b/,
    /\bdrop\s+column\b/,
    /\bdrop\s+schema\b/,
    /\btruncate\b/,
    /\bdelete\s+from\b/,
    /\bdrop\s+policy\b/,
    /\bdrop\s+function\b/,
    /service_role/,
  ]) {
    assert.equal(forbidden.test(sqlCode), false, `Instruction SQL interdite détectée : ${forbidden}`);
  }

  // Aucun ALTER TABLE sur les tables existantes du coeur AYIFIN
  const alterMatches = [...sqlCode.matchAll(/alter\s+table\s+(?:public\.)?([a-z0-9_]+)/g)].map(m => m[1]);
  assert.ok(alterMatches.length === 13, `Attendu 13 ALTER TABLE ENABLE ROW LEVEL SECURITY sur sa_pro_*, trouvé ${alterMatches.length}`);
  for (const tbl of alterMatches) {
    assert.ok(tbl.startsWith('sa_pro_'), `ALTER TABLE interdit sur table existante : ${tbl}`);
  }

  // Toutes les fonctions créées/remplacées doivent porter le préfixe sa_pro_
  const fnMatches = [...sqlCode.matchAll(/create\s+or\s+replace\s+function\s+(?:public\.)?([a-z0-9_]+)/g)].map(m => m[1]);
  assert.ok(fnMatches.length >= 6);
  for (const fn of fnMatches) {
    assert.ok(fn.startsWith('sa_pro_'), `Fonction non préfixée sa_pro_ détectée : ${fn}`);
  }
});

import {
  aggregateDevicesAndIps,
  AUTH_SEC_TABS,
  build14DayAuthSeries,
  buildUserSecurityProfile,
  canAccessAuthSecurity,
  computeAuthSecurityStats,
  computeEffectiveSessionStatus,
  filterAuthLogs,
  maskEmail,
  parseUserAgent,
} from '../js/auth-security-logic.js';
import { renderAuthSecurityView } from '../js/views-auth-security.js';

test('Auth Security logic parses User-Agent, masks emails, enforces role guard, and computes session lifecycles', () => {
  assert.equal(canAccessAuthSecurity('SUPERADMIN'), true);
  assert.equal(canAccessAuthSecurity('ADMIN'), false);
  assert.equal(canAccessAuthSecurity('AGENT'), false);
  assert.equal(canAccessAuthSecurity('CAISSIER'), false);

  assert.equal(maskEmail('admin@ayifin.ht'), 'ad***@ayifin.ht');
  assert.equal(maskEmail('a@test.ht'), 'a***@test.ht');

  const mobile = parseUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1');
  assert.equal(mobile.device_type, 'MOBILE');
  assert.equal(mobile.os, 'iOS');
  assert.equal(mobile.browser, 'Apple Safari');

  const desktop = parseUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36 Edg/125.0.0.0');
  assert.equal(desktop.device_type, 'DESKTOP');
  assert.equal(desktop.os, 'Windows');
  assert.equal(desktop.browser, 'Microsoft Edge');

  const nowMs = Date.parse('2026-12-05T12:00:00Z');
  const settings = { session_idle_minutes: 30, session_max_hours: 24 };
  assert.equal(computeEffectiveSessionStatus({ statut: 'ACTIVE', started_at: '2026-12-05T11:30:00Z', last_seen_at: '2026-12-05T11:50:00Z' }, settings, nowMs), 'ACTIVE');
  assert.equal(computeEffectiveSessionStatus({ statut: 'ACTIVE', started_at: '2026-12-05T10:00:00Z', last_seen_at: '2026-12-05T11:00:00Z' }, settings, nowMs), 'INACTIVE');
  assert.equal(computeEffectiveSessionStatus({ statut: 'ACTIVE', started_at: '2026-12-04T09:00:00Z', last_seen_at: '2026-12-05T11:55:00Z' }, settings, nowMs), 'EXPIREE');
  assert.equal(computeEffectiveSessionStatus({ statut: 'REVOQUEE', started_at: '2026-12-05T11:00:00Z', last_seen_at: '2026-12-05T11:55:00Z' }, settings, nowMs), 'REVOQUEE');
});

test('Auth Security logic computes stats, 14-day series, IP/device aggregations, filters, and user security profiles', () => {
  const nowMs = Date.parse('2026-12-05T15:00:00Z');
  const logs = [
    { id: 'l1', user_id: 'u1', entreprise_id: 'e1', event_type: 'CONNEXION_REUSSIE', success: true, user_nom: 'Jean Admin', email_masked: 'je***@caisse.ht', ip_address: '190.115.10.1', browser: 'Google Chrome', os: 'Windows', device_type: 'DESKTOP', created_at: '2026-12-05T14:30:00Z' },
    { id: 'l2', user_id: 'u1', entreprise_id: 'e1', event_type: 'CONNEXION_ECHOUEE', success: false, user_nom: 'Jean Admin', email_masked: 'je***@caisse.ht', ip_address: '190.115.10.2', browser: 'Mozilla Firefox', os: 'Android', device_type: 'MOBILE', failure_reason: 'IDENTIFIANTS_INVALIDES', created_at: '2026-12-05T13:00:00Z' },
    { id: 'l3', user_id: 'u2', entreprise_id: 'e2', event_type: 'CHANGEMENT_MDP', success: true, user_nom: 'Claire Agent', email_masked: 'cl***@micro.ht', ip_address: '190.115.10.1', browser: 'Apple Safari', os: 'iOS', device_type: 'MOBILE', created_at: '2026-12-03T10:00:00Z' },
  ];
  const sessions = [
    { id: 's1', user_id: 'u1', entreprise_id: 'e1', statut: 'ACTIVE', ip_address: '190.115.10.1', browser: 'Google Chrome', os: 'Windows', device_type: 'DESKTOP', started_at: '2026-12-05T14:30:00Z', last_seen_at: '2026-12-05T14:55:00Z' },
  ];
  const alerts = [
    { id: 'al1', user_id: 'u1', entreprise_id: 'e1', rule_code: 'NOUVELLE_IP', severite: 'ELEVEE', statut: 'OUVERTE', titre: 'Nouvelle IP', ip_address: '190.115.10.2', created_at: '2026-12-05T13:05:00Z' },
  ];
  const authUsers = [
    { id: 'u1', created_at: '2026-01-10T00:00:00Z', last_sign_in_at: '2026-12-05T14:30:00Z', banned_until: null },
  ];

  const stats = computeAuthSecurityStats(logs, sessions, alerts, authUsers, { session_idle_minutes: 30, session_max_hours: 24 }, '2026-12-05', nowMs);
  assert.equal(stats.todaySuccess, 1);
  assert.equal(stats.todayFailed, 1);
  assert.equal(stats.activeSessionsCount, 1);
  assert.equal(stats.connectedUsersCount, 1);
  assert.equal(stats.openAlertsCount, 1);
  assert.equal(stats.passwordChanges30d, 1);

  const series = build14DayAuthSeries(logs, '2026-12-05');
  assert.equal(series.dates.length, 14);
  assert.equal(series.successCounts[13], 1);
  assert.equal(series.failedCounts[13], 1);

  const failedOnly = filterAuthLogs(logs, { outcome: 'failed', period: 'today', query: '190.115.10.2' }, nowMs);
  assert.equal(failedOnly.length, 1);
  assert.equal(failedOnly[0].id, 'l2');

  const agg = aggregateDevicesAndIps(logs, sessions);
  assert.equal(agg.ips.length, 2);
  assert.equal(agg.devices.length, 3);

  const prof = buildUserSecurityProfile(
    { id: 'u1', entreprise_id: 'e1', nom_complet: 'Jean Admin', email: 'jean@caisse.ht', role: 'ADMIN', actif: true },
    authUsers[0],
    logs,
    sessions,
    alerts,
    [{ id: 'e1', nom: 'Caisse Sud' }],
    {},
    nowMs,
  );
  assert.equal(prof.successCount, 1);
  assert.equal(prof.failedCount, 1);
  assert.equal(prof.ips.length, 2);
  assert.equal(prof.activeSessionsCount, 1);
});

test('Auth Security Center views render all 8 tabs + user profile cleanly and deny non-SUPERADMIN roles', () => {
  for (const r of ['ADMIN', 'AGENT', 'CAISSIER']) {
    const denied = renderAuthSecurityView({ tab: 'overview' }, { entreprises: [], users: [] }, r, 'u1');
    assert.match(denied, /réservé au SUPERADMIN/);
  }

  const SA = {
    entreprises: [{ id: 'e1', nom: 'Caisse Test' }],
    users: [{ id: 'u1', entreprise_id: 'e1', nom_complet: 'Agent Test', email: 'agent@test.ht', role: 'AGENT', actif: true }],
  };
  const emptyState = {
    schemaReady: false,
    edgeDeployed: false,
    tab: 'overview',
    activeUserId: '',
    settings: { retention_jours: 90 },
    logs: [],
    sessions: [],
    alerts: [],
    authUsers: [],
  };

  for (const t of AUTH_SEC_TABS) {
    const html = renderAuthSecurityView({ ...emptyState, tab: t.key }, SA, 'SUPERADMIN', 'sa1');
    assert.match(html, /CENTRE DE SÉCURITÉ SUPABASE AUTH/);
    assert.match(html, /AYIFIN_AUTH_SECURITY_MIGRATION\.sql/);
  }

  const userHtml = renderAuthSecurityView({ ...emptyState, activeUserId: 'u1' }, SA, 'SUPERADMIN', 'sa1');
  assert.match(userHtml, /Agent Test/);
  assert.match(userHtml, /Bloquer l'accès Supabase Auth/);
});

test('AYIFIN_AUTH_SECURITY_MIGRATION.sql, Edge Functions, and client files contain zero secret leaks and enforce strict security rules', () => {
  const sqlRaw = fs.readFileSync(path.resolve('AYIFIN_AUTH_SECURITY_MIGRATION.sql'), 'utf8');
  const sqlCode = sqlRaw
    .split('\n')
    .filter(line => !line.trim().startsWith('--'))
    .join('\n')
    .toLowerCase();

  for (const forbidden of [
    /\bdrop\s+table\b/,
    /\bdrop\s+column\b/,
    /\btruncate\b/,
    /\bdrop\s+policy\b/,
    /\bdrop\s+function\b/,
    /sb_secret_|eyjhbgci/,
  ]) {
    assert.equal(forbidden.test(sqlCode), false, `SQL interdit détecté : ${forbidden}`);
  }

  const alterMatches = [...sqlCode.matchAll(/alter\s+table\s+(?:public\.)?([a-z0-9_]+)/g)].map(m => m[1]);
  assert.equal(alterMatches.length, 4);
  for (const tbl of alterMatches) {
    assert.ok(tbl.startsWith('sa_pro_auth_'), `Table non préfixée sa_pro_auth_ : ${tbl}`);
  }

  // Aucune exposition de service_role côté navigateur
  for (const clientFile of [
    'js/supabase-client.js',
    'js/auth-security-client.js',
    'js/auth-security-logic.js',
    'js/views-auth-security.js',
    'js/main.js',
  ]) {
    const src = fs.readFileSync(path.resolve(clientFile), 'utf8');
    assert.equal(/service_role|SUPABASE_SERVICE_ROLE_KEY/i.test(src), false, `Fuite potentielle service_role dans ${clientFile}`);
  }

  // Vérifier les contrôles de sécurité dans les Edge Functions
  const loginEdge = fs.readFileSync(path.resolve('supabase/functions/auth-login-monitor/index.ts'), 'utf8');
  assert.match(loginEdge, /signInWithPassword/);
  assert.equal(/password\s*:|access_token\s*:|refresh_token\s*:/.test(loginEdge.slice(loginEdge.indexOf('sa_pro_auth_logs'))), false);

  const adminEdge = fs.readFileSync(path.resolve('supabase/functions/auth-security-admin/index.ts'), 'utf8');
  assert.match(adminEdge, /auth\.getUser\(\)/);
  assert.match(adminEdge, /caller\.role === 'SUPERADMIN' && caller\.entreprise_id === null/);
  assert.match(adminEdge, /updateUserById/);
});

// ============================================================================
// PARTIE 8 — TESTS FINANCIERS OBLIGATOIRES (TESTS 1 À 10 SUR COMPTES ISOLÉS)
// ============================================================================
import {
  auditFinancialAnomalies,
  computeEffectiveAvailableBalance,
  OFFICIAL_24H_INCIDENT_NOTICE,
  RECON_STATUS,
  reconcileInstitution,
} from '../js/reconciliation.js';
import { getCashMovements } from '../js/reports.js';

function createIsolatedFinancialEngine() {
  const db = {
    entreprises: [
      { id: 'ent-a', nom: 'Institution Test A', actif: true },
      { id: 'ent-b', nom: 'Institution Test B', actif: true },
    ],
    users: [
      { id: 'u-a1', entreprise_id: 'ent-a', role: 'AGENT', actif: true, username: 'agentA1' },
      { id: 'u-a2', entreprise_id: 'ent-a', role: 'AGENT', actif: true, username: 'agentA2' },
      { id: 'u-adm-a', entreprise_id: 'ent-a', role: 'ADMIN', actif: true, username: 'adminA' },
      { id: 'u-b1', entreprise_id: 'ent-b', role: 'AGENT', actif: true, username: 'agentB1' },
    ],
    clients: [
      { id: 'cl-a1', entreprise_id: 'ent-a', nom_complet: 'Client Test A' },
      { id: 'cl-b1', entreprise_id: 'ent-b', nom_complet: 'Client Test B' },
    ],
    types_compte: [
      { id: 1, entreprise_id: 'ent-a', nom: 'Épargne Test', taux: 2, depot_min: 0, frais_ouv: 0, actif: true },
      { id: 2, entreprise_id: 'ent-b', nom: 'Épargne Test B', taux: 2, depot_min: 0, frais_ouv: 0, actif: true },
    ],
    types_pret: [
      { id: 1, entreprise_id: 'ent-a', nom: 'Prêt Test', taux_mensuel: 2.0, duree_max: 24, montant_min: 100, montant_max: 500000, frais: 0, actif: true },
    ],
    comptes: [],
    depots: [],
    retraits: [],
    transactions: [],
    prets: [],
    echeances: [],
    paiements_pret: [],
    idempotency_operations: [],
  };

  let seq = 1;
  const locks = new Map();
  async function withEnterpriseLock(entId, fn) {
    const prev = locks.get(entId) || Promise.resolve();
    let release;
    const next = new Promise(res => { release = res; });
    locks.set(entId, next);
    await prev;
    // Snapshot complet pour garantir la sémantique atomique PostgreSQL (rollback sur erreur)
    const snap = JSON.stringify(db);
    try {
      return await fn();
    } catch (err) {
      const restored = JSON.parse(snap);
      for (const k of Object.keys(db)) db[k] = restored[k];
      throw err;
    } finally {
      release();
    }
  }

  function needUser(userId, allowedRoles) {
    const u = db.users.find(x => x.id === userId && x.actif);
    if (!u) throw new Error('Compte utilisateur désactivé ou inexistant');
    if (!allowedRoles.includes(u.role)) throw new Error('Action non autorisée');
    return u;
  }

  function caisse(entId) {
    return computeCaisse(
      db.depots.filter(d => d.entreprise_id === entId),
      db.retraits.filter(r => r.entreprise_id === entId),
      db.prets.filter(p => p.entreprise_id === entId),
      db.paiements_pret.filter(p => p.entreprise_id === entId)
    );
  }

  return {
    db,
    caisse,
    openAccount({ userId, clientId, typeId, depot = 0, date = '2026-12-11', opUuid = null }) {
      const u = needUser(userId, ['ADMIN', 'AGENT', 'CAISSIER']);
      return withEnterpriseLock(u.entreprise_id, async () => {
        if (opUuid) {
          const prev = db.idempotency_operations.find(x => x.entreprise_id === u.entreprise_id && x.client_op_uuid === opUuid);
          if (prev) return prev.server_ref;
        }
        const tc = db.types_compte.find(t => t.id === typeId && t.entreprise_id === u.entreprise_id && t.actif);
        if (!tc) throw new Error('Type de compte invalide');
        const dep = r2(depot);
        const id = `cp-${seq++}`;
        const solde = r2(dep - tc.frais_ouv);
        db.comptes.push({
          id, entreprise_id: u.entreprise_id, client_id: clientId, type_compte_id: typeId,
          numero_compte_interne: `AYF-TEST-${String(seq).padStart(4, '0')}`,
          solde, date_ouverture: date, statut: 'ACTIF',
        });
        if (dep > 0) {
          db.depots.push({ id: `dep-${seq++}`, entreprise_id: u.entreprise_id, compte_id: id, montant: dep, date_operation: date, description: 'Dépôt initial', created_by: userId });
          db.transactions.push({ id: `tx-${seq++}`, entreprise_id: u.entreprise_id, compte_id: id, type_transaction: 'DEPOT', montant: dep, date_transaction: `${date}T12:00:00Z`, created_at: `${date}T12:00:00Z`, description: 'Dépôt initial', created_by: userId });
        }
        if (opUuid) db.idempotency_operations.push({ entreprise_id: u.entreprise_id, user_id: userId, client_op_uuid: opUuid, op_type: 'COMPTE_OPEN', server_ref: id });
        return id;
      });
    },
    depot({ userId, compteId, montant, date = '2026-12-11', desc = '', opUuid = null }) {
      const u = needUser(userId, ['ADMIN', 'AGENT', 'CAISSIER']);
      return withEnterpriseLock(u.entreprise_id, async () => {
        if (opUuid && db.idempotency_operations.some(x => x.entreprise_id === u.entreprise_id && x.client_op_uuid === opUuid)) {
          return { idempotent: true };
        }
        const m = r2(montant);
        if (!(m > 0)) throw new Error('Montant invalide');
        const c = db.comptes.find(x => x.id === compteId && x.entreprise_id === u.entreprise_id);
        if (!c) throw new Error('Compte introuvable');
        if (c.statut !== 'ACTIF') throw new Error('Ce compte n\'est pas actif');
        c.solde = r2(c.solde + m);
        const did = `dep-${seq++}`;
        db.depots.push({ id: did, entreprise_id: u.entreprise_id, compte_id: c.id, montant: m, date_operation: date, description: desc, created_by: userId });
        db.transactions.push({ id: `tx-${seq++}`, entreprise_id: u.entreprise_id, compte_id: c.id, type_transaction: 'DEPOT', montant: m, date_transaction: `${date}T12:00:00Z`, created_at: `${date}T12:00:00Z`, description: desc, created_by: userId });
        if (opUuid) db.idempotency_operations.push({ entreprise_id: u.entreprise_id, user_id: userId, client_op_uuid: opUuid, op_type: 'DEPOT', server_ref: did });
        return { solde: c.solde };
      });
    },
    retrait({ userId, compteId, montant, date = '2026-12-11', desc = '', opUuid = null, simulateNetworkFailure = false }) {
      const u = needUser(userId, ['ADMIN', 'AGENT', 'CAISSIER']);
      return withEnterpriseLock(u.entreprise_id, async () => {
        if (opUuid && db.idempotency_operations.some(x => x.entreprise_id === u.entreprise_id && x.client_op_uuid === opUuid)) {
          return { idempotent: true };
        }
        const m = r2(montant);
        if (!(m > 0)) throw new Error('Montant invalide');
        const c = db.comptes.find(x => x.id === compteId && x.entreprise_id === u.entreprise_id);
        if (!c) throw new Error('Compte introuvable');
        if (c.statut !== 'ACTIF') throw new Error('Ce compte n\'est pas actif');
        if (m > c.solde || r2(c.solde - m) < 0) throw new Error(`Solde insuffisant (${c.solde} G disponible)`);
        if (m > caisse(u.entreprise_id)) throw new Error('Caisse insuffisante pour ce retrait');

        // Simuler un délai I/O asynchrone pour tester la sérialisation de concurrence (Test 5)
        await new Promise(r => setTimeout(r, 5));

        const rid = `ret-${seq++}`;
        db.retraits.push({ id: rid, entreprise_id: u.entreprise_id, compte_id: c.id, montant: m, date_operation: date, description: desc, created_by: userId });
        db.transactions.push({ id: `tx-${seq++}`, entreprise_id: u.entreprise_id, compte_id: c.id, type_transaction: 'RETRAIT', montant: -m, date_transaction: `${date}T12:00:00Z`, created_at: `${date}T12:00:00Z`, description: desc, created_by: userId });
        c.solde = r2(c.solde - m);

        if (simulateNetworkFailure) {
          throw new Error('ECONNRESET: Interruption réseau pendant la validation SQL');
        }
        if (opUuid) db.idempotency_operations.push({ entreprise_id: u.entreprise_id, user_id: userId, client_op_uuid: opUuid, op_type: 'RETRAIT', server_ref: rid });
        return { solde: c.solde };
      });
    },
    createAndApproveLoan({ adminId, clientId, compteId, montant, duree = 4, date = '2026-12-01' }) {
      const u = needUser(adminId, ['ADMIN']);
      return withEnterpriseLock(u.entreprise_id, async () => {
        const tp = db.types_pret[0];
        const s = simul(montant, tp.taux_mensuel, duree);
        const pid = `pr-${seq++}`;
        const echs = buildAmortization(montant, tp.taux_mensuel, duree, date).map(e => ({ ...e, pret_id: pid, entreprise_id: u.entreprise_id, statut: 'EN_ATTENTE' }));
        db.prets.push({
          id: pid, entreprise_id: u.entreprise_id, client_id: clientId, compte_id: compteId,
          numero_pret: `PR-TEST-${seq}`, montant: r2(montant), taux_interet_mensuel: tp.taux_mensuel,
          duree_mois: duree, montant_interet: s.int, montant_total: s.tot, mensualite: s.mens,
          frais_dossier: tp.frais, solde_restant: s.tot, statut: 'EN_COURS', date_debut: date, date_decaissement: date,
          created_by: adminId, approved_by: adminId,
        });
        db.echeances.push(...echs);
        return pid;
      });
    },
    payLoan({ userId, pretId, montant, date = '2026-12-11', todayRef = '2026-12-11', opUuid = null }) {
      const u = needUser(userId, ['ADMIN', 'AGENT', 'CAISSIER']);
      return withEnterpriseLock(u.entreprise_id, async () => {
        if (opUuid && db.idempotency_operations.some(x => x.entreprise_id === u.entreprise_id && x.client_op_uuid === opUuid)) {
          return { idempotent: true };
        }
        const p = db.prets.find(x => x.id === pretId && x.entreprise_id === u.entreprise_id);
        if (!p) throw new Error('Prêt introuvable');
        const prevPays = db.paiements_pret.filter(x => x.pret_id === p.id);
        const imp = computeImputation(montant, p, prevPays);
        const payId = `pay-${seq++}`;
        db.paiements_pret.push({
          id: payId, entreprise_id: u.entreprise_id, pret_id: p.id, date_paiement: date,
          montant: r2(montant), capital_rembourse: imp.capital_rembourse, interet_paye: imp.interet_paye, created_by: userId,
        });
        p.solde_restant = imp.nouveau_solde;
        const tp = r2(p.montant_total - p.solde_restant);
        let cum = 0;
        for (const e of db.echeances.filter(x => x.pret_id === p.id).sort((a, b) => a.numero_echeance - b.numero_echeance)) {
          cum = r2(cum + e.montant_echeance);
          if (e.statut !== 'PAYE' && cum <= tp + 0.004) { e.statut = 'PAYE'; e.date_paiement = date; }
        }
        const hasLate = db.echeances.some(x => x.pret_id === p.id && x.statut !== 'PAYE' && x.date_echeance < todayRef);
        p.statut = p.solde_restant <= 0 ? 'REMBOURSE' : (hasLate ? 'RETARD' : 'EN_COURS');
        if (opUuid) db.idempotency_operations.push({ entreprise_id: u.entreprise_id, user_id: userId, client_op_uuid: opUuid, op_type: 'PRET_PAIEMENT', server_ref: payId });
        return { ...imp, statut: p.statut };
      });
    },
  };
}

test('TEST 1, 2, 3 — Simple deposit/withdrawal, full balance withdrawal, and overdraft refusal', async () => {
  const eng = createIsolatedFinancialEngine();
  // TEST 1: Initial 0 -> +50 000 -> 50 000 -> -30 000 -> 20 000
  const cp1 = await eng.openAccount({ userId: 'u-a1', clientId: 'cl-a1', typeId: 1, depot: 0 });
  assert.equal(eng.db.comptes.find(c => c.id === cp1).solde, 0);
  await eng.depot({ userId: 'u-a1', compteId: cp1, montant: 50000 });
  assert.equal(eng.db.comptes.find(c => c.id === cp1).solde, 50000);
  await eng.retrait({ userId: 'u-a1', compteId: cp1, montant: 30000 });
  assert.equal(eng.db.comptes.find(c => c.id === cp1).solde, 20000);

  // TEST 3: Balance 20 000 -> withdraw 25 000 -> refused, balance unchanged
  await assert.rejects(() => eng.retrait({ userId: 'u-a1', compteId: cp1, montant: 25000 }), /Solde insuffisant/);
  assert.equal(eng.db.comptes.find(c => c.id === cp1).solde, 20000);

  // TEST 2: Balance 50 000 -> withdraw 50 000 -> 0
  const cp2 = await eng.openAccount({ userId: 'u-a1', clientId: 'cl-a1', typeId: 1, depot: 50000 });
  await eng.retrait({ userId: 'u-a1', compteId: cp2, montant: 50000 });
  assert.equal(eng.db.comptes.find(c => c.id === cp2).solde, 0);
});

test('TEST 4, 5, 6 — Double-click idempotency, concurrent agents serialization, and network interruption rollback', async () => {
  // TEST 4: Double click (50 000 - 10 000 submitted twice with same op_uuid -> 40 000)
  const eng4 = createIsolatedFinancialEngine();
  const cp4 = await eng4.openAccount({ userId: 'u-a1', clientId: 'cl-a1', typeId: 1, depot: 50000 });
  const sameUuid = '11111111-1111-4111-8111-111111111111';
  const [r1, r2Res] = await Promise.all([
    eng4.retrait({ userId: 'u-a1', compteId: cp4, montant: 10000, opUuid: sameUuid }),
    eng4.retrait({ userId: 'u-a1', compteId: cp4, montant: 10000, opUuid: sameUuid }),
  ]);
  assert.equal(eng4.db.comptes.find(c => c.id === cp4).solde, 40000);
  assert.equal(eng4.db.retraits.length, 1);
  assert.equal(r1.solde === 40000 || r2Res.idempotent === true, true);

  // TEST 5: Two concurrent agents withdrawing 30 000 each on 50 000 -> 1 succeeds, 1 rejected, final 20 000
  const eng5 = createIsolatedFinancialEngine();
  const cp5 = await eng5.openAccount({ userId: 'u-a1', clientId: 'cl-a1', typeId: 1, depot: 50000 });
  const concurrent = await Promise.allSettled([
    eng5.retrait({ userId: 'u-a1', compteId: cp5, montant: 30000, opUuid: '22222222-2222-4222-8222-222222222221' }),
    eng5.retrait({ userId: 'u-a2', compteId: cp5, montant: 30000, opUuid: '22222222-2222-4222-8222-222222222222' }),
  ]);
  assert.equal(concurrent.filter(x => x.status === 'fulfilled').length, 1);
  assert.equal(concurrent.filter(x => x.status === 'rejected').length, 1);
  assert.equal(eng5.db.comptes.find(c => c.id === cp5).solde, 20000);
  assert.equal(eng5.db.retraits.length, 1);

  // TEST 6: Network error rollback + retry with same op_uuid -> 0 partial tx, 0 double debit
  const eng6 = createIsolatedFinancialEngine();
  const cp6 = await eng6.openAccount({ userId: 'u-a1', clientId: 'cl-a1', typeId: 1, depot: 50000 });
  const retryUuid = '33333333-3333-4333-8333-333333333333';
  await assert.rejects(
    () => eng6.retrait({ userId: 'u-a1', compteId: cp6, montant: 15000, opUuid: retryUuid, simulateNetworkFailure: true }),
    /Interruption réseau/
  );
  // Aucune écriture partielle ni modification du solde après échec réseau
  assert.equal(eng6.db.comptes.find(c => c.id === cp6).solde, 50000);
  assert.equal(eng6.db.retraits.length, 0);
  assert.equal(eng6.db.transactions.filter(t => t.type_transaction === 'RETRAIT').length, 0);
  // Nouvelle tentative avec le même opUuid -> réussite unique -> solde 35 000
  await eng6.retrait({ userId: 'u-a1', compteId: cp6, montant: 15000, opUuid: retryUuid });
  await eng6.retrait({ userId: 'u-a1', compteId: cp6, montant: 15000, opUuid: retryUuid });
  assert.equal(eng6.db.comptes.find(c => c.id === cp6).solde, 35000);
  assert.equal(eng6.db.retraits.length, 1);
});

test('TEST 7 & TEST 8 — Multi-enterprise isolation and 100% report/ledger/cashbox/daily consistency', async () => {
  const eng = createIsolatedFinancialEngine();
  const cpB = await eng.openAccount({ userId: 'u-b1', clientId: 'cl-b1', typeId: 2, depot: 40000 });

  // TEST 7: Agent of Enterprise A cannot withdraw from Enterprise B account
  await assert.rejects(
    () => eng.retrait({ userId: 'u-a1', compteId: cpB, montant: 5000 }),
    /Compte introuvable/
  );
  assert.equal(eng.db.comptes.find(c => c.id === cpB).solde, 40000);

  // TEST 8: Multiple deposits & withdrawals on Enterprise A -> reports, ledger, caisse, daily totals consistent
  const cpA = await eng.openAccount({ userId: 'u-a1', clientId: 'cl-a1', typeId: 1, depot: 10000, date: '2026-12-10' });
  await eng.depot({ userId: 'u-a1', compteId: cpA, montant: 25000, date: '2026-12-11', desc: 'Versement 1' });
  await eng.retrait({ userId: 'u-a2', compteId: cpA, montant: 12000, date: '2026-12-11', desc: 'Retrait 1' });
  await eng.depot({ userId: 'u-a1', compteId: cpA, montant: 5000, date: '2026-12-11', desc: 'Versement 2' });
  await eng.retrait({ userId: 'u-a2', compteId: cpA, montant: 3000, date: '2026-12-11', desc: 'Retrait 2' });

  const dbA = {
    entreprise: eng.db.entreprises[0],
    clients: eng.db.clients.filter(x => x.entreprise_id === 'ent-a'),
    comptes: eng.db.comptes.filter(x => x.entreprise_id === 'ent-a'),
    depots: eng.db.depots.filter(x => x.entreprise_id === 'ent-a'),
    retraits: eng.db.retraits.filter(x => x.entreprise_id === 'ent-a'),
    transactions: eng.db.transactions.filter(x => x.entreprise_id === 'ent-a'),
    prets: [],
    echeances: [],
    paiements_pret: [],
    users: eng.db.users.filter(x => x.entreprise_id === 'ent-a'),
  };

  assert.equal(dbA.comptes[0].solde, 25000);
  const stats = computeGlobalStats(dbA, '2026-12-11');
  assert.equal(stats.solde_total, 25000);
  assert.equal(stats.depots_jour, 30000);
  assert.equal(stats.retraits_jour, 15000);
  assert.equal(stats.caisse, 25000);

  const cashDay = getCashMovements(dbA, '2026-12-11', '2026-12-11');
  assert.equal(cashDay.soldeInitial, 10000);
  assert.equal(cashDay.depSum, 30000);
  assert.equal(cashDay.retSum, 15000);
  assert.equal(cashDay.soldeFinal, 25000);

  const audit = auditFinancialAnomalies(dbA);
  assert.equal(audit.count, 0);
  assert.equal(audit.reconciliation.conformes, 1);
  assert.equal(audit.reconciliation.ecarts, 0);
});

test('TEST 9 — Partial, full, late, and early loan repayments update principal, interest, and status accurately', async () => {
  const eng = createIsolatedFinancialEngine();
  const cp = await eng.openAccount({ userId: 'u-a1', clientId: 'cl-a1', typeId: 1, depot: 100000, date: '2026-10-01' });
  // Prêt 10 000 HTG à 2%/mois sur 4 mois => intérêt = 800, total = 10 800, mensualité = 2 700
  const pid = await eng.createAndApproveLoan({ adminId: 'u-adm-a', clientId: 'cl-a1', compteId: cp, montant: 10000, duree: 4, date: '2026-10-01' });
  const pret = () => eng.db.prets.find(x => x.id === pid);
  assert.equal(pret().solde_restant, 10800);

  // 1) Paiement partiel (500) -> 500 d'intérêt, 0 capital, reste 10 300
  const p1 = await eng.payLoan({ userId: 'u-a1', pretId: pid, montant: 500, date: '2026-11-01', todayRef: '2026-11-01' });
  assert.equal(p1.interet_paye, 500);
  assert.equal(p1.capital_rembourse, 0);
  assert.equal(pret().solde_restant, 10300);

  // 2) Paiement en retard après échéance 2026-11-01 passée (au 2026-12-05) -> 300 intérêt restant + 1 900 capital -> statut RETARD car échéance du 2026-12-01 non soldée
  const p2 = await eng.payLoan({ userId: 'u-a1', pretId: pid, montant: 2200, date: '2026-12-05', todayRef: '2026-12-05' });
  assert.equal(p2.interet_paye, 300);
  assert.equal(p2.capital_rembourse, 1900);
  assert.equal(pret().solde_restant, 8100);
  assert.equal(pret().statut, 'RETARD');

  // 3) Remboursement anticipé complet du solde restant (8 100) -> 0 intérêt restant + 8 100 capital -> statut REMBOURSE
  const p3 = await eng.payLoan({ userId: 'u-a1', pretId: pid, montant: 8100, date: '2026-12-05', todayRef: '2026-12-05' });
  assert.equal(p3.interet_paye, 0);
  assert.equal(p3.capital_rembourse, 8100);
  assert.equal(pret().solde_restant, 0);
  assert.equal(pret().statut, 'REMBOURSE');

  // Somme des paiements = capital + intérêt exact
  const pays = eng.db.paiements_pret.filter(x => x.pret_id === pid);
  assert.equal(r2(pays.reduce((s, x) => s + x.interet_paye, 0)), 800);
  assert.equal(r2(pays.reduce((s, x) => s + x.capital_rembourse, 0)), 10000);
});

test('TEST 10 — AYIFIN_FINANCIAL_INTEGRITY_FIX.sql is strictly non-destructive, fixes trg_comptes_guard, and reconciliation + 24h notices behave accurately', () => {
  const sqlRaw = fs.readFileSync(path.resolve('AYIFIN_FINANCIAL_INTEGRITY_FIX.sql'), 'utf8');
  const sqlCode = sqlRaw
    .split('\n')
    .filter(line => !line.trim().startsWith('--'))
    .join('\n')
    .toLowerCase();

  for (const forbidden of [
    /\bdrop\s+table\b/,
    /\bdrop\s+column\b/,
    /\bdrop\s+schema\b/,
    /\btruncate\b/,
    /\bdelete\s+from\b/,
    /service_role/,
  ]) {
    assert.equal(forbidden.test(sqlCode), false, `Instruction SQL destructive interdite détectée : ${forbidden}`);
  }

  // Vérifier les mécanismes critiques de correction et de sécurité
  assert.match(sqlCode, /ayifin\.allow_balance_update/);
  assert.match(sqlCode, /current_user not in \('authenticated', 'anon'\)/);
  assert.match(sqlCode, /pg_advisory_xact_lock/);
  assert.match(sqlCode, /idempotency_operations/);
  assert.match(sqlCode, /fin_reconcile_accounts/);
  assert.match(sqlCode, /fin_audit_anomalies/);
  assert.match(sqlCode, /fin_apply_validated_adjustment/);
  assert.match(sqlCode, /fin_publish_24h_incident_notice/);

  // Vérifier tous les états de rapprochement (CONFORME, ECART_DETECTE, VERIFICATION_NECESSAIRE, DONNEES_INSUFFISANTES)
  const recon = reconcileInstitution({
    entreprise: { id: 'e1', nom: 'Test' },
    clients: [{ id: 'c1', nom_complet: 'Client Un' }],
    comptes: [
      { id: 'a1', entreprise_id: 'e1', client_id: 'c1', numero_compte_interne: 'C-01', statut: 'ACTIF', solde: 20000 },
      { id: 'a2', entreprise_id: 'e1', client_id: 'c1', numero_compte_interne: 'C-02', statut: 'ACTIF', solde: 50000 },
      { id: 'a3', entreprise_id: 'e1', client_id: 'c1', numero_compte_interne: 'C-03', statut: 'FERME', solde: 500 },
      { id: 'a4', entreprise_id: 'e1', client_id: 'c1', numero_compte_interne: 'C-04', statut: 'ACTIF', solde: 1200 },
    ],
    depots: [
      { id: 'd1', compte_id: 'a1', montant: 50000 },
      { id: 'd2', compte_id: 'a2', montant: 50000 },
      { id: 'd3', compte_id: 'a3', montant: 500 },
    ],
    retraits: [
      { id: 'r1', compte_id: 'a1', montant: 30000 },
      { id: 'r2', compte_id: 'a2', montant: 30000 }, // bug historique: retrait non déduit du solde a2!
    ],
    transactions: [
      { id: 't1', compte_id: 'a1', type_transaction: 'DEPOT', montant: 50000 },
      { id: 't2', compte_id: 'a1', type_transaction: 'RETRAIT', montant: -30000 },
      { id: 't3', compte_id: 'a2', type_transaction: 'DEPOT', montant: 50000 },
      { id: 't4', compte_id: 'a2', type_transaction: 'RETRAIT', montant: -30000 },
      { id: 't5', compte_id: 'a3', type_transaction: 'DEPOT', montant: 500 },
    ],
  });
  assert.equal(recon.comptes.find(x => x.compte_id === 'a1').statut_rapprochement, RECON_STATUS.CONFORME);
  const a2 = recon.comptes.find(x => x.compte_id === 'a2');
  assert.equal(a2.statut_rapprochement, RECON_STATUS.ECART_DETECTE);
  assert.equal(a2.ecart, 30000);
  assert.equal(a2.solde_attendu_mouvements, 20000);
  assert.equal(recon.comptes.find(x => x.compte_id === 'a3').statut_rapprochement, RECON_STATUS.VERIFICATION_NECESSAIRE);
  assert.equal(recon.comptes.find(x => x.compte_id === 'a4').statut_rapprochement, RECON_STATUS.DONNEES_INSUFFISANTES);

  // Vérifier le calcul du solde effectif hors ligne avec opérations en attente
  assert.equal(
    computeEffectiveAvailableBalance(
      { id: 'a1', solde: 20000 },
      [
        { status: 'PENDING', type: 'RETRAIT', payload: { p_compte: 'a1', p_montant: 15000 } },
        { status: 'PENDING', type: 'DEPOT', payload: { p_compte: 'a1', p_montant: 2000 } },
      ]
    ),
    7000
  );

  // Vérifier l'avis officiel 24h (visible pour ADMIN et AGENT, masqué pour CAISSIER ou après expiration serveur)
  const notices = {
    server_now: '2026-12-11T12:00:00Z',
    announcements: [{
      id: 'ann-24h',
      titre: OFFICIAL_24H_INCIDENT_NOTICE.titre,
      contenu: OFFICIAL_24H_INCIDENT_NOTICE.contenu,
      type_message: 'ALERTE',
      is_important: true,
      target_roles: ['ADMIN', 'AGENT'],
      created_at: '2026-12-11T10:00:00Z',
      expires_at: '2026-12-12T10:00:00Z',
    }],
  };
  assert.match(renderTenantNoticesBanner(notices, 'ADMIN'), /ANNONCE IMPORTANTE/);
  assert.match(renderTenantNoticesBanner(notices, 'AGENT'), /CORRECTION D&#39;UN INCIDENT FINANCIER/);
  assert.equal(renderTenantNoticesBanner(notices, 'CAISSIER'), '');
  assert.equal(
    renderTenantNoticesBanner({ ...notices, server_now: '2026-12-12T10:00:01Z' }, 'ADMIN'),
    ''
  );
});



