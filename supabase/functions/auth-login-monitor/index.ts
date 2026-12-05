// Supabase Edge Function : auth-login-monitor
// Point d'entrée sécurisé de connexion AYIFIN :
// - Vérifie les identifiants auprès de Supabase Auth réel (signInWithPassword)
// - Collecte l'adresse IP réelle depuis les en-têtes serveur et parse le User-Agent
// - Enregistre l'événement (CONNEXION_REUSSIE / CONNEXION_ECHOUEE) dans sa_pro_auth_logs
// - Crée la session observée vérifiée dans sa_pro_auth_sessions
// - Évalue les règles d'activité suspecte (échecs successifs, nouvelle IP, multi-comptes/IP, multi-sessions)
// - Ne journalise JAMAIS les mots de passe, access_token ou refresh_token.
//
// Déploiement requis : supabase functions deploy auth-login-monitor --no-verify-jwt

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

function maskEmail(email: string): string {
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

function classifyAuthFailure(message: string): { code: string; publicMsg: string; status?: number } {
  const m = String(message || '').toLowerCase();
  if (m.includes('legacy api keys') || m.includes('invalid api key')) {
    return {
      code: 'CONFIG_CLE_API_EDGE',
      publicMsg: 'Clé API Edge Function invalide ou Legacy désactivée.',
      status: 500,
    };
  }
  if (m.includes('banned') || m.includes('suspend')) {
    return {
      code: 'COMPTE_BANNI_AUTH',
      publicMsg: 'Accès suspendu par la sécurité. Contactez un administrateur.',
    };
  }
  if (m.includes('email not confirmed')) {
    return {
      code: 'EMAIL_NON_CONFIRME',
      publicMsg: 'Email ou mot de passe incorrect.',
    };
  }
  if (m.includes('rate limit') || m.includes('too many')) {
    return {
      code: 'RATE_LIMIT_AUTH',
      publicMsg: 'Trop de tentatives. Veuillez patienter avant de réessayer.',
    };
  }
  return {
    code: 'IDENTIFIANTS_INVALIDES',
    publicMsg: 'Email ou mot de passe incorrect.',
  };
}

async function upsertOrCreateAlert(
  // deno-lint-ignore no-explicit-any
  adminClient: any,
  params: {
    user_id?: string | null;
    entreprise_id?: string | null;
    session_id?: string | null;
    rule_code: string;
    severite: 'FAIBLE' | 'MOYENNE' | 'ELEVEE' | 'CRITIQUE';
    titre: string;
    details: string;
    ip_address?: string | null;
    email_masked?: string | null;
  },
) {
  try {
    const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    let q = adminClient
      .from('sa_pro_auth_alerts')
      .select('id, occurrence_count')
      .eq('rule_code', params.rule_code)
      .in('statut', ['OUVERTE', 'EN_ANALYSE'])
      .gte('created_at', since)
      .limit(1);

    if (params.user_id) q = q.eq('user_id', params.user_id);
    else if (params.email_masked) q = q.eq('email_masked', params.email_masked);
    if (params.ip_address) q = q.eq('ip_address', params.ip_address);

    const { data: existing } = await q.maybeSingle();
    if (existing?.id) {
      await adminClient
        .from('sa_pro_auth_alerts')
        .update({
          occurrence_count: (existing.occurrence_count || 1) + 1,
          details: params.details,
          severite: params.severite,
        })
        .eq('id', existing.id);
      return;
    }

    await adminClient.from('sa_pro_auth_alerts').insert({
      user_id: params.user_id || null,
      entreprise_id: params.entreprise_id || null,
      session_id: params.session_id || null,
      rule_code: params.rule_code,
      severite: params.severite,
      statut: 'OUVERTE',
      titre: params.titre,
      details: params.details,
      ip_address: params.ip_address || null,
      email_masked: params.email_masked || null,
      occurrence_count: 1,
    });
  } catch {
    // Non bloquant : les tables sa_pro_auth_* peuvent ne pas encore être migrées
  }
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
    const serviceKey = Deno.env.get('AYIFIN_SERVICE_ROLE_KEY') || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

    const body = await req.json().catch(() => ({}));
    const email = String(body?.email || '').trim().toLowerCase();
    const password = String(body?.password || '');

    if (!email || !password || !email.includes('@')) {
      return jsonResp({ error: 'Email et mot de passe obligatoires.' }, 400);
    }

    const { ip, source: ipSource } = extractClientIp(req);
    const uaInfo = parseUserAgent(req.headers.get('user-agent'));
    const emailMasked = maskEmail(email);
    const emailHash = await sha256Hex(email);

    const anonClient = createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const adminClient = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // Charger les réglages de détection (avec valeurs par défaut si table absente)
    const { data: settingsRow } = await adminClient
      .from('sa_pro_auth_settings')
      .select('*')
      .eq('id', 'default')
      .maybeSingle()
      .then((r) => r, () => ({ data: null }));

    const settings = {
      failed_attempts_threshold: settingsRow?.failed_attempts_threshold ?? 5,
      failed_window_minutes: settingsRow?.failed_window_minutes ?? 15,
      multi_account_ip_threshold: settingsRow?.multi_account_ip_threshold ?? 3,
      alert_new_ip: settingsRow?.alert_new_ip ?? true,
      alert_multi_session: settingsRow?.alert_multi_session ?? true,
    };

    // Authentification réelle auprès de Supabase Auth (GoTrue)
    const { data: authData, error: authErr } = await anonClient.auth.signInWithPassword({
      email,
      password,
    });

    if (authErr || !authData?.session || !authData?.user) {
      const fail = classifyAuthFailure(authErr?.message || '');
      if (fail.status === 500) {
        return jsonResp({ error: `${fail.publicMsg} (${authErr?.message || ''})`, code: fail.code }, 500);
      }

      // Rapprochement interne (uniquement pour audit SUPERADMIN, jamais exposé dans la réponse HTTP)
      const { data: matchedUser } = await adminClient
        .from('users')
        .select('id, entreprise_id, nom_complet, username, role')
        .eq('email', email)
        .maybeSingle()
        .then((r) => r, () => ({ data: null }));

      await adminClient.from('sa_pro_auth_logs').insert({
        user_id: matchedUser?.id || null,
        entreprise_id: matchedUser?.entreprise_id || null,
        event_type: 'CONNEXION_ECHOUEE',
        success: false,
        email_masked: emailMasked,
        email_hash: emailHash,
        user_nom: matchedUser ? (matchedUser.nom_complet || matchedUser.username) : null,
        user_role: matchedUser?.role || null,
        ip_address: ip,
        ip_source: ipSource,
        user_agent: uaInfo.ua,
        browser: uaInfo.browser,
        os: uaInfo.os,
        device_type: uaInfo.device_type,
        failure_reason: fail.code,
        verification_source: 'EDGE_FUNCTION',
        metadata_json: {
          account_matched: Boolean(matchedUser),
        },
      }).then(() => {}, () => {});

      // Détection d'attaques / échecs répétitifs dans la fenêtre configurée
      const windowStart = new Date(Date.now() - settings.failed_window_minutes * 60 * 1000).toISOString();
      const { count: failCountByEmail } = await adminClient
        .from('sa_pro_auth_logs')
        .select('id', { count: 'exact', head: true })
        .eq('event_type', 'CONNEXION_ECHOUEE')
        .eq('email_hash', emailHash)
        .gte('created_at', windowStart)
        .then((r) => r, () => ({ count: 0 }));

      if ((failCountByEmail || 0) >= settings.failed_attempts_threshold) {
        await upsertOrCreateAlert(adminClient, {
          user_id: matchedUser?.id || null,
          entreprise_id: matchedUser?.entreprise_id || null,
          rule_code: matchedUser ? 'ECHECS_SUCCESSIFS' : 'COMPTE_INEXISTANT_REPETE',
          severite: (failCountByEmail || 0) >= settings.failed_attempts_threshold * 2 ? 'CRITIQUE' : 'ELEVEE',
          titre: matchedUser
            ? `Échecs de connexion répétés (${emailMasked})`
            : `Tentatives répétées sur compte inconnu (${emailMasked})`,
          details: `${failCountByEmail} tentatives échouées en ${settings.failed_window_minutes} min depuis IP ${ip || 'inconnue'} (${uaInfo.browser} / ${uaInfo.os}).`,
          ip_address: ip,
          email_masked: emailMasked,
        });
      }

      if (ip) {
        const { count: failCountByIp } = await adminClient
          .from('sa_pro_auth_logs')
          .select('id', { count: 'exact', head: true })
          .eq('event_type', 'CONNEXION_ECHOUEE')
          .eq('ip_address', ip)
          .gte('created_at', windowStart)
          .then((r) => r, () => ({ count: 0 }));

        if ((failCountByIp || 0) >= settings.failed_attempts_threshold) {
          await upsertOrCreateAlert(adminClient, {
            user_id: matchedUser?.id || null,
            entreprise_id: matchedUser?.entreprise_id || null,
            rule_code: 'ECHECS_SUCCESSIFS',
            severite: 'ELEVEE',
            titre: `Rafale d'échecs depuis l'IP ${ip}`,
            details: `${failCountByIp} échecs enregistrés depuis ${ip} au cours des ${settings.failed_window_minutes} dernières minutes.`,
            ip_address: ip,
            email_masked: emailMasked,
          });
        }
      }

      return jsonResp({ error: fail.publicMsg, code: fail.code }, 401);
    }

    // Authentification réussie
    const uid = authData.user.id;
    const { data: profile } = await adminClient
      .from('users')
      .select('id, entreprise_id, nom_complet, username, email, role, actif')
      .eq('id', uid)
      .maybeSingle()
      .then((r) => r, () => ({ data: null }));

    // Créer la session observée AYIFIN vérifiée par Edge Function
    const { data: createdSession } = await adminClient
      .from('sa_pro_auth_sessions')
      .insert({
        user_id: uid,
        entreprise_id: profile?.entreprise_id || null,
        user_nom: profile?.nom_complet || profile?.username || emailMasked,
        user_email: profile?.email || email,
        user_role: profile?.role || 'INCONNU',
        ip_address: ip,
        user_agent: uaInfo.ua,
        browser: uaInfo.browser,
        os: uaInfo.os,
        device_type: uaInfo.device_type,
        statut: 'ACTIVE',
        verification_level: 'VERIFIEE_EDGE',
      })
      .select('id')
      .maybeSingle()
      .then((r) => r, () => ({ data: null }));

    const ayifinSessionId = createdSession?.id || null;

    await adminClient.from('sa_pro_auth_logs').insert({
      user_id: uid,
      entreprise_id: profile?.entreprise_id || null,
      session_id: ayifinSessionId,
      event_type: 'CONNEXION_REUSSIE',
      success: true,
      email_masked: emailMasked,
      email_hash: emailHash,
      user_nom: profile?.nom_complet || profile?.username || null,
      user_role: profile?.role || null,
      ip_address: ip,
      ip_source: ipSource,
      user_agent: uaInfo.ua,
      browser: uaInfo.browser,
      os: uaInfo.os,
      device_type: uaInfo.device_type,
      failure_reason: null,
      verification_source: 'EDGE_FUNCTION',
      metadata_json: {
        profile_actif: profile?.actif ?? null,
      },
    }).then(() => {}, () => {});

    // Détection d'anomalies post-connexion réussie (non bloquante)
    if (settings.alert_new_ip && ip) {
      const { data: prevIpLogs } = await adminClient
        .from('sa_pro_auth_logs')
        .select('ip_address')
        .eq('user_id', uid)
        .eq('event_type', 'CONNEXION_REUSSIE')
        .not('ip_address', 'is', null)
        .limit(50)
        .then((r) => r, () => ({ data: [] }));

      const priorIps = new Set(
        (prevIpLogs || []).map((x: { ip_address?: string }) => x.ip_address).filter(Boolean),
      );
      if (priorIps.size > 1 && !priorIps.has(ip)) {
        await upsertOrCreateAlert(adminClient, {
          user_id: uid,
          entreprise_id: profile?.entreprise_id || null,
          session_id: ayifinSessionId,
          rule_code: 'NOUVELLE_IP',
          severite: 'MOYENNE',
          titre: `Nouvelle adresse IP détectée (${profile?.nom_complet || emailMasked})`,
          details: `Connexion réussie depuis une nouvelle IP ${ip} (${uaInfo.browser} / ${uaInfo.os}).`,
          ip_address: ip,
          email_masked: emailMasked,
        });
      }
    }

    if (ip) {
      const oneHourAgo = new Date(Date.now() - 3600 * 1000).toISOString();
      const { data: ipUsers } = await adminClient
        .from('sa_pro_auth_logs')
        .select('user_id')
        .eq('ip_address', ip)
        .eq('event_type', 'CONNEXION_REUSSIE')
        .gte('created_at', oneHourAgo)
        .not('user_id', 'is', null)
        .limit(100)
        .then((r) => r, () => ({ data: [] }));

      const distinctUsers = new Set((ipUsers || []).map((r: { user_id: string }) => r.user_id));
      if (distinctUsers.size >= settings.multi_account_ip_threshold) {
        await upsertOrCreateAlert(adminClient, {
          user_id: uid,
          entreprise_id: profile?.entreprise_id || null,
          session_id: ayifinSessionId,
          rule_code: 'MULTI_COMPTES_MEME_IP',
          severite: 'MOYENNE',
          titre: `Plusieurs comptes connectés depuis la même IP (${ip})`,
          details: `${distinctUsers.size} comptes distincts se sont connectés depuis ${ip} en 1 heure (peut correspondre à un réseau partagé d'agence).`,
          ip_address: ip,
          email_masked: emailMasked,
        });
      }
    }

    if (settings.alert_multi_session) {
      const { data: activeSess } = await adminClient
        .from('sa_pro_auth_sessions')
        .select('id, ip_address, browser, os')
        .eq('user_id', uid)
        .eq('statut', 'ACTIVE')
        .limit(10)
        .then((r) => r, () => ({ data: [] }));

      if ((activeSess || []).length >= 2) {
        const distinctDevices = new Set(
          (activeSess || []).map((s: { ip_address?: string; browser?: string; os?: string }) =>
            `${s.ip_address || ''}|${s.browser || ''}|${s.os || ''}`),
        );
        if (distinctDevices.size >= 2) {
          await upsertOrCreateAlert(adminClient, {
            user_id: uid,
            entreprise_id: profile?.entreprise_id || null,
            session_id: ayifinSessionId,
            rule_code: 'MULTI_SESSIONS',
            severite: 'MOYENNE',
            titre: `Sessions simultanées multiples (${profile?.nom_complet || emailMasked})`,
            details: `${activeSess.length} sessions actives observées sur ${distinctDevices.size} appareil(s)/IP distinct(s).`,
            ip_address: ip,
            email_masked: emailMasked,
          });
        }
      }
    }

    // Détection de réussite juste après une rafale d'échecs
    const failWindowStart = new Date(Date.now() - settings.failed_window_minutes * 60 * 1000).toISOString();
    const { count: recentFails } = await adminClient
      .from('sa_pro_auth_logs')
      .select('id', { count: 'exact', head: true })
      .eq('email_hash', emailHash)
      .eq('event_type', 'CONNEXION_ECHOUEE')
      .gte('created_at', failWindowStart)
      .then((r) => r, () => ({ count: 0 }));

    if ((recentFails || 0) >= settings.failed_attempts_threshold) {
      await upsertOrCreateAlert(adminClient, {
        user_id: uid,
        entreprise_id: profile?.entreprise_id || null,
        session_id: ayifinSessionId,
        rule_code: 'ACTIVITE_INHABITUELLE',
        severite: 'ELEVEE',
        titre: `Connexion réussie après ${recentFails} échecs (${profile?.nom_complet || emailMasked})`,
        details: `Une connexion a réussi après ${recentFails} tentatives échouées en ${settings.failed_window_minutes} min (IP ${ip || 'inconnue'}).`,
        ip_address: ip,
        email_masked: emailMasked,
      });
    }

    return jsonResp({
      session: authData.session,
      user: authData.user,
      ayifin_session_id: ayifinSessionId,
      verified_by_edge: true,
    });
  } catch (err) {
    return jsonResp({ error: String((err as Error)?.message || err) }, 500);
  }
});
