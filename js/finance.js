// Pure financial & permission engine for AYIFIN 8.0 (zero DOM dependency — testable in Node & browser)

export const r2 = n => Math.round((+n + Number.EPSILON) * 100) / 100;

export const SYM = { HTG: 'G', USD: '$', EUR: '€' };

export const ROLES = ['SUPERADMIN', 'ADMIN', 'AGENT', 'CAISSIER'];
export const T3 = ['ADMIN', 'AGENT', 'CAISSIER'];
export const ROLE_LBL = {
  SUPERADMIN: 'Super Admin',
  ADMIN: 'Administrateur',
  AGENT: 'Agent de crédit',
  CAISSIER: 'Caissier',
};

// Unified Role Matrix aligned with PostgreSQL RLS + v8 migrations
export const PERMS = {
  'client.create': ['ADMIN', 'AGENT', 'CAISSIER'], // Requires migration 001 for CAISSIER RLS alignment
  'client.update': ['ADMIN', 'AGENT', 'CAISSIER'],
  'client.delete': ['ADMIN'],
  'compte.open': ['ADMIN', 'AGENT', 'CAISSIER'],
  'compte.close': ['ADMIN', 'AGENT'],
  'compte.status': ['ADMIN'],
  'op.depot': ['ADMIN', 'AGENT', 'CAISSIER'],
  'op.retrait': ['ADMIN', 'AGENT', 'CAISSIER'],
  'pret.create': ['ADMIN', 'AGENT'],
  'pret.approve': ['ADMIN'],
  'pret.reject': ['ADMIN'],
  'pret.pay': ['ADMIN', 'AGENT', 'CAISSIER'],
  'garantie.write': ['ADMIN', 'AGENT'],
  'rapport.view': ['ADMIN', 'AGENT', 'CAISSIER'],
  'rapport.caisse_cloture': ['ADMIN', 'AGENT', 'CAISSIER'],
  'settings.company': ['ADMIN'],
  'settings.products': ['ADMIN'],
  'users.manage': ['SUPERADMIN', 'ADMIN'],
  'journal.view': ['SUPERADMIN', 'ADMIN'],
  'sa.manage': ['SUPERADMIN'],
};

export function hasPermission(role, perm) {
  const allowed = PERMS[perm];
  return Array.isArray(allowed) ? allowed.includes(role) : false;
}

// Preserved AYIFIN simple monthly interest formula
export function simul(capital, tauxMensuelPct, dureeMois) {
  const c = +capital || 0;
  const tm = +tauxMensuelPct || 0;
  const d = Math.max(1, parseInt(dureeMois, 10) || 1);
  const int = r2((c * tm) / 100 * d);
  const tot = r2(c + int);
  const mens = r2(tot / d);
  return { int, tot, mens };
}

// Mirrors rpc_creer_pret schedule generation including final installment rounding
export function buildAmortization(capital, tauxMensuelPct, dureeMois, startDateIso) {
  const c = r2(+capital || 0);
  const d = Math.max(1, parseInt(dureeMois, 10) || 1);
  const { int, tot } = simul(c, tauxMensuelPct, d);
  const rows = [];
  let sc = 0;
  let si = 0;
  let cum = 0;
  const base = new Date((startDateIso || new Date().toISOString().slice(0, 10)) + 'T12:00:00Z');
  for (let i = 1; i <= d; i++) {
    const capI = i === d ? r2(c - sc) : r2(c / d);
    const intI = i === d ? r2(int - si) : r2(int / d);
    sc = r2(sc + capI);
    si = r2(si + intI);
    const mi = r2(capI + intI);
    cum = r2(cum + mi);
    const dt = new Date(base);
    dt.setUTCMonth(dt.getUTCMonth() + i);
    rows.push({
      numero_echeance: i,
      date_echeance: dt.toISOString().slice(0, 10),
      capital: capI,
      interet: intI,
      montant_echeance: mi,
      solde_restant: r2(Math.max(0, tot - cum)),
    });
  }
  return rows;
}

