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

