// Connecteur client du Centre de Sécurité Supabase Auth (AYIFIN)
// Toutes les actions privilégiées passent exclusivement par Edge Functions JWT ou RPC SUPERADMIN.

import { sb, sbGetSession, sbRpc, SUPABASE_ANON_KEY, SUPABASE_URL } from './supabase-client.js';

const SID_KEY = 'ayf_auth_sec_sid';
const EDGE_OK_KEY = 'ayf_auth_sec_edge_verified';

let heartbeatTimer = null;

export function getTrackedSessionId() {
  try { return sessionStorage.getItem(SID_KEY) || ''; } catch { return ''; }
}

export function setTrackedSessionId(id, verifiedByEdge = false) {
  try {
    if (id) sessionStorage.setItem(SID_KEY, String(id));
    if (verifiedByEdge) sessionStorage.setItem(EDGE_OK_KEY, '1');
  } catch { /* ignore */ }
}

export function clearTrackedSessionId() {
  try {
    sessionStorage.removeItem(SID_KEY);
    sessionStorage.removeItem(EDGE_OK_KEY);
  } catch { /* ignore */ }
}

function isEdgeVerified() {
  try { return sessionStorage.getItem(EDGE_OK_KEY) === '1'; } catch { return false; }
}

export function isMissingAuthSecError(err) {
  const code = String(err?.code || '');
  const msg = String(err?.message || err || '');
  return (
    code === '42P01' ||
    code === '42883' ||
    code === 'PGRST202' ||
    code === 'PGRST205' ||
    /sa_pro_auth_|does not exist|Could not find the (table|function)/i.test(msg)
  );
}

