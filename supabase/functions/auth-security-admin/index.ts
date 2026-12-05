// Supabase Edge Function : auth-security-admin
// Centre d'administration et de télémétrie Auth sécurisé :
// - Exige systématiquement un JWT Supabase valide (Authorization: Bearer ...)
// - Actions utilisateur (portée strictement limitée à auth.uid()) :
//   * heartbeat, logout, password_changed, session_refresh
// - Actions SUPERADMIN (strictement réservées à caller.role === 'SUPERADMIN' && caller.entreprise_id === null) :
//   * overview_sync, user_auth_detail, revoke_session, revoke_user_sessions,
//     suspend_auth_user, unban_auth_user, audit_export
// - Ne expose jamais service_role, mots de passe ou jetons au navigateur.
//
// Déploiement requis : supabase functions deploy auth-security-admin

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function jsonResp(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function extractClientIp(req: Request): { ip: string | null; source: string } {
  const candidates: Array<[string, string]> = [
    ['cf-connecting-ip', 'CF_CONNECTING_IP'],
    ['true-client-ip', 'TRUE_CLIENT_IP'],
    ['x-real-ip', 'X_REAL_IP'],
    ['fly-client-ip', 'FLY_CLIENT_IP'],
    ['x-forwarded-for', 'X_FORWARDED_FOR'],
  ];
  for (const [hdr, src] of candidates) {
    const raw = req.headers.get(hdr);
    if (raw) {
      const first = raw.split(',')[0].trim();
      if (first && first.length <= 64) {
        return { ip: first, source: src };
      }
    }
  }
  return { ip: null, source: 'UNAVAILABLE' };
}

function parseUserAgent(uaRaw: string | null) {
  const ua = String(uaRaw || '').slice(0, 500);
  if (!ua) {
    return { ua: null, browser: 'Inconnu', os: 'Inconnu', device_type: 'INCONNU' as const };
  }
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

  let device_type: 'DESKTOP' | 'MOBILE' | 'TABLET' | 'BOT' | 'INCONNU' = 'DESKTOP';
  if (/bot|crawler|spider|curl|postman/i.test(ua)) device_type = 'BOT';
  else if (/iPad|Tablet|PlayBook|Silk/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) device_type = 'TABLET';
  else if (/Mobi|iPhone|iPod|Android/i.test(ua)) device_type = 'MOBILE';

  return { ua, browser, os, device_type };
}

function maskEmail(email: string | null | undefined): string {
  const clean = String(email || '').trim().toLowerCase();
  const at = clean.indexOf('@');
  if (at <= 0) return '***';
  const local = clean.slice(0, at);
  const domain = clean.slice(at + 1);
  const visible = local.length <= 2 ? local[0] : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(String(value || '').trim().toLowerCase());
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
}

function sanitizeAuthUser(u: {
  id: string;
  email?: string | null;
  created_at?: string;
  last_sign_in_at?: string | null;
  email_confirmed_at?: string | null;
  confirmed_at?: string | null;
  banned_until?: string | null;
  updated_at?: string | null;
  app_metadata?: Record<string, unknown>;
  factors?: unknown[];
}) {
  return {
    id: u.id,
    email: u.email || null,
    created_at: u.created_at || null,
    last_sign_in_at: u.last_sign_in_at || null,
    email_confirmed_at: u.email_confirmed_at || u.confirmed_at || null,
    banned_until: u.banned_until || null,
    updated_at: u.updated_at || null,
    provider: String(u.app_metadata?.provider || 'email'),
    mfa_factors: Array.isArray(u.factors) ? u.factors.length : 0,
  };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }
  if (req.method !== 'POST') {
    return jsonResp({ error: 'Méthode non autorisée' }, 405);
  }

  try {
    const url = Deno.env.get('SUPABASE_URL')!;
    const anonKey = Deno.env.get('AYIFIN_ANON_KEY') || req.headers.get('apikey') || Deno.env.get('SUPABASE_ANON_KEY')!;
    const customServiceKey = Deno.env.get('AYIFIN_SERVICE_ROLE_KEY') || '';
    if (customServiceKey.startsWith('sb_publishable_')) {
      return jsonResp({
        error: 'Le secret AYIFIN_SERVICE_ROLE_KEY contient une clé publique (sb_publishable_...) au lieu de la clé secrète (sb_secret_...). Corrigez ce secret dans Supabase → Edge Functions → Secrets.',
      }, 500);
    }
    const serviceKey = customServiceKey || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const authHeader = req.headers.get('Authorization') || '';

    if (!authHeader.startsWith('Bearer ')) {
      return jsonResp({ error: 'Jeton d\'authentification requis' }, 401);
    }

    const userClient = createClient(url, anonKey, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const adminClient = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: authData, error: authErr } = await userClient.auth.getUser();
    if (authErr || !authData?.user) {
      return jsonResp({ error: `Session invalide ou expirée (${authErr?.message || 'getUser'})` }, 401);
    }

    const uid = authData.user.id;
    const { data: caller, error: callerErr } = await adminClient
      .from('users')
      .select('id, entreprise_id, username, nom_complet, email, role, actif')
      .eq('id', uid)
      .maybeSingle();

    if (callerErr) {
      return jsonResp({
        error: `Erreur PostgreSQL/Edge (${callerErr.message}). Exécutez dans SQL Editor : GRANT USAGE ON SCHEMA public TO service_role; GRANT SELECT, UPDATE ON public.users TO service_role; GRANT INSERT ON public.audit_log TO service_role; GRANT ALL ON public.sa_pro_auth_settings, public.sa_pro_auth_logs, public.sa_pro_auth_sessions, public.sa_pro_auth_alerts TO service_role;`,
      }, 500);
    }

    if (!caller || !caller.actif) {
      return jsonResp({ error: `Compte utilisateur introuvable ou désactivé (uid: ${uid})` }, 403);
    }

    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || '').trim();
    const { ip, source: ipSource } = extractClientIp(req);
    const uaInfo = parseUserAgent(req.headers.get('user-agent'));
    const emailMasked = maskEmail(caller.email || authData.user.email);
    const emailHash = caller.email ? await sha256Hex(caller.email) : null;

    // ==================== ACTIONS UTILISATEUR (PORTÉE STRICTEMENT PERSONNELLE) ====================
    if (action === 'heartbeat') {
      const sessionId = body?.session_id ? String(body.session_id) : null;
      const nowIso = new Date().toISOString();

      if (sessionId) {
        const { data: sess } = await adminClient
          .from('sa_pro_auth_sessions')
          .select('id, statut, revoked_reason')
          .eq('id', sessionId)
          .eq('user_id', uid)
          .maybeSingle();

        if (sess?.statut === 'REVOQUEE') {
          return jsonResp({
            ok: true,
            revoked: true,
            statut: 'REVOQUEE',
            revoked_reason: sess.revoked_reason || 'Session révoquée par le SuperAdmin',
          });
        }

        if (sess && (sess.statut === 'ACTIVE' || sess.statut === 'INACTIVE')) {
          await adminClient
            .from('sa_pro_auth_sessions')
            .update({
              statut: 'ACTIVE',
              last_seen_at: nowIso,
              ip_address: ip || undefined,
              user_agent: uaInfo.ua || undefined,
              browser: uaInfo.browser,
              os: uaInfo.os,
              device_type: uaInfo.device_type,
            })
            .eq('id', sess.id)
            .eq('user_id', uid);

          return jsonResp({ ok: true, revoked: false, ayifin_session_id: sess.id, statut: 'ACTIVE' });
        }
      }

      if (body?.ensure_session) {
        const { data: created } = await adminClient
          .from('sa_pro_auth_sessions')
          .insert({
            user_id: uid,
            entreprise_id: caller.entreprise_id || null,
            user_nom: caller.nom_complet || caller.username,
            user_email: caller.email || authData.user.email || null,
            user_role: caller.role,
            ip_address: ip,
            user_agent: uaInfo.ua,
            browser: uaInfo.browser,
            os: uaInfo.os,
            device_type: uaInfo.device_type,
            statut: 'ACTIVE',
            verification_level: body?.login_verified_by_edge ? 'VERIFIEE_EDGE' : 'OBSERVEE_AYIFIN',
          })
          .select('id')
          .maybeSingle();

        return jsonResp({ ok: true, revoked: false, ayifin_session_id: created?.id || null, statut: 'ACTIVE' });
      }

      return jsonResp({ ok: true, revoked: false, ayifin_session_id: null, statut: 'INCONNU' });
    }

    if (action === 'logout') {
      const sessionId = body?.session_id ? String(body.session_id) : null;
      const nowIso = new Date().toISOString();
      if (sessionId) {
        await adminClient
          .from('sa_pro_auth_sessions')
          .update({ statut: 'DECONNECTEE', ended_at: nowIso, last_seen_at: nowIso })
          .eq('id', sessionId)
          .eq('user_id', uid)
          .in('statut', ['ACTIVE', 'INACTIVE']);
      }
      await adminClient.from('sa_pro_auth_logs').insert({
        user_id: uid,
        entreprise_id: caller.entreprise_id || null,
        session_id: sessionId,
        event_type: 'DECONNEXION',
        success: true,
        email_masked: emailMasked,
        email_hash: emailHash,
        user_nom: caller.nom_complet || caller.username,
        user_role: caller.role,
        ip_address: ip,
        ip_source: ipSource,
        user_agent: uaInfo.ua,
        browser: uaInfo.browser,
        os: uaInfo.os,
        device_type: uaInfo.device_type,
        verification_source: 'EDGE_FUNCTION',
      });
      return jsonResp({ ok: true });
    }

    if (action === 'password_changed') {
      const sessionId = body?.session_id ? String(body.session_id) : null;
      await adminClient.from('sa_pro_auth_logs').insert({
        user_id: uid,
        entreprise_id: caller.entreprise_id || null,
        session_id: sessionId,
        event_type: 'CHANGEMENT_MDP',
        success: true,
        email_masked: emailMasked,
        email_hash: emailHash,
        user_nom: caller.nom_complet || caller.username,
        user_role: caller.role,
        ip_address: ip,
        ip_source: ipSource,
        user_agent: uaInfo.ua,
        browser: uaInfo.browser,
        os: uaInfo.os,
        device_type: uaInfo.device_type,
        verification_source: 'EDGE_FUNCTION',
      });
      return jsonResp({ ok: true });
    }

    if (action === 'session_refresh') {
      const sessionId = body?.session_id ? String(body.session_id) : null;
      const nowIso = new Date().toISOString();
      if (sessionId) {
        await adminClient
          .from('sa_pro_auth_sessions')
          .update({ last_seen_at: nowIso, ip_address: ip || undefined })
          .eq('id', sessionId)
          .eq('user_id', uid)
          .in('statut', ['ACTIVE', 'INACTIVE']);
      }
      await adminClient.from('sa_pro_auth_logs').insert({
        user_id: uid,
        entreprise_id: caller.entreprise_id || null,
        session_id: sessionId,
        event_type: 'RENOUVELLEMENT_SESSION',
        success: true,
        email_masked: emailMasked,
        email_hash: emailHash,
        user_nom: caller.nom_complet || caller.username,
        user_role: caller.role,
        ip_address: ip,
        ip_source: ipSource,
        user_agent: uaInfo.ua,
        browser: uaInfo.browser,
        os: uaInfo.os,
        device_type: uaInfo.device_type,
        verification_source: 'EDGE_FUNCTION',
      });
      return jsonResp({ ok: true });
    }

    // ==================== CONTRÔLE STRICT SUPERADMIN ====================
    const isRealSuperAdmin = caller.role === 'SUPERADMIN' && caller.entreprise_id === null;
    if (!isRealSuperAdmin) {
      return jsonResp({ error: 'Accès strictement réservé au SUPERADMIN plateforme.' }, 403);
    }

    if (action === 'overview_sync') {
      // 1. Balayer les sessions AYIFIN expirées / inactives selon les réglages
      const { data: settings } = await adminClient
        .from('sa_pro_auth_settings')
        .select('session_idle_minutes, session_max_hours')
        .eq('id', 'default')
        .maybeSingle();

      const idleMin = settings?.session_idle_minutes ?? 30;
      const maxHrs = settings?.session_max_hours ?? 24;
      const now = Date.now();
      const idleCutoff = new Date(now - idleMin * 60 * 1000).toISOString();
      const maxCutoff = new Date(now - maxHrs * 3600 * 1000).toISOString();

      await adminClient
        .from('sa_pro_auth_sessions')
        .update({ statut: 'EXPIREE', ended_at: new Date(now).toISOString() })
        .in('statut', ['ACTIVE', 'INACTIVE'])
        .lt('started_at', maxCutoff);

      await adminClient
        .from('sa_pro_auth_sessions')
        .update({ statut: 'INACTIVE' })
        .eq('statut', 'ACTIVE')
        .lt('last_seen_at', idleCutoff);

      // 2. Récupérer les métadonnées réelles Supabase Auth (sans mots de passe ni jetons)
      const authUsers: ReturnType<typeof sanitizeAuthUser>[] = [];
      for (let page = 1; page <= 5; page++) {
        const { data: listData, error: listErr } = await adminClient.auth.admin.listUsers({
          page,
          perPage: 200,
        });
        if (listErr) break;
        const batch = listData?.users || [];
        for (const u of batch) authUsers.push(sanitizeAuthUser(u));
        if (batch.length < 200) break;
      }

      if (body?.record_visit) {
        await adminClient.from('sa_pro_auth_logs').insert({
          user_id: uid,
          entreprise_id: null,
          event_type: 'CONSULTATION_ADMIN',
          success: true,
          email_masked: emailMasked,
          email_hash: emailHash,
          user_nom: caller.nom_complet || caller.username,
          user_role: caller.role,
          ip_address: ip,
          ip_source: ipSource,
          user_agent: uaInfo.ua,
          browser: uaInfo.browser,
          os: uaInfo.os,
          device_type: uaInfo.device_type,
          verification_source: 'SUPABASE_ADMIN',
          metadata_json: { total_auth_users: authUsers.length },
        });
      }

      return jsonResp({
        ok: true,
        edge_deployed: true,
        server_time: new Date().toISOString(),
        auth_users: authUsers,
      });
    }

    if (action === 'user_auth_detail') {
      const targetId = String(body?.target_user_id || '').trim();
      if (!targetId) return jsonResp({ error: 'target_user_id requis' }, 400);
      const { data: uRes, error: uErr } = await adminClient.auth.admin.getUserById(targetId);
      if (uErr || !uRes?.user) {
        return jsonResp({ error: uErr?.message || 'Compte Auth introuvable' }, 404);
      }
      return jsonResp({ ok: true, auth_user: sanitizeAuthUser(uRes.user) });
    }

    if (action === 'revoke_session') {
      const sessionId = String(body?.session_id || '').trim();
      const reason = String(body?.reason || 'Révocation manuelle par SUPERADMIN').trim().slice(0, 240);
      if (!sessionId) return jsonResp({ error: 'session_id requis' }, 400);

      const { data: targetSess } = await adminClient
        .from('sa_pro_auth_sessions')
        .select('*')
        .eq('id', sessionId)
        .maybeSingle();

      if (!targetSess) return jsonResp({ error: 'Session introuvable' }, 404);
      if (targetSess.user_id === uid && body?.current_session_id === sessionId) {
        return jsonResp({ error: 'Vous ne pouvez pas révoquer votre propre session active depuis ici.' }, 400);
      }

      const nowIso = new Date().toISOString();
      const { error: revErr } = await adminClient
        .from('sa_pro_auth_sessions')
        .update({
          statut: 'REVOQUEE',
          ended_at: nowIso,
          revoked_by: uid,
          revoked_reason: reason,
        })
        .eq('id', sessionId);

      if (revErr) return jsonResp({ error: revErr.message }, 400);

      await adminClient.from('sa_pro_auth_logs').insert({
        user_id: targetSess.user_id,
        entreprise_id: targetSess.entreprise_id || null,
        session_id: sessionId,
        event_type: 'SESSION_REVOQUEE',
        success: true,
        email_masked: maskEmail(targetSess.user_email),
        user_nom: targetSess.user_nom,
        user_role: targetSess.user_role,
        ip_address: ip,
        ip_source: ipSource,
        user_agent: uaInfo.ua,
        browser: uaInfo.browser,
        os: uaInfo.os,
        device_type: uaInfo.device_type,
        verification_source: 'SUPABASE_ADMIN',
        metadata_json: {
          revoked_by: uid,
          reason,
          target_session_ip: targetSess.ip_address,
        },
      });

      await adminClient.from('audit_log').insert({
        entreprise_id: targetSess.entreprise_id || null,
        user_id: uid,
        username: caller.nom_complet || caller.username,
        action: 'sa_pro_auth.REVOKE_SESSION',
        table_name: 'sa_pro_auth_sessions',
        record_id: sessionId,
        details: `Session AYIFIN révoquée pour ${targetSess.user_nom || targetSess.user_id} (${reason})`,
      });

      return jsonResp({
        ok: true,
        scope_note: 'La session suivie AYIFIN est révoquée et l\'application déconnectera ce poste au prochain contrôle. Pour bloquer également le renouvellement de jetons GoTrue existants, utilisez « Bloquer l\'accès Auth ».',
      });
    }

    if (action === 'revoke_user_sessions') {
      const targetUserId = String(body?.target_user_id || '').trim();
      const reason = String(body?.reason || 'Fermeture de toutes les sessions par SUPERADMIN').trim().slice(0, 240);
      if (!targetUserId) return jsonResp({ error: 'target_user_id requis' }, 400);
      if (targetUserId === uid) {
        return jsonResp({ error: 'Action refusée sur votre propre compte SUPERADMIN.' }, 400);
      }

      const { data: targetUser } = await adminClient
        .from('users')
        .select('id, entreprise_id, nom_complet, username, email, role')
        .eq('id', targetUserId)
        .maybeSingle();

      const nowIso = new Date().toISOString();
      const { data: closedRows, error: revErr } = await adminClient
        .from('sa_pro_auth_sessions')
        .update({
          statut: 'REVOQUEE',
          ended_at: nowIso,
          revoked_by: uid,
          revoked_reason: reason,
        })
        .eq('user_id', targetUserId)
        .in('statut', ['ACTIVE', 'INACTIVE'])
        .select('id');

      if (revErr) return jsonResp({ error: revErr.message }, 400);

      await adminClient.from('sa_pro_auth_logs').insert({
        user_id: targetUserId,
        entreprise_id: targetUser?.entreprise_id || null,
        event_type: 'SESSION_REVOQUEE',
        success: true,
        email_masked: maskEmail(targetUser?.email),
        user_nom: targetUser?.nom_complet || targetUser?.username || null,
        user_role: targetUser?.role || null,
        ip_address: ip,
        ip_source: ipSource,
        user_agent: uaInfo.ua,
        browser: uaInfo.browser,
        os: uaInfo.os,
        device_type: uaInfo.device_type,
        verification_source: 'SUPABASE_ADMIN',
        metadata_json: {
          revoked_by: uid,
          sessions_closed: (closedRows || []).length,
          reason,
        },
      });

      await adminClient.from('audit_log').insert({
        entreprise_id: targetUser?.entreprise_id || null,
        user_id: uid,
        username: caller.nom_complet || caller.username,
        action: 'sa_pro_auth.REVOKE_ALL_SESSIONS',
        table_name: 'sa_pro_auth_sessions',
        record_id: targetUserId,
        details: `${(closedRows || []).length} session(s) AYIFIN révoquée(s) pour ${targetUser?.nom_complet || targetUserId}`,
      });

      return jsonResp({ ok: true, sessions_closed: (closedRows || []).length });
    }

    if (action === 'suspend_auth_user') {
      const targetUserId = String(body?.target_user_id || '').trim();
      const reason = String(body?.reason || 'Blocage de sécurité par SUPERADMIN').trim().slice(0, 240);
      const banDuration = String(body?.ban_duration || '876000h').trim(); // ~100 ans par défaut
      if (!targetUserId) return jsonResp({ error: 'target_user_id requis' }, 400);
      if (targetUserId === uid) {
        return jsonResp({ error: 'Impossible de suspendre votre propre compte SUPERADMIN.' }, 400);
      }

      const { data: targetUser } = await adminClient
        .from('users')
        .select('id, entreprise_id, nom_complet, username, email, role')
        .eq('id', targetUserId)
        .maybeSingle();

      if (targetUser?.role === 'SUPERADMIN') {
        return jsonResp({ error: 'Protection active : un compte SUPERADMIN ne peut pas être bloqué ici.' }, 403);
      }

      const { data: updAuth, error: banErr } = await adminClient.auth.admin.updateUserById(targetUserId, {
        ban_duration: banDuration,
      });
      if (banErr) return jsonResp({ error: banErr.message }, 400);

      await adminClient.from('users').update({ actif: false }).eq('id', targetUserId);
      await adminClient
        .from('sa_pro_auth_sessions')
        .update({
          statut: 'REVOQUEE',
          ended_at: new Date().toISOString(),
          revoked_by: uid,
          revoked_reason: reason,
        })
        .eq('user_id', targetUserId)
        .in('statut', ['ACTIVE', 'INACTIVE']);

      await adminClient.from('sa_pro_auth_logs').insert({
        user_id: targetUserId,
        entreprise_id: targetUser?.entreprise_id || null,
        event_type: 'BLOCAGE_AUTH_ADMIN',
        success: true,
        email_masked: maskEmail(targetUser?.email || updAuth?.user?.email),
        user_nom: targetUser?.nom_complet || targetUser?.username || null,
        user_role: targetUser?.role || null,
        ip_address: ip,
        ip_source: ipSource,
        user_agent: uaInfo.ua,
        browser: uaInfo.browser,
        os: uaInfo.os,
        device_type: uaInfo.device_type,
        verification_source: 'SUPABASE_ADMIN',
        metadata_json: { ban_duration: banDuration, reason, revoked_by: uid },
      });

      await adminClient.from('audit_log').insert({
        entreprise_id: targetUser?.entreprise_id || null,
        user_id: uid,
        username: caller.nom_complet || caller.username,
        action: 'sa_pro_auth.BAN_USER',
        table_name: 'users',
        record_id: targetUserId,
        details: `Compte bloqué dans Supabase Auth + AYIFIN (${targetUser?.nom_complet || targetUserId}) : ${reason}`,
      });

      return jsonResp({ ok: true, banned_until: updAuth?.user?.banned_until || null });
    }

    if (action === 'unban_auth_user') {
      const targetUserId = String(body?.target_user_id || '').trim();
      const reactivateProfile = body?.reactivate_profile !== false;
      if (!targetUserId) return jsonResp({ error: 'target_user_id requis' }, 400);

      const { data: targetUser } = await adminClient
        .from('users')
        .select('id, entreprise_id, nom_complet, username, email, role')
        .eq('id', targetUserId)
        .maybeSingle();

      const { error: unbanErr } = await adminClient.auth.admin.updateUserById(targetUserId, {
        ban_duration: 'none',
      });
      if (unbanErr) return jsonResp({ error: unbanErr.message }, 400);

      if (reactivateProfile) {
        await adminClient.from('users').update({ actif: true }).eq('id', targetUserId);
      }

      await adminClient.from('sa_pro_auth_logs').insert({
        user_id: targetUserId,
        entreprise_id: targetUser?.entreprise_id || null,
        event_type: 'DEBLOCAGE_AUTH_ADMIN',
        success: true,
        email_masked: maskEmail(targetUser?.email),
        user_nom: targetUser?.nom_complet || targetUser?.username || null,
        user_role: targetUser?.role || null,
        ip_address: ip,
        ip_source: ipSource,
        user_agent: uaInfo.ua,
        browser: uaInfo.browser,
        os: uaInfo.os,
        device_type: uaInfo.device_type,
        verification_source: 'SUPABASE_ADMIN',
        metadata_json: { reactivate_profile: reactivateProfile, unbanned_by: uid },
      });

      await adminClient.from('audit_log').insert({
        entreprise_id: targetUser?.entreprise_id || null,
        user_id: uid,
        username: caller.nom_complet || caller.username,
        action: 'sa_pro_auth.UNBAN_USER',
        table_name: 'users',
        record_id: targetUserId,
        details: `Déblocage Supabase Auth effectué pour ${targetUser?.nom_complet || targetUserId}`,
      });

      return jsonResp({ ok: true });
    }

    if (action === 'audit_export') {
      const exportKind = String(body?.kind || 'CSV').slice(0, 60);
      await adminClient.from('sa_pro_auth_logs').insert({
        user_id: uid,
        entreprise_id: null,
        event_type: 'EXPORT_SECURITE',
        success: true,
        email_masked: emailMasked,
        email_hash: emailHash,
        user_nom: caller.nom_complet || caller.username,
        user_role: caller.role,
        ip_address: ip,
        ip_source: ipSource,
        user_agent: uaInfo.ua,
        browser: uaInfo.browser,
        os: uaInfo.os,
        device_type: uaInfo.device_type,
        verification_source: 'SUPABASE_ADMIN',
        metadata_json: { export_kind: exportKind, row_count: Number(body?.row_count || 0) },
      });
      return jsonResp({ ok: true });
    }

    return jsonResp({ error: `Action inconnue : ${action}` }, 400);
  } catch (err) {
    return jsonResp({ error: String((err as Error)?.message || err) }, 500);
  }
});
