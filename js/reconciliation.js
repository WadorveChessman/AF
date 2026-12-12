// Moteur pur de rapprochement comptable, audit d'anomalies et notice officielle 24h (sans dépendance DOM)
import { computeCaisse, r2 } from './finance.js';

export const RECON_STATUS = {
  CONFORME: 'CONFORME',
  ECART_DETECTE: 'ECART_DETECTE',
  VERIFICATION_NECESSAIRE: 'VERIFICATION_NECESSAIRE',
  DONNEES_INSUFFISANTES: 'DONNEES_INSUFFISANTES',
};

export const RECON_LABELS = {
  CONFORME: 'Conforme',
  ECART_DETECTE: 'Écart détecté',
  VERIFICATION_NECESSAIRE: 'Vérification nécessaire',
  DONNEES_INSUFFISANTES: 'Données insuffisantes',
};

export const OFFICIAL_24H_INCIDENT_NOTICE = {
  titre: "AVIS IMPORTANT — CORRECTION D'UN INCIDENT FINANCIER",
  contenu: [
    'Chers partenaires,',
    '',
    "Nous vous informons qu'un dysfonctionnement technique affectant la mise à jour du solde des comptes clients après certaines opérations de retrait a été identifié et corrigé par notre équipe technique.",
    '',
    'Une mise à jour corrective a été apportée afin de renforcer la fiabilité du traitement des retraits et la cohérence des soldes des comptes.',
    '',
    "Nous vous invitons à vérifier les soldes et les opérations récentes de vos clients et à signaler à l'administration toute différence constatée.",
    '',
    "La sécurité des données, l'exactitude des opérations financières et la confiance de nos institutions partenaires constituent nos priorités.",
    '',
    'Nous vous remercions de votre compréhension et de votre confiance.',
    '',
    'L’administration AYIFIN – Ayiti Finans',
  ].join('\n'),
  target_roles: ['ADMIN', 'AGENT'],
};

export function computePendingAccountDelta(compteId, outbox = []) {
  let pendingDepots = 0;
  let pendingRetraits = 0;
  for (const op of outbox || []) {
    if (!op || op.status === 'CONFIRMED') continue;
    if (op.payload?.p_compte !== compteId) continue;
    const amt = r2(+op.payload?.p_montant || 0);
    if (amt <= 0) continue;
    if (op.type === 'DEPOT') pendingDepots = r2(pendingDepots + amt);
    if (op.type === 'RETRAIT') pendingRetraits = r2(pendingRetraits + amt);
  }
  return {
    pendingDepots,
    pendingRetraits,
    netPending: r2(pendingDepots - pendingRetraits),
  };
}

export function computeEffectiveAvailableBalance(compte, outbox = []) {
  if (!compte) return 0;
  const { netPending } = computePendingAccountDelta(compte.id, outbox);
  return r2((+compte.solde || 0) + netPending);
}

