import test from 'node:test';
import assert from 'node:assert/strict';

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
    { statut: 'EN_COURS', montant: 4000, frais_dossier: 200 }, // disbursed 3800
    { statut: 'DEMANDE', montant: 2000, frais_dossier: 100 },  // ignored
  ];
  const paiements = [{ montant: 500 }];
  // 8000 - 1000 - 3800 + 500 = 3700
  assert.equal(computeCaisse(depots, retraits, prets, paiements), 3700);
});

test('computePAR evaluates PAR 1/30/60/90 without double-counting loans with multiple late installments', () => {
  const prets = [
    { id: 'L1', statut: 'RETARD', solde_restant: 600 },
    { id: 'L2', statut: 'EN_COURS', solde_restant: 400 },
  ];
  const echeances = [
    { pret_id: 'L1', statut: 'RETARD', date_echeance: '2026-01-01' }, // 95 days late
    { pret_id: 'L1', statut: 'RETARD', date_echeance: '2026-02-01' }, // 64 days late
    { pret_id: 'L2', statut: 'EN_ATTENTE', date_echeance: '2026-05-01' }, // future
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

test('Role permissions enforce 4-role separation cleanly', () => {
  assert.equal(hasPermission('ADMIN', 'pret.approve'), true);
  assert.equal(hasPermission('AGENT', 'pret.approve'), false);
  assert.equal(hasPermission('CAISSIER', 'pret.approve'), false);
  assert.equal(hasPermission('CAISSIER', 'client.create'), true);
  assert.equal(hasPermission('CAISSIER', 'client.delete'), false);
  assert.equal(hasPermission('SUPERADMIN', 'sa.manage'), true);
  assert.equal(hasPermission('ADMIN', 'sa.manage'), false);
});

test('Sync engine strictly separates offline-allowed ops and server-only sensitive ops', () => {
  for (const sensitive of ['PRET_APPROVE', 'PRET_REJECT', 'COMPTE_CLOSE', 'USER_MANAGE', 'CLOTURE_CAISSE']) {
    assert.equal(SERVER_ONLY_OPS.has(sensitive), true);
    assert.equal(OFFLINE_ALLOWED_OPS.has(sensitive), false);
  }
  assert.equal(OFFLINE_ALLOWED_OPS.has('DEPOT'), true);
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
