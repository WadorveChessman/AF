// AYIFIN 8.0 — Connecteur Supabase (compatible v4.2 + migrations progressives v8)
// La clé "publishable/anon" est publique par conception : la sécurité repose sur le RLS de la base.

export const SUPABASE_URL = 'https://urrnnbjdoroibkixoenu.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_ZsZ9FrSLGXZ6azZOkm2yNQ_BRss85d5';

export let sb = null;
let sbTmp = null;

export function initSupabase() {
  if (typeof window.supabase === 'undefined') {
    console.warn('SDK Supabase non chargé (mode hors ligne possible si cache disponible)');
    return false;
  }
  sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });
  sbTmp = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: 'ayf-tmp' },
  });
  return true;
}

let edgeLoginMonitorStatus = 'UNKNOWN';

export function getEdgeLoginStatus() {
  return edgeLoginMonitorStatus;
}

export async function sbSignIn(email, password) {
  if (!sb) throw new Error('Supabase non initialisé');

  // 1. Tenter la connexion via l'Edge Function auth-login-monitor (journalisation IP/UA + alertes serveur)
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/auth-login-monitor`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
      },
      body: JSON.stringify({ email, password }),
    });

    if (res.status !== 404 && res.status !== 502 && res.status !== 503) {
      const payload = await res.json().catch(() => ({}));
      const isEdgeAuthRejection = res.status < 500 && (Boolean(payload?.code) || res.status === 400);
      if (!res.ok) {
        if (isEdgeAuthRejection) {
          edgeLoginMonitorStatus = 'ACTIVE';
          throw new Error(payload?.error || 'Email ou mot de passe incorrect.');
        }
        // Ex. 401 "Invalid JWT" de la passerelle Supabase si --no-verify-jwt a été oublié : ne pas bloquer la connexion
        edgeLoginMonitorStatus = 'NO_VERIFY_JWT_MISSING';
      } else if (payload?.session?.access_token && payload?.session?.refresh_token) {
        const { data: setData, error: setErr } = await sb.auth.setSession({
          access_token: payload.session.access_token,
          refresh_token: payload.session.refresh_token,
        });
        if (setErr) throw setErr;
        try {
          if (payload.ayifin_session_id) {
            sessionStorage.setItem('ayf_auth_sec_sid', String(payload.ayifin_session_id));
            sessionStorage.setItem('ayf_auth_sec_edge_verified', '1');
          }
        } catch { /* ignore */ }
        edgeLoginMonitorStatus = 'ACTIVE';
        return { ...setData, ayifin_session_id: payload.ayifin_session_id || null, verifiedByEdge: true };
      }
    }
    edgeLoginMonitorStatus = 'FALLBACK';
  } catch (err) {
    // Si l'erreur provient d'un rejet explicite d'identifiants (401/400/403), ne jamais contourner
    if (edgeLoginMonitorStatus === 'ACTIVE') throw err;
    edgeLoginMonitorStatus = 'FALLBACK';
  }

  // 2. Repli transparent uniquement si auth-login-monitor n'est pas encore déployée sur Supabase
  const { data, error } = await sb.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return data;
}

export async function sbSignOut() {
  if (sb) {
    try { await sb.auth.signOut(); } catch { /* ignore */ }
  }
}

export async function sbGetSession() {
  if (!sb) return null;
  try {
    const { data } = await sb.auth.getSession();
    return data?.session || null;
  } catch {
    return null;
  }
}

export function sbOnAuth(cb) {
  if (sb) sb.auth.onAuthStateChange((ev, s) => cb(ev, s));
}

export async function sbResetPw(email) {
  const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
  if (error) throw error;
}

export async function sbUpdatePw(pw) {
  const { error } = await sb.auth.updateUser({ password: pw });
  if (error) throw error;
}

// Crée un compte d'authentification SANS toucher à la session courante (utilise Edge Function si déployée, sinon signUp client isolé)
export async function sbCreateAuthUser(email, password, profileArgs = null) {
  if (profileArgs && sb) {
    try {
      const { data, error } = await sb.functions.invoke('admin-create-user', {
        body: { email, password, ...profileArgs },
      });
      if (!error && data?.user_id) {
        return { userId: data.user_id, profileCreatedByEdge: true };
      }
    } catch { /* fallback to sbTmp signUp if Edge Function is not deployed yet */ }
  }
  if (!sbTmp) throw new Error('Supabase non initialisé');
  const { data, error } = await sbTmp.auth.signUp({ email, password });
  if (error) throw error;
  if (!data.user || (data.user.identities && data.user.identities.length === 0)) {
    throw new Error('Cet email est déjà utilisé.');
  }
  try { await sbTmp.auth.signOut({ scope: 'local' }); } catch { /* ignore */ }
  return { userId: data.user.id, profileCreatedByEdge: false };
}

export async function sbRpc(name, args) {
  if (!sb) throw new Error('Supabase non initialisé');
  const { data, error } = await sb.rpc(name, args || {});
  if (error) throw error;
  return data;
}

export async function sbLoadProfile(uid) {
  const { data, error } = await sb.from('users').select('*, entreprises(*)').eq('id', uid).maybeSingle();
  if (error) throw error;
  return data;
}

export async function sbFetchAll(table, build) {
  const size = 1000;
  let from = 0;
  let all = [];
  for (;;) {
    let q = sb.from(table).select('*');
    if (build) q = build(q);
    const { data, error } = await q.order('id').range(from, from + size - 1);
    if (error) throw error;
    all = all.concat(data || []);
    if (!data || data.length < size) break;
    from += size;
  }
  return all;
}

// Requête gracieuse pour tables v8 optionnelles (ne casse pas la base v4.2 avant application des migrations)
export async function sbFetchOptional(table, build) {
  try {
    let q = sb.from(table).select('*');
    if (build) q = build(q);
    const { data, error } = await q.order('created_at', { ascending: false }).limit(500);
    if (error) return [];
    return data || [];
  } catch {
    return [];
  }
}

export async function sbLoadAll(entId, isAdmin) {
  const tables = ['clients', 'comptes', 'depots', 'retraits', 'transactions', 'prets', 'echeances', 'paiements_pret', 'garanties', 'types_compte', 'types_pret'];
  const res = await Promise.all(tables.map(t => sbFetchAll(t, q => q.eq('entreprise_id', entId))));
  const out = {};
  tables.forEach((t, i) => { out[t] = res[i]; });

  const [n, cl, docs, ags] = await Promise.all([
    sb.from('notifications').select('*').eq('entreprise_id', entId).order('created_at', { ascending: false }).limit(150),
    sbFetchOptional('clotures_caisse', q => q.eq('entreprise_id', entId)),
    sbFetchOptional('client_documents', q => q.eq('entreprise_id', entId)),
    sbFetchOptional('agences', q => q.eq('entreprise_id', entId)),
  ]);
  out.notifications = n.data || [];
  out.clotures_caisse = cl;
  out.client_documents = docs;
  out.agences = ags;

  // Charger les utilisateurs de l'entreprise (Admin complet, autres rôles si autorisés)
  if (isAdmin) {
    out.users = await sbFetchAll('users', q => q.eq('entreprise_id', entId));
    const a = await sb.from('audit_log').select('*').eq('entreprise_id', entId).order('created_at', { ascending: false }).limit(300);
    out.audit = a.data || [];
  } else {
    try {
      out.users = await sbFetchAll('users', q => q.eq('entreprise_id', entId));
    } catch {
      out.users = [];
    }
    out.audit = [];
  }
  return out;
}

export async function sbLoadSuper() {
  const entreprises = await sbRpc('sa_overview');
  const users = await sbFetchAll('users');
  const a = await sb.from('audit_log').select('*').order('created_at', { ascending: false }).limit(300);
  return { entreprises: entreprises || [], users, audit: a.data || [] };
}

export function sbSubscribe(entId, onChange) {
  if (!sb) return null;
  try {
    const ch = sb.channel('ayifin-' + entId);
    ['clients', 'comptes', 'depots', 'retraits', 'transactions', 'prets', 'echeances', 'paiements_pret', 'garanties', 'notifications', 'users', 'types_compte', 'types_pret']
      .forEach(t => ch.on('postgres_changes', { event: '*', schema: 'public', table: t, filter: `entreprise_id=eq.${entId}` }, p => onChange(t, p)));
    ch.on('postgres_changes', { event: '*', schema: 'public', table: 'entreprises', filter: `id=eq.${entId}` }, p => onChange('entreprises', p));
    ch.subscribe();
    return ch;
  } catch (e) {
    console.warn('sbSubscribe:', e);
    return null;
  }
}

export async function sbUploadPublic(bucket, path, file) {
  if (file.size > 2 * 1024 * 1024) throw new Error('Image trop lourde (2 Mo maximum).');
  const { error } = await sb.storage.from(bucket).upload(path, file, { upsert: true, contentType: file.type });
  if (error) throw error;
  return sb.storage.from(bucket).getPublicUrl(path).data.publicUrl;
}

// Stockage privé sécurisé avec URL signée temporaire (pour pièces justificatives clients)
export async function sbUploadPrivate(bucket, path, file) {
  if (file.size > 5 * 1024 * 1024) throw new Error('Fichier trop lourd (5 Mo maximum).');
  const { error } = await sb.storage.from(bucket).upload(path, file, { upsert: false, contentType: file.type });
  if (error) throw error;
  return path;
}

export async function sbSignedUrl(bucket, path, expiresIn = 120) {
  const { data, error } = await sb.storage.from(bucket).createSignedUrl(path, expiresIn);
  if (error) throw error;
  return data.signedUrl;
}

// SUPERADMIN RPCs
export const sbDeleteEntreprise = entId => sbRpc('sa_delete_entreprise', { p_id: entId });
export const sbApplyPlan = (entId, plan, dureeMois, prix, maxUsers) =>
  sbRpc('sa_apply_plan', {
    p_entreprise: entId,
    p_plan: plan,
    p_duree_mois: dureeMois ?? null,
    p_prix: prix ?? null,
    p_max_users: maxUsers ?? null,
  });
export const sbContratsAlertes = () => sbRpc('sa_contrats_alertes');
export const sbSuspendExpired = () => sbRpc('sa_suspend_expired');
export const sbContratHistorique = entId => sbRpc('sa_contrat_historique', { p_entreprise: entId });
