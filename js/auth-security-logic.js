// Logique pure et testable du Centre de Surveillance & Sécurité Supabase Auth (SUPERADMIN uniquement)

export const AUTH_SEC_TABS = [
  { key: 'overview', label: '1. Vue générale' },
  { key: 'logins', label: '2. Connexions' },
  { key: 'failures', label: '3. Échecs' },
  { key: 'sessions', label: '4. Sessions actives' },
  { key: 'devices', label: '5. Appareils & IP' },
  { key: 'alerts', label: '6. Alertes sécurité' },
  { key: 'users', label: '7. Fiches utilisateurs' },
  { key: 'settings', label: '8. Paramètres' },
];

export const AUTH_EVENT_LABELS = {
  CONNEXION_REUSSIE: 'Connexion réussie',
  CONNEXION_ECHOUEE: 'Connexion échouée',
  DECONNEXION: 'Déconnexion',
  RENOUVELLEMENT_SESSION: 'Renouvellement session',
  CHANGEMENT_MDP: 'Changement mot de passe',
  SESSION_REVOQUEE: 'Session révoquée',
  BLOCAGE_AUTH_ADMIN: 'Blocage Auth Admin',
  DEBLOCAGE_AUTH_ADMIN: 'Déblocage Auth Admin',
  CONSULTATION_ADMIN: 'Consultation Admin',
  EXPORT_SECURITE: 'Export sécurité',
};

export const ALERT_RULE_LABELS = {
  ECHECS_SUCCESSIFS: 'Échecs successifs',
  MULTI_COMPTES_MEME_IP: 'Multi-comptes / même IP',
  NOUVELLE_IP: 'Nouvelle adresse IP',
  MULTI_SESSIONS: 'Sessions simultanées multiples',
  COMPTE_INEXISTANT_REPETE: 'Compte inconnu répété',
  ACTIVITE_INHABITUELLE: 'Activité inhabituelle',
  MANUEL: 'Signalement manuel',
};

export const FAILURE_REASON_LABELS = {
  IDENTIFIANTS_INVALIDES: 'Identifiants invalides',
  COMPTE_BANNI_AUTH: 'Compte suspendu / banni Auth',
  EMAIL_NON_CONFIRME: 'Email non confirmé',
  RATE_LIMIT_AUTH: 'Trop de tentatives (Rate Limit)',
};

export const AUTH_LIMITATIONS = {
  supabaseSessionsScope:
    'Périmètre Supabase Auth : l\'API Admin JS (côté serveur Edge Function) fournit les métadonnées réelles de auth.users (date création, dernière connexion, confirmation email, statut banni), mais n\'expose pas une liste brute des jetons GoTrue internes ni de révocation sélective par UUID de session GoTrue sans le JWT cible. Les sessions ci-dessous représentent les sessions observées et vérifiées par AYIFIN.',
  ipCollectionScope:
    'Collecte IP & appareil : l\'adresse IP réelle n\'est enregistrée que côté serveur via les Edge Functions (en-têtes HTTP réseau). Si une Edge Function n\'est pas encore déployée ou si un proxy masque l\'IP, le champ reste vide ou marqué non disponible.',
  sharedIpNote:
    'Réseaux partagés : plusieurs agents d\'une même institution sur un Wi-Fi d\'agence peuvent partager la même IP publique. AYIFIN génère une alerte informative mais ne bloque jamais automatiquement une IP partagée.',
};

export function canAccessAuthSecurity(role) {
  return role === 'SUPERADMIN';
}