export function reconcileAccount(compte, depots = [], retraits = [], transactions = [], outbox = [], clientName = '', entName = '') {
  const accDeps = depots.filter(d => d.compte_id === compte.id);
  const accRets = retraits.filter(r => r.compte_id === compte.id);
  const accTrx = transactions.filter(t => t.compte_id === compte.id);

  const totalDepots = r2(accDeps.reduce((s, d) => s + (+d.montant || 0), 0));
  const totalRetraits = r2(accRets.reduce((s, r) => s + (+r.montant || 0), 0));
  const totalFrais = r2(
    accTrx.filter(t => t.type_transaction === 'FRAIS').reduce((s, t) => s + (+t.montant || 0), 0)
  );
  const totalAjustements = r2(
    accTrx
      .filter(t => !['DEPOT', 'RETRAIT', 'FRAIS'].includes(t.type_transaction))
      .reduce((s, t) => s + (+t.montant || 0), 0)
  );
  const soldeTransactions = r2(accTrx.reduce((s, t) => s + (+t.montant || 0), 0));
  const soldeAttenduMouvements = r2(totalDepots - totalRetraits + totalFrais + totalAjustements);
  const soldeEnregistre = r2(+compte.solde || 0);
  const ecart = r2(soldeEnregistre - soldeAttenduMouvements);
  const opsExaminees = accDeps.length + accRets.length + accTrx.length;
  const { pendingDepots, pendingRetraits } = computePendingAccountDelta(compte.id, outbox);

  const reasons = [];
  let statutRapprochement = RECON_STATUS.CONFORME;

  if (opsExaminees === 0 && soldeEnregistre !== 0) {
    statutRapprochement = RECON_STATUS.DONNEES_INSUFFISANTES;
    reasons.push('Solde enregistré sans aucun mouvement ou écriture correspondante dans le grand livre.');
  } else if (ecart !== 0) {
    statutRapprochement = RECON_STATUS.ECART_DETECTE;
    reasons.push(
      `Écart de ${ecart} entre le solde enregistré (${soldeEnregistre}) et le solde recalculé (${soldeAttenduMouvements}).`
    );
  } else {
    if (soldeAttenduMouvements !== soldeTransactions) {
      statutRapprochement = RECON_STATUS.VERIFICATION_NECESSAIRE;
      reasons.push(
        `Divergence entre mouvements (${soldeAttenduMouvements}) et somme des transactions (${soldeTransactions}).`
      );
    }
    if (soldeEnregistre < 0) {
      statutRapprochement = RECON_STATUS.VERIFICATION_NECESSAIRE;
      reasons.push(`Solde négatif (${soldeEnregistre}) nécessitant une régularisation.`);
    }
    if (compte.statut === 'FERME' && soldeEnregistre !== 0) {
      statutRapprochement = RECON_STATUS.VERIFICATION_NECESSAIRE;
      reasons.push(`Compte clôturé affichant encore un solde de ${soldeEnregistre}.`);
    }
  }

  return {
    compte_id: compte.id,
    entreprise_id: compte.entreprise_id,
    entreprise_nom: entName || '',
    client_id: compte.client_id,
    client_nom: clientName || '',
    numero_compte_interne: compte.numero_compte_interne || '',
    statut_compte: compte.statut,
    solde_enregistre: soldeEnregistre,
    total_depots: totalDepots,
    total_retraits: totalRetraits,
    total_frais: totalFrais,
    total_ajustements: totalAjustements,
    solde_transactions: soldeTransactions,
    solde_attendu_mouvements: soldeAttenduMouvements,
    ecart,
    pending_depots: pendingDepots,
    pending_retraits: pendingRetraits,
    ops_examinees: opsExaminees,
    statut_rapprochement: statutRapprochement,
    reasons,
  };
}

export function reconcileInstitution(db, outbox = []) {
  const comptes = db?.comptes || [];
  const depots = db?.depots || [];
  const retraits = db?.retraits || [];
  const transactions = db?.transactions || [];
  const clients = db?.clients || [];
  const clientMap = new Map(clients.map(c => [c.id, c.nom_complet || '']));

  const rows = comptes.map(cp =>
    reconcileAccount(
      cp,
      depots,
      retraits,
      transactions,
      outbox,
      clientMap.get(cp.client_id) || '?',
      db?.entreprise?.nom || ''
    )
  );

  rows.sort((a, b) => Math.abs(b.ecart) - Math.abs(a.ecart) || a.numero_compte_interne.localeCompare(b.numero_compte_interne));

  return {
    checked_at: new Date().toISOString(),
    total_comptes: rows.length,
    conformes: rows.filter(r => r.statut_rapprochement === RECON_STATUS.CONFORME).length,
    ecarts: rows.filter(r => r.statut_rapprochement === RECON_STATUS.ECART_DETECTE).length,
    verifications: rows.filter(r => r.statut_rapprochement === RECON_STATUS.VERIFICATION_NECESSAIRE).length,
    insuffisants: rows.filter(r => r.statut_rapprochement === RECON_STATUS.DONNEES_INSUFFISANTES).length,
    total_ecart_absolu: r2(rows.reduce((s, r) => s + Math.abs(r.ecart || 0), 0)),
    comptes: rows,
  };
}

