// Logique pure AYIFIN SUPERADMIN PRO (sans dépendance DOM — testable dans Node & navigateur)

import { r2 } from './finance.js';

export const SA_PRO_MODULES = [
  { key: 'overview', label: 'Vue globale', icon: 'home', desc: 'Tableau de bord exécutif multi-institutions' },
  { key: 'health', label: 'Santé système', icon: 'chart', desc: 'Diagnostics DB, latence et suivi des incidents' },
  { key: 'integrity', label: 'Intégrité financière', icon: 'shield', desc: 'Rapprochement des soldes et audit d\'anomalies' },
  { key: 'security', label: 'Sécurité', icon: 'shield', desc: 'Alertes sécurité, matrice RLS et contrôle d\'accès' },
  { key: 'billing', label: 'Facturation', icon: 'money', desc: 'Abonnements, échéances contrats et règlements' },
  { key: 'support', label: 'Support', icon: 'bell', desc: 'Tickets techniques et échanges institutions' },
  { key: 'onboarding', label: 'Intégration', icon: 'building', desc: 'Pipeline onboarding de nouvelles institutions' },
  { key: 'audit', label: 'Audit avancé', icon: 'list', desc: 'Recherche multi-critères et export CSV global' },
  { key: 'flags', label: 'Fonctionnalités', icon: 'gear', desc: 'Feature flags globaux, par plan ou institution' },
  { key: 'comms', label: 'Communication', icon: 'doc', desc: 'Annonces ciblées et messages plateforme' },
  { key: 'maintenance', label: 'Continuité', icon: 'clock', desc: 'Fenêtres de maintenance et registre de reprise' },
];

export const EXTERNAL_LIMITATIONS = {
  authLogs: 'Journaux complets Supabase Auth (IP, échecs de connexion, sessions actives) : Non disponible via SDK navigateur sans API Admin serveur.',
  cloudBackups: 'État temps réel des sauvegardes automatiques Supabase Cloud : Non disponible via SDK client — vérifier dans Supabase Dashboard → Database → Backups.',
  pushEmailSms: 'Passerelle d\'envoi SMS / Email / Push externe : Non configurée — diffusion effectuée via bandeaux applicatifs internes.',
  paymentGateway: 'Passerelle de paiement automatisée (MonCash / Stripe / Carte) : Non configurée — suivi administratif et validation manuelle.',
  infraCpuRam: 'Métriques infrastructure serveur (CPU / RAM / IOPS) : Non disponible via SDK navigateur.',
};

export function computeSaProOverview(SA, saPro, todayIso) {
  const ents = SA?.entreprises || [];
  const users = SA?.users || [];
  const metrics = saPro?.metrics || null;

  const activeEnts = ents.filter(e => e.actif);
  const suspendedEnts = ents.filter(e => !e.actif);
  const expiredEnts = ents.filter(e => e.date_contrat_fin && e.date_contrat_fin < todayIso);
  const expSoonEnts = ents.filter(e => {
    if (!e.date_contrat_fin || e.date_contrat_fin < todayIso) return false;
    const diff = Math.ceil((new Date(e.date_contrat_fin + 'T12:00:00Z') - new Date(todayIso + 'T12:00:00Z')) / 86400000);
    return diff <= 30;
  });

  const planDist = {};
  for (const e of ents) {
    const k = e.plan || 'STANDARD';
    planDist[k] = (planDist[k] || 0) + 1;
  }

  return {
    entreprisesTotal: metrics?.entreprises_total ?? ents.length,
    entreprisesActives: metrics?.entreprises_actives ?? activeEnts.length,
    entreprisesSuspendues: metrics?.entreprises_suspendues ?? suspendedEnts.length,
    entreprisesExpirees: metrics?.entreprises_expirees ?? expiredEnts.length,
    entreprisesExpirationProche: expSoonEnts.length,
    usersTotal: metrics?.users_total ?? users.length,
    usersActifs: metrics?.users_actifs ?? users.filter(u => u.actif).length,
    clientsTotal: metrics?.clients_total ?? ents.reduce((s, e) => s + (+e.nb_clients || 0), 0),
    comptesTotal: metrics?.comptes_total ?? ents.reduce((s, e) => s + (+e.nb_comptes || 0), 0),
    epargneTotale: r2(metrics?.epargne_totale ?? ents.reduce((s, e) => s + (+e.epargne || 0), 0)),
    encoursPrets: r2(metrics?.encours_prets ?? ents.reduce((s, e) => s + (+e.encours || 0), 0)),
    ticketsOuverts: metrics?.tickets_ouverts ?? (saPro?.tickets || []).filter(t => !['RESOLU', 'FERME'].includes(t.statut)).length,
    incidentsActifs: metrics?.incidents_actifs ?? (saPro?.incidents || []).filter(i => ['OUVERT', 'EN_COURS'].includes(i.statut)).length,
    alertesSecurite: metrics?.alertes_securite_ouvertes ?? (saPro?.securityAlerts || []).filter(a => ['OUVERTE', 'EN_ANALYSE'].includes(a.statut)).length,
    onboardingEnCours: metrics?.onboarding_en_cours ?? (saPro?.onboarding || []).filter(o => ['BROUILLON', 'EN_VERIFICATION'].includes(o.statut)).length,
    facturesImpayees: metrics?.factures_en_attente ?? (saPro?.billing || []).filter(b => ['EN_ATTENTE', 'EN_RETARD'].includes(b.statut)).length,
    montantImpaye: r2(metrics?.montant_factures_impayees ?? (saPro?.billing || []).filter(b => ['EN_ATTENTE', 'EN_RETARD'].includes(b.statut)).reduce((s, b) => s + (+b.montant || 0), 0)),
    flagsActifs: metrics?.flags_actifs ?? (saPro?.flags || []).filter(f => f.enabled).length,
    annoncesActives: metrics?.annonces_actives ?? (saPro?.announcements || []).filter(a => a.actif).length,
    maintenanceActive: Boolean(metrics?.maintenance_active ?? (saPro?.maintenance || []).some(m => m.statut === 'EN_COURS' && m.maintenance_mode)),
    planDist,
    topEntreprises: [...ents].sort((a, b) => (+b.epargne || 0) - (+a.epargne || 0)).slice(0, 6),
  };
}