// Mirrors rpc_payer_pret: interest paid first, then capital; rejects overpayment
export function computeImputation(montant, pret, existingPayments = []) {
  const m = r2(+montant || 0);
  if (m <= 0) throw new Error('Montant invalide');
  if (!['EN_COURS', 'RETARD'].includes(pret.statut)) {
    throw new Error(`Ce prêt n'accepte pas de paiement (statut ${pret.statut})`);
  }
  if (m > r2(pret.solde_restant)) {
    throw new Error(`Le montant dépasse le solde restant (${pret.solde_restant})`);
  }
  const ipaid = r2(existingPayments.reduce((s, p) => s + (+p.interet_paye || 0), 0));
  const cpaid = r2(existingPayments.reduce((s, p) => s + (+p.capital_rembourse || 0), 0));
  const ir = Math.max(0, r2((+pret.montant_interet || 0) - ipaid));
  const cr = Math.max(0, r2((+pret.montant || 0) - cpaid));
  const interet_paye = r2(Math.min(m, ir));
  const capital_rembourse = r2(Math.min(r2(m - interet_paye), cr));
  const nouveau_solde = r2(Math.max(0, (+pret.solde_restant || 0) - m));
  return { interet_paye, capital_rembourse, nouveau_solde };
}

// Mirrors SQL _caisse(p_e)
export function computeCaisse(depots = [], retraits = [], prets = [], paiements = []) {
  const sum = (arr, k) => r2(arr.reduce((s, x) => s + (+x[k] || 0), 0));
  const dep = sum(depots, 'montant');
  const ret = sum(retraits, 'montant');
  const decs = prets.filter(p => ['EN_COURS', 'RETARD', 'REMBOURSE'].includes(p.statut));
  const decaisse = r2(decs.reduce((s, p) => s + (+p.montant || 0) - (+p.frais_dossier || 0), 0));
  const rem = sum(paiements, 'montant');
  return r2(dep - ret - decaisse + rem);
}

export function daysBetween(d1Iso, d2Iso) {
  const a = new Date(String(d1Iso).slice(0, 10) + 'T12:00:00Z');
  const b = new Date(String(d2Iso).slice(0, 10) + 'T12:00:00Z');
  return Math.floor((b - a) / 86400000);
}

// Calculates PAR (>0, 30, 60, 90 days) without double-counting loan remaining principal
export function computePAR(prets = [], echeances = [], refDateIso) {
  const td = refDateIso || new Date().toISOString().slice(0, 10);
  const activeLoans = prets.filter(p => ['EN_COURS', 'RETARD'].includes(p.statut));
  const encoursTotal = r2(activeLoans.reduce((s, p) => s + (+p.solde_restant || 0), 0));
  const maxLateByLoan = new Map();

  for (const e of echeances) {
    if (e.statut === 'PAYE') continue;
    if (!e.date_echeance || e.date_echeance >= td) continue;
    const d = daysBetween(e.date_echeance, td);
    if (d > 0) {
      const prev = maxLateByLoan.get(e.pret_id) || 0;
      if (d > prev) maxLateByLoan.set(e.pret_id, d);
    }
  }

  let par1 = 0, par30 = 0, par60 = 0, par90 = 0;
  for (const p of activeLoans) {
    const maxD = maxLateByLoan.get(p.id) || (p.statut === 'RETARD' ? 1 : 0);
    const rem = +p.solde_restant || 0;
    if (maxD >= 1) par1 = r2(par1 + rem);
    if (maxD >= 30) par30 = r2(par30 + rem);
    if (maxD >= 60) par60 = r2(par60 + rem);
    if (maxD >= 90) par90 = r2(par90 + rem);
  }

  const pct = v => (encoursTotal > 0 ? r2((v / encoursTotal) * 100) : 0);
  return {
    encoursTotal,
    par1, par30, par60, par90,
    pct1: pct(par1), pct30: pct(par30), pct60: pct(par60), pct90: pct(par90),
  };
}

export function inPeriod(dateStr, startIso, endIso) {
  if (!dateStr) return false;
  const d = String(dateStr).slice(0, 10);
  if (startIso && d < startIso) return false;
  if (endIso && d > endIso) return false;
  return true;
}