export function auditFinancialAnomalies(db, outbox = []) {
  const anomalies = [];
  const recon = reconcileInstitution(db, outbox);
  const comptesById = new Map((db?.comptes || []).map(c => [c.id, c]));
  const prets = db?.prets || [];
  const paiements = db?.paiements_pret || [];
  const depots = db?.depots || [];
  const retraits = db?.retraits || [];
  const transactions = db?.transactions || [];

  for (const r of recon.comptes) {
    if (r.statut_rapprochement === RECON_STATUS.ECART_DETECTE) {
      anomalies.push({
        categorie: r.ecart > 0 ? 'RETRAIT_NON_DEDUIT_OU_ECART' : 'ECART_SOLDE',
        severite: 'CRITIQUE',
        ref_id: r.compte_id,
        reference: r.numero_compte_interne,
        montant_ecart: r.ecart,
        message: `${r.numero_compte_interne} (${r.client_nom}) : solde ${r.solde_enregistre}, attendu ${r.solde_attendu_mouvements} (écart ${r.ecart}).`,
      });
    } else if (r.statut_rapprochement !== RECON_STATUS.CONFORME) {
      anomalies.push({
        categorie: r.statut_rapprochement,
        severite: 'ELEVE',
        ref_id: r.compte_id,
        reference: r.numero_compte_interne,
        montant_ecart: r.ecart,
        message: `${r.numero_compte_interne} (${r.client_nom}) : ${r.reasons.join(' ')}`,
      });
    }
  }

  for (const d of depots) {
    const cp = comptesById.get(d.compte_id);
    if (!cp) {
      anomalies.push({
        categorie: 'ECRITURE_ORPHELINE',
        severite: 'ELEVE',
        ref_id: d.id,
        reference: d.compte_id,
        montant_ecart: r2(d.montant),
        message: `Dépôt orphelin (${r2(d.montant)}) rattaché à un compte absent.`,
      });
    } else if (d.entreprise_id && cp.entreprise_id && d.entreprise_id !== cp.entreprise_id) {
      anomalies.push({
        categorie: 'ISOLATION_ENTREPRISE',
        severite: 'CRITIQUE',
        ref_id: d.id,
        reference: cp.numero_compte_interne,
        montant_ecart: r2(d.montant),
        message: `Dépôt ${d.id} sur une entreprise différente de celle du compte ${cp.numero_compte_interne}.`,
      });
    }
  }

  for (const rt of retraits) {
    const cp = comptesById.get(rt.compte_id);
    if (!cp) {
      anomalies.push({
        categorie: 'ECRITURE_ORPHELINE',
        severite: 'ELEVE',
        ref_id: rt.id,
        reference: rt.compte_id,
        montant_ecart: r2(rt.montant),
        message: `Retrait orphelin (${r2(rt.montant)}) rattaché à un compte absent.`,
      });
    } else if (rt.entreprise_id && cp.entreprise_id && rt.entreprise_id !== cp.entreprise_id) {
      anomalies.push({
        categorie: 'ISOLATION_ENTREPRISE',
        severite: 'CRITIQUE',
        ref_id: rt.id,
        reference: cp.numero_compte_interne,
        montant_ecart: r2(rt.montant),
        message: `Retrait ${rt.id} sur une entreprise différente de celle du compte ${cp.numero_compte_interne}.`,
      });
    }
  }

  for (const p of prets) {
    if (!['EN_COURS', 'RETARD', 'REMBOURSE'].includes(p.statut)) continue;
    const paid = r2(paiements.filter(x => x.pret_id === p.id).reduce((s, x) => s + (+x.montant || 0), 0));
    const expectedRem = r2(Math.max(0, (+p.montant_total || 0) - paid));
    const diff = r2((+p.solde_restant || 0) - expectedRem);
    if (Math.abs(diff) > 0.02 || (p.statut === 'REMBOURSE' && (+p.solde_restant || 0) > 0)) {
      anomalies.push({
        categorie: 'INCOHERENCE_PRET',
        severite: 'ELEVE',
        ref_id: p.id,
        reference: p.numero_pret,
        montant_ecart: diff,
        message: `Prêt ${p.numero_pret} : solde restant enregistré (${r2(p.solde_restant)}) ≠ attendu (${expectedRem}).`,
      });
    }
  }

  // Doublons potentiels dans transactions (< 60s sur même compte, type et montant)
  const seen = new Map();
  for (const t of transactions) {
    if (!t.compte_id || !t.created_at) continue;
    const k = `${t.compte_id}|${t.type_transaction}|${r2(t.montant)}`;
    const prev = seen.get(k);
    if (prev) {
      const dt = Math.abs(new Date(t.created_at).getTime() - new Date(prev.created_at).getTime());
      if (!Number.isNaN(dt) && dt <= 60000) {
        const cp = comptesById.get(t.compte_id);
        anomalies.push({
          categorie: 'DOUBLON_POTENTIEL',
          severite: 'MOYEN',
          ref_id: t.compte_id,
          reference: cp?.numero_compte_interne || t.compte_id,
          montant_ecart: Math.abs(r2(t.montant)),
          message: `Double écriture potentielle (${t.type_transaction} ${Math.abs(r2(t.montant))}) en moins de 60s sur ${cp?.numero_compte_interne || t.compte_id}.`,
        });
      }
    }
    seen.set(k, t);
  }

  const caisse = computeCaisse(depots, retraits, prets, paiements);
  if (caisse < 0) {
    anomalies.push({
      categorie: 'CAISSE_NEGATIVE',
      severite: 'CRITIQUE',
      ref_id: db?.entreprise?.id || '',
      reference: 'CAISSE',
      montant_ecart: caisse,
      message: `Solde de caisse théorique négatif (${caisse}). Vérifiez les décaissements ou retraits saisis.`,
    });
  }

  return {
    checked_at: recon.checked_at,
    reconciliation: recon,
    anomalies,
    count: anomalies.length,
  };
}