export function detectSecurityFindings(SA, todayIso) {
  const ents = SA?.entreprises || [];
  const users = SA?.users || [];
  const audit = SA?.audit || [];
  const findings = [];

  for (const e of ents) {
    if (e.date_contrat_fin && e.date_contrat_fin < todayIso && e.actif) {
      findings.push({
        niveau: 'ELEVE',
        categorie: 'CONTRAT',
        message: `Entreprise active avec contrat expiré (${e.nom}, échu le ${e.date_contrat_fin}).`,
        entreprise_id: e.id,
      });
    }
    const actifs = users.filter(u => u.entreprise_id === e.id && u.actif).length;
    if (actifs > (e.max_users || 0)) {
      findings.push({
        niveau: 'MOYEN',
        categorie: 'QUOTA',
        message: `Quota utilisateurs dépassé sur ${e.nom} (${actifs}/${e.max_users}).`,
        entreprise_id: e.id,
      });
    }
  }

  for (const u of users) {
    if (u.role === 'SUPERADMIN' && u.entreprise_id !== null) {
      findings.push({
        niveau: 'CRITIQUE',
        categorie: 'ROLE',
        message: `Incohérence rôle SUPERADMIN rattaché à une entreprise (${u.email || u.username}).`,
        entreprise_id: u.entreprise_id,
      });
    }
  }

  const roleChanges = audit.filter(a => String(a.details || '').includes('Rôle modifié')).slice(0, 10);
  for (const rc of roleChanges) {
    findings.push({
      niveau: 'FAIBLE',
      categorie: 'ROLE',
      message: `${rc.details} (${String(rc.created_at || '').slice(0, 10)})`,
      entreprise_id: rc.entreprise_id || null,
    });
  }

  return findings;
}

export function computeBillingStats(records = []) {
  const sum = arr => r2(arr.reduce((s, x) => s + (+x.montant || 0), 0));
  const paid = records.filter(r => r.statut === 'PAYE');
  const pending = records.filter(r => r.statut === 'EN_ATTENTE');
  const overdue = records.filter(r => r.statut === 'EN_RETARD');
  return {
    totalCount: records.length,
    paidCount: paid.length,
    pendingCount: pending.length,
    overdueCount: overdue.length,
    totalPaid: sum(paid),
    totalPending: sum(pending),
    totalOverdue: sum(overdue),
  };
}

export function computeOnboardingProgress(item) {
  const chk = (item && item.checklist_json) || {};
  const keys = ['identite_verifiee', 'admin_prepare', 'plan_valide', 'conditions_acceptees'];
  const done = keys.filter(k => Boolean(chk[k])).length;
  return { done, total: keys.length, pct: Math.round((done / keys.length) * 100) };
}

export function filterAuditLogs(logs = [], { query = '', entrepriseId = '', actionPrefix = '', dateStart = '', dateEnd = '' } = {}) {
  const q = String(query || '').trim().toLowerCase();
  return logs.filter(a => {
    if (entrepriseId && a.entreprise_id !== entrepriseId) return false;
    if (actionPrefix && !String(a.action || '').toLowerCase().startsWith(actionPrefix.toLowerCase())) return false;
    const d = String(a.created_at || '').slice(0, 10);
    if (dateStart && d < dateStart) return false;
    if (dateEnd && d > dateEnd) return false;
    if (q) {
      const hay = [a.username, a.action, a.table_name, a.details, a.record_id].map(x => String(x || '').toLowerCase());
      if (!hay.some(x => x.includes(q))) return false;
    }
    return true;
  });
}

export function paginateList(items = [], page = 1, pageSize = 25) {
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, parseInt(page, 10) || 1), totalPages);
  const start = (safePage - 1) * pageSize;
  return {
    items: items.slice(start, start + pageSize),
    page: safePage,
    totalPages,
    total,
  };
}

export function isFeatureFlagActive(flags = [], flagKey, entreprise = null) {
  const matching = flags.filter(f => f.flag_key === flagKey);
  if (!matching.length) return false;
  if (entreprise) {
    const entFlag = matching.find(f => f.scope === 'ENTREPRISE' && f.entreprise_id === entreprise.id);
    if (entFlag) return Boolean(entFlag.enabled);
    const planFlag = matching.find(f => f.scope === 'PLAN' && f.plan_cible === entreprise.plan);
    if (planFlag) return Boolean(planFlag.enabled);
  }
  const globalFlag = matching.find(f => f.scope === 'GLOBAL');
  return globalFlag ? Boolean(globalFlag.enabled) : false;
}