async function callSecurityEdge(payload, requireAuthError = false) {
  const session = await sbGetSession();
  const token = session?.access_token;
  if (!token) {
    if (requireAuthError) throw new Error('Session authentifiée requise.');
    return { ok: false, edgeUnavailable: true };
  }

  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/auth-security-admin`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });

    const data = await res.json().catch(() => ({}));
    if (res.status === 404 || res.status === 502 || res.status === 503) {
      if (requireAuthError) {
        throw new Error('Edge Function auth-security-admin non déployée sur Supabase.');
      }
      return { ok: false, edgeUnavailable: true, status: res.status };
    }
    if (!res.ok) {
      if (requireAuthError) {
        throw new Error(data?.error || `Erreur Edge Function (${res.status})`);
      }
      return { ok: false, error: data?.error || `HTTP ${res.status}`, status: res.status };
    }
    return { ...data, ok: true, edgeUnavailable: false };
  } catch (err) {
    if (requireAuthError) throw err;
    return { ok: false, edgeUnavailable: true, error: err?.message || 'Réseau indisponible' };
  }
}

export async function notifyAuthEvent(action, extra = {}) {
  if (!sb) return null;
  const sid = getTrackedSessionId() || null;
  const res = await callSecurityEdge({
    action,
    session_id: sid,
    login_verified_by_edge: isEdgeVerified(),
    ...extra,
  }, false);
  if (res?.ayifin_session_id && !sid) {
    setTrackedSessionId(res.ayifin_session_id, false);
  }
  return res;
}

export function stopAuthHeartbeat() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

export function startAuthHeartbeat(onForceLogout) {
  stopAuthHeartbeat();
  if (!sb) return;

  const beat = async (ensureSession = false) => {
    try {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const res = await notifyAuthEvent('heartbeat', { ensure_session: ensureSession });
      if (res?.revoked) {
        stopAuthHeartbeat();
        clearTrackedSessionId();
        if (typeof onForceLogout === 'function') {
          onForceLogout(res.revoked_reason || 'Votre session a été révoquée par le SuperAdmin.');
        }
        return;
      }

      // Contrôle de secours via RPC si l'Edge Function n'est pas encore déployée
      if (res?.edgeUnavailable) {
        const sid = getTrackedSessionId();
        if (sid) {
          const rpcRes = await sbRpc('sa_pro_auth_my_session_status', { p_session_id: sid }).catch(() => null);
          if (rpcRes?.found && rpcRes?.statut === 'REVOQUEE') {
            stopAuthHeartbeat();
            clearTrackedSessionId();
            if (typeof onForceLogout === 'function') {
              onForceLogout(rpcRes.revoked_reason || 'Votre session a été révoquée par le SuperAdmin.');
            }
          }
        }
      }
    } catch {
      // Non bloquant
    }
  };

  beat(true);
  heartbeatTimer = setInterval(() => beat(false), 60 * 1000);
}

async function fetchAuthSecTable(table, orderCol, ascending = false, limit = 500) {
  const { data, error } = await sb.from(table).select('*').order(orderCol, { ascending }).limit(limit);
  if (error) {
    if (isMissingAuthSecError(error)) return { rows: [], missing: true };
    throw error;
  }
  return { rows: data || [], missing: false };
}

export async function loadAuthSecurityData(recordVisit = false) {
  if (!sb) {
    return {
      schemaReady: false,
      edgeDeployed: false,
      settings: null,
      logs: [],
      sessions: [],
      alerts: [],
      authUsers: [],
      lastLoadedAt: null,
    };
  }

  const [setRes, logRes, sessRes, alRes, edgeRes] = await Promise.all([
    fetchAuthSecTable('sa_pro_auth_settings', 'id', true, 1),
    fetchAuthSecTable('sa_pro_auth_logs', 'created_at', false, 1000),
    fetchAuthSecTable('sa_pro_auth_sessions', 'last_seen_at', false, 500),
    fetchAuthSecTable('sa_pro_auth_alerts', 'created_at', false, 300),
    callSecurityEdge({ action: 'overview_sync', record_visit: recordVisit }, false),
  ]);

  const anyMissing = [setRes, logRes, sessRes, alRes].some(r => r.missing);

  const edgeOk = Boolean(edgeRes?.ok && edgeRes?.edge_deployed);
  let edgeError = '';
  if (!edgeOk) {
    if (edgeRes?.ok && !edgeRes?.edge_deployed) {
      edgeError = 'La fonction auth-security-admin répond mais exécute encore le modèle par défaut (« Hello ... ») : remplacez son code par celui de supabase/functions/auth-security-admin/index.ts.';
    } else {
      edgeError = edgeRes?.error || '';
    }
  }

  return {
    schemaReady: !anyMissing,
    edgeDeployed: edgeOk,
    edgeError,
    edgeStatus: edgeRes?.status || 0,
    settings: setRes.rows[0] || {
      id: 'default',
      session_idle_minutes: 30,
      session_max_hours: 24,
      failed_attempts_threshold: 5,
      failed_window_minutes: 15,
      multi_account_ip_threshold: 3,
      alert_new_ip: true,
      alert_multi_session: true,
      retention_jours: 90,
    },
    logs: logRes.rows,
    sessions: sessRes.rows,
    alerts: alRes.rows,
    authUsers: Array.isArray(edgeRes?.auth_users) ? edgeRes.auth_users : [],
    lastLoadedAt: new Date().toISOString(),
  };
}

export async function fetchUserAuthDetail(targetUserId) {
  const res = await callSecurityEdge({ action: 'user_auth_detail', target_user_id: targetUserId }, false);
  return res?.ok ? res.auth_user : null;
}

export async function revokeAuthSession(sessionId, reason = '') {
  return callSecurityEdge({
    action: 'revoke_session',
    session_id: sessionId,
    current_session_id: getTrackedSessionId() || null,
    reason,
  }, true);
}

export async function revokeAllUserSessions(targetUserId, reason = '') {
  return callSecurityEdge({
    action: 'revoke_user_sessions',
    target_user_id: targetUserId,
    reason,
  }, true);
}

export async function suspendUserAuth(targetUserId, banDuration = '876000h', reason = '') {
  return callSecurityEdge({
    action: 'suspend_auth_user',
    target_user_id: targetUserId,
    ban_duration: banDuration,
    reason,
  }, true);
}

export async function unbanUserAuth(targetUserId, reactivateProfile = true) {
  return callSecurityEdge({
    action: 'unban_auth_user',
    target_user_id: targetUserId,
    reactivate_profile: reactivateProfile,
  }, true);
}

export async function updateAuthAlertStatus(alertId, statut, uid) {
  const patch = { statut };
  if (statut === 'RESOLUE' || statut === 'IGNOREE') {
    patch.resolved_by = uid;
    patch.resolved_at = new Date().toISOString();
  }
  const { error } = await sb.from('sa_pro_auth_alerts').update(patch).eq('id', alertId);
  if (error) {
    if (isMissingAuthSecError(error)) {
      throw new Error('Tables sa_pro_auth_* absentes. Exécutez AYIFIN_AUTH_SECURITY_MIGRATION.sql dans Supabase SQL Editor.');
    }
    throw error;
  }
}

export async function saveAuthSettings(d, uid) {
  const payload = {
    session_idle_minutes: Math.min(1440, Math.max(5, parseInt(d.session_idle_minutes, 10) || 30)),
    session_max_hours: Math.min(720, Math.max(1, parseInt(d.session_max_hours, 10) || 24)),
    failed_attempts_threshold: Math.min(50, Math.max(2, parseInt(d.failed_attempts_threshold, 10) || 5)),
    failed_window_minutes: Math.min(1440, Math.max(1, parseInt(d.failed_window_minutes, 10) || 15)),
    multi_account_ip_threshold: Math.min(100, Math.max(2, parseInt(d.multi_account_ip_threshold, 10) || 3)),
    alert_new_ip: d.alert_new_ip === 'on' || d.alert_new_ip === '1' || d.alert_new_ip === true,
    alert_multi_session: d.alert_multi_session === 'on' || d.alert_multi_session === '1' || d.alert_multi_session === true,
    retention_jours: Math.min(3650, Math.max(7, parseInt(d.retention_jours, 10) || 90)),
    updated_by: uid,
  };
  const { error } = await sb.from('sa_pro_auth_settings').update(payload).eq('id', 'default');
  if (error) {
    if (isMissingAuthSecError(error)) {
      throw new Error('Tables sa_pro_auth_* absentes. Exécutez AYIFIN_AUTH_SECURITY_MIGRATION.sql dans Supabase SQL Editor.');
    }
    throw error;
  }
}

export async function purgeExpiredAuthLogs() {
  const res = await sbRpc('sa_pro_auth_purge_expired');
  return res;
}

export async function recordSecurityExport(kind, rowCount) {
  return notifyAuthEvent('audit_export', { kind, row_count: rowCount });
}