export function maskEmail(email) {
  const clean = String(email || '').trim().toLowerCase();
  const at = clean.indexOf('@');
  if (at <= 0) return '***';
  const local = clean.slice(0, at);
  const domain = clean.slice(at + 1);
  const visible = local.length <= 2 ? local[0] : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

export function parseUserAgent(uaRaw) {
  const ua = String(uaRaw || '');
  if (!ua) return { browser: 'Inconnu', os: 'Inconnu', device_type: 'INCONNU' };

  let browser = 'Autre';
  if (/Edg\//i.test(ua)) browser = 'Microsoft Edge';
  else if (/OPR\/|Opera/i.test(ua)) browser = 'Opera';
  else if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) browser = 'Google Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Mozilla Firefox';
  else if (/Safari\//i.test(ua) && !/Chrome|Chromium/i.test(ua)) browser = 'Apple Safari';
  else if (/curl|python|postman|bot|spider/i.test(ua)) browser = 'Client automatisé';

  let os = 'Autre';
  if (/Windows NT/i.test(ua)) os = 'Windows';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let device_type = 'DESKTOP';
  if (/bot|crawler|spider|curl|postman/i.test(ua)) device_type = 'BOT';
  else if (/iPad|Tablet|PlayBook|Silk/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) device_type = 'TABLET';
  else if (/Mobi|iPhone|iPod|Android/i.test(ua)) device_type = 'MOBILE';

  return { browser, os, device_type };
}

export function computeEffectiveSessionStatus(sess, settings = {}, nowMs = Date.now()) {
  const raw = String(sess?.statut || 'INCONNU');
  if (raw === 'DECONNECTEE' || raw === 'REVOQUEE' || raw === 'EXPIREE') return raw;
  if (raw === 'INCONNU') return 'INCONNU';

  const idleMin = Number(settings?.session_idle_minutes) || 30;
  const maxHours = Number(settings?.session_max_hours) || 24;
  const startedMs = sess?.started_at ? Date.parse(sess.started_at) : NaN;
  const lastSeenMs = sess?.last_seen_at ? Date.parse(sess.last_seen_at) : startedMs;

  if (Number.isFinite(startedMs) && (nowMs - startedMs) > maxHours * 3600 * 1000) {
    return 'EXPIREE';
  }
  if (Number.isFinite(lastSeenMs) && (nowMs - lastSeenMs) > idleMin * 60 * 1000) {
    return 'INACTIVE';
  }
  return raw === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE';
}

export function filterAuthLogs(logs = [], filters = {}, nowMs = Date.now()) {
  const {
    outcome = 'all', // all | success | failed
    period = 'all',  // today | 7d | 30d | all
    entrepriseId = '',
    userId = '',
    ip = '',
    eventType = '',
    query = '',
  } = filters;

  const q = String(query || '').trim().toLowerCase();
  const ipFilter = String(ip || '').trim().toLowerCase();
  const todayIso = new Date(nowMs).toISOString().slice(0, 10);
  const cutoff7d = nowMs - 7 * 86400000;
  const cutoff30d = nowMs - 30 * 86400000;

  return (logs || []).filter(log => {
    if (outcome === 'success' && !log.success) return false;
    if (outcome === 'failed' && log.success !== false) return false;
    if (entrepriseId && String(log.entreprise_id || '') !== entrepriseId) return false;
    if (userId && String(log.user_id || '') !== userId) return false;
    if (eventType && String(log.event_type || '') !== eventType) return false;
    if (ipFilter && !String(log.ip_address || '').toLowerCase().includes(ipFilter)) return false;

    const ts = log.created_at ? Date.parse(log.created_at) : NaN;
    if (period === 'today' && String(log.created_at || '').slice(0, 10) !== todayIso) return false;
    if (period === '7d' && (!Number.isFinite(ts) || ts < cutoff7d)) return false;
    if (period === '30d' && (!Number.isFinite(ts) || ts < cutoff30d)) return false;

    if (q) {
      const hay = [
        log.user_nom,
        log.email_masked,
        log.user_id,
        log.ip_address,
        log.browser,
        log.os,
        log.device_type,
        log.event_type,
        log.failure_reason,
      ].map(v => String(v || '').toLowerCase()).join(' ');
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function computeAuthSecurityStats(
  logs = [],
  sessions = [],
  alerts = [],
  authUsers = [],
  settings = {},
  todayIso = new Date().toISOString().slice(0, 10),
  nowMs = Date.now(),
) {
  const loginSuccess = logs.filter(l => l.event_type === 'CONNEXION_REUSSIE');
  const loginFailed = logs.filter(l => l.event_type === 'CONNEXION_ECHOUEE');

  const todaySuccess = loginSuccess.filter(l => String(l.created_at || '').slice(0, 10) === todayIso).length;
  const todayFailed = loginFailed.filter(l => String(l.created_at || '').slice(0, 10) === todayIso).length;

  const cutoff24h = nowMs - 86400000;
  const failed24h = loginFailed.filter(l => Date.parse(l.created_at || '') >= cutoff24h).length;
  const passwordChanges30d = logs.filter(
    l => l.event_type === 'CHANGEMENT_MDP' && Date.parse(l.created_at || '') >= (nowMs - 30 * 86400000),
  ).length;

  const enrichedSessions = (sessions || []).map(s => ({
    ...s,
    effective_statut: computeEffectiveSessionStatus(s, settings, nowMs),
  }));

  const activeSessions = enrichedSessions.filter(s => s.effective_statut === 'ACTIVE');
  const inactiveSessions = enrichedSessions.filter(s => s.effective_statut === 'INACTIVE');
  const activeUsersSet = new Set(activeSessions.map(s => s.user_id).filter(Boolean));
  const distinctIps = new Set(logs.map(l => l.ip_address).filter(Boolean));
  const openAlerts = (alerts || []).filter(a => ['OUVERTE', 'EN_ANALYSE'].includes(a.statut));
  const criticalAlerts = openAlerts.filter(a => ['CRITIQUE', 'ELEVEE'].includes(a.severite));
  const bannedAuthUsers = (authUsers || []).filter(u => u.banned_until && Date.parse(u.banned_until) > nowMs);

  return {
    totalLogs: logs.length,
    totalSuccess: loginSuccess.length,
    totalFailed: loginFailed.length,
    todaySuccess,
    todayFailed,
    failed24h,
    passwordChanges30d,
    activeSessionsCount: activeSessions.length,
    inactiveSessionsCount: inactiveSessions.length,
    connectedUsersCount: activeUsersSet.size,
    distinctIpsCount: distinctIps.size,
    openAlertsCount: openAlerts.length,
    criticalAlertsCount: criticalAlerts.length,
    authUsersCount: authUsers.length,
    bannedAuthUsersCount: bannedAuthUsers.length,
    enrichedSessions,
  };
}

export function build14DayAuthSeries(logs = [], endDateIso = new Date().toISOString().slice(0, 10)) {
  const base = new Date(endDateIso + 'T12:00:00Z');
  const days = [];
  for (let i = 13; i >= 0; i--) {
    const dt = new Date(base.getTime() - i * 86400000);
    days.push(dt.toISOString().slice(0, 10));
  }
  const successMap = new Map(days.map(d => [d, 0]));
  const failedMap = new Map(days.map(d => [d, 0]));

  for (const l of logs || []) {
    const d = String(l.created_at || '').slice(0, 10);
    if (l.event_type === 'CONNEXION_REUSSIE' && successMap.has(d)) {
      successMap.set(d, successMap.get(d) + 1);
    } else if (l.event_type === 'CONNEXION_ECHOUEE' && failedMap.has(d)) {
      failedMap.set(d, failedMap.get(d) + 1);
    }
  }

  return {
    dates: days,
    labels: days.map(d => `${d.slice(8, 10)}/${d.slice(5, 7)}`),
    successCounts: days.map(d => successMap.get(d) || 0),
    failedCounts: days.map(d => failedMap.get(d) || 0),
  };
}

export function aggregateDevicesAndIps(logs = [], sessions = []) {
  const ipMap = new Map();
  const deviceMap = new Map();

  const touchIp = (ip, item) => {
    if (!ip) return;
    const cur = ipMap.get(ip) || {
      ip,
      totalEvents: 0,
      successCount: 0,
      failedCount: 0,
      users: new Set(),
      entreprises: new Set(),
      devices: new Set(),
      lastSeenAt: null,
    };
    cur.totalEvents += 1;
    if (item.event_type === 'CONNEXION_REUSSIE') cur.successCount += 1;
    if (item.event_type === 'CONNEXION_ECHOUEE') cur.failedCount += 1;
    if (item.user_id) cur.users.add(item.user_id);
    if (item.entreprise_id) cur.entreprises.add(item.entreprise_id);
    if (item.browser || item.os) cur.devices.add(`${item.browser || '?'} / ${item.os || '?'}`);
    const dt = item.created_at || item.last_seen_at || null;
    if (dt && (!cur.lastSeenAt || String(dt) > String(cur.lastSeenAt))) cur.lastSeenAt = dt;
    ipMap.set(ip, cur);
  };

  const touchDevice = (item) => {
    const browser = item.browser || 'Inconnu';
    const os = item.os || 'Inconnu';
    const device_type = item.device_type || 'INCONNU';
    const key = `${device_type}|${browser}|${os}`;
    const cur = deviceMap.get(key) || {
      key,
      device_type,
      browser,
      os,
      eventsCount: 0,
      users: new Set(),
      lastSeenAt: null,
    };
    cur.eventsCount += 1;
    if (item.user_id) cur.users.add(item.user_id);
    const dt = item.created_at || item.last_seen_at || null;
    if (dt && (!cur.lastSeenAt || String(dt) > String(cur.lastSeenAt))) cur.lastSeenAt = dt;
    deviceMap.set(key, cur);
  };

  for (const l of logs || []) {
    touchIp(l.ip_address, l);
    touchDevice(l);
  }
  for (const s of sessions || []) {
    touchIp(s.ip_address, { ...s, event_type: null });
    touchDevice(s);
  }

  const ips = Array.from(ipMap.values())
    .map(x => ({
      ip: x.ip,
      totalEvents: x.totalEvents,
      successCount: x.successCount,
      failedCount: x.failedCount,
      usersCount: x.users.size,
      entreprisesCount: x.entreprises.size,
      devices: Array.from(x.devices),
      lastSeenAt: x.lastSeenAt,
      suspicious: x.failedCount >= 5 || x.users.size >= 4,
    }))
    .sort((a, b) => String(b.lastSeenAt || '').localeCompare(String(a.lastSeenAt || '')));

  const devices = Array.from(deviceMap.values())
    .map(x => ({
      key: x.key,
      device_type: x.device_type,
      browser: x.browser,
      os: x.os,
      eventsCount: x.eventsCount,
      usersCount: x.users.size,
      lastSeenAt: x.lastSeenAt,
    }))
    .sort((a, b) => b.eventsCount - a.eventsCount);

  return { ips, devices };
}

export function buildUserSecurityProfile(
  user,
  authMeta = null,
  logs = [],
  sessions = [],
  alerts = [],
  entreprises = [],
  settings = {},
  nowMs = Date.now(),
) {
  if (!user) return null;
  const ent = (entreprises || []).find(e => e.id === user.entreprise_id) || null;
  const userLogs = (logs || [])
    .filter(l => l.user_id === user.id)
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));

  const userSessions = (sessions || [])
    .filter(s => s.user_id === user.id)
    .map(s => ({ ...s, effective_statut: computeEffectiveSessionStatus(s, settings, nowMs) }))
    .sort((a, b) => String(b.last_seen_at || '').localeCompare(String(a.last_seen_at || '')));

  const userAlerts = (alerts || [])
    .filter(a => a.user_id === user.id)
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));

  const successLogs = userLogs.filter(l => l.event_type === 'CONNEXION_REUSSIE');
  const failedLogs = userLogs.filter(l => l.event_type === 'CONNEXION_ECHOUEE');

  const ipsMap = new Map();
  const devMap = new Map();
  for (const l of [...userLogs, ...userSessions]) {
    if (l.ip_address) {
      const prev = ipsMap.get(l.ip_address) || { ip: l.ip_address, count: 0, lastSeen: null };
      prev.count += 1;
      const dt = l.created_at || l.last_seen_at;
      if (dt && (!prev.lastSeen || String(dt) > String(prev.lastSeen))) prev.lastSeen = dt;
      ipsMap.set(l.ip_address, prev);
    }
    const devKey = `${l.device_type || 'INCONNU'}|${l.browser || 'Inconnu'}|${l.os || 'Inconnu'}`;
    const dprev = devMap.get(devKey) || {
      device_type: l.device_type || 'INCONNU',
      browser: l.browser || 'Inconnu',
      os: l.os || 'Inconnu',
      count: 0,
      lastSeen: null,
    };
    dprev.count += 1;
    const dt = l.created_at || l.last_seen_at;
    if (dt && (!dprev.lastSeen || String(dt) > String(dprev.lastSeen))) dprev.lastSeen = dt;
    devMap.set(devKey, dprev);
  }

  const lastSignInKnown =
    authMeta?.last_sign_in_at ||
    successLogs[0]?.created_at ||
    userSessions[0]?.started_at ||
    null;

  const isAuthBanned = Boolean(authMeta?.banned_until && Date.parse(authMeta.banned_until) > nowMs);

  return {
    user,
    entreprise: ent,
    authMeta,
    isAuthBanned,
    authCreatedAt: authMeta?.created_at || user.created_at || null,
    lastSignInKnown,
    successCount: successLogs.length,
    failedCount: failedLogs.length,
    activeSessionsCount: userSessions.filter(s => s.effective_statut === 'ACTIVE').length,
    openAlertsCount: userAlerts.filter(a => ['OUVERTE', 'EN_ANALYSE'].includes(a.statut)).length,
    ips: Array.from(ipsMap.values()).sort((a, b) => String(b.lastSeen || '').localeCompare(String(a.lastSeen || ''))),
    devices: Array.from(devMap.values()).sort((a, b) => b.count - a.count),
    logs: userLogs,
    sessions: userSessions,
    alerts: userAlerts,
  };
}

export function paginateItems(list = [], page = 1, pageSize = 25) {
  const total = list.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, Number(page) || 1), totalPages);
  const start = (safePage - 1) * pageSize;
  return {
    items: list.slice(start, start + pageSize),
    total,
    page: safePage,
    totalPages,
  };
}