export function computeGlobalStats(db, refDateIso, startIso = '', endIso = '') {
  const td = refDateIso || new Date().toISOString().slice(0, 10);
  const {
    clients = [],
    comptes = [],
    depots = [],
    retraits = [],
    transactions = [],
    prets = [],
    echeances = [],
    paiements_pret = [],
    users = [],
  } = db;

  const sum = (arr, k) => r2(arr.reduce((s, x) => s + (+x[k] || 0), 0));
  const useFilter = Boolean(startIso || endIso);

  const fDep = useFilter ? depots.filter(x => inPeriod(x.date_operation || x.created_at, startIso, endIso)) : depots;
  const fRet = useFilter ? retraits.filter(x => inPeriod(x.date_operation || x.created_at, startIso, endIso)) : retraits;
  const fPays = useFilter ? paiements_pret.filter(x => inPeriod(x.date_paiement || x.created_at, startIso, endIso)) : paiements_pret;
  const fPretsDec = prets.filter(p => ['EN_COURS', 'RETARD', 'REMBOURSE'].includes(p.statut));
  const fPretsPeriod = useFilter
    ? fPretsDec.filter(p => inPeriod(p.date_decaissement || p.date_debut || p.created_at, startIso, endIso))
    : fPretsDec;

  const actifs = prets.filter(p => ['EN_COURS', 'RETARD'].includes(p.statut));
  const rembourses = prets.filter(p => p.statut === 'REMBOURSE');
  const demandes = prets.filter(p => p.statut === 'DEMANDE');

  const depToday = sum(depots.filter(d => String(d.date_operation || d.created_at || '').slice(0, 10) === td), 'montant');
  const retToday = sum(retraits.filter(d => String(d.date_operation || d.created_at || '').slice(0, 10) === td), 'montant');

  const decaissePeriod = r2(fPretsPeriod.reduce((s, p) => s + (+p.montant || 0) - (+p.frais_dossier || 0), 0));
  const fraisCompte = r2(
    transactions
      .filter(x => x.type_transaction === 'FRAIS' && (!useFilter || inPeriod(x.date_transaction, startIso, endIso)))
      .reduce((s, x) => s - (+x.montant || 0), 0)
  );
  const fraisDossier = sum(fPretsPeriod, 'frais_dossier');

  const echsToday = echeances.filter(e => ['EN_ATTENTE', 'RETARD'].includes(e.statut) && e.date_echeance === td);
  const echsLate = echeances.filter(e => ['EN_ATTENTE', 'RETARD'].includes(e.statut) && e.date_echeance < td);
  const parInfo = computePAR(prets, echeances, td);
  const capitalRestant = r2(
    actifs.reduce((s, p) => {
      const paidCap = paiements_pret
        .filter(x => x.pret_id === p.id)
        .reduce((a, x) => a + (+x.capital_rembourse || 0), 0);
      return s + Math.max(0, (+p.montant || 0) - paidCap);
    }, 0)
  );

  return {
    clients: clients.length,
    comptes: comptes.length,
    comptes_actifs: comptes.filter(c => c.statut === 'ACTIF').length,
    solde_total: sum(comptes, 'solde'),
    depots_jour: depToday,
    retraits_jour: retToday,
    depots_total: sum(fDep, 'montant'),
    retraits_total: sum(fRet, 'montant'),
    caisse: computeCaisse(depots, retraits, prets, paiements_pret),
    prets_actifs: actifs.length,
    prets_rembourses: rembourses.length,
    demandes: demandes.length,
    decaissements_total: decaissePeriod,
    encours_prets: parInfo.encoursTotal,
    capital_restant: capitalRestant,
    remboursements_total: sum(fPays, 'montant'),
    interets_gagnes: sum(fPays, 'interet_paye'),
    frais_percus: r2(fraisCompte + fraisDossier),
    echeances_jour: echsToday.length,
    alertes: echsLate.length,
    par: parInfo.pct1,
    parInfo,
    users_actifs: users.filter(u => u.actif).length,
  };
}
