// Supabase Edge Function : admin-create-user
// Permet à un SUPERADMIN ou ADMIN authentifié de créer un utilisateur sans jamais exposer service_role côté navigateur.
// Déploiement : supabase functions deploy admin-create-user

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const url = Deno.env.get('SUPABASE_URL')!;
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const authHeader = req.headers.get('Authorization') || '';

    const userClient = createClient(url, anonKey, { global: { headers: { Authorization: authHeader } } });
    const adminClient = createClient(url, serviceKey);

    const { data: authData, error: authErr } = await userClient.auth.getUser();
    if (authErr || !authData?.user) {
      return new Response(JSON.stringify({ error: 'Non authentifié' }), { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    const { data: caller } = await adminClient.from('users').select('*').eq('id', authData.user.id).maybeSingle();
    if (!caller || !caller.actif || !['SUPERADMIN', 'ADMIN'].includes(caller.role)) {
      return new Response(JSON.stringify({ error: 'Action réservée au SUPERADMIN ou ADMIN' }), { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    const body = await req.json();
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const role = String(body.role || 'AGENT');
    const entrepriseId = caller.role === 'SUPERADMIN' ? (body.entreprise_id || null) : caller.entreprise_id;

    if (!email || password.length < 8) {
      return new Response(JSON.stringify({ error: 'Email valide et mot de passe >= 8 caractères requis.' }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }
    if (!['ADMIN', 'AGENT', 'CAISSIER'].includes(role)) {
      return new Response(JSON.stringify({ error: 'Rôle invalide' }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    const { data: ent } = await adminClient.from('entreprises').select('max_users, actif').eq('id', entrepriseId).single();
    if (!ent || !ent.actif) {
      return new Response(JSON.stringify({ error: 'Entreprise introuvable ou inactive' }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }
    const { count } = await adminClient.from('users').select('*', { count: 'exact', head: true }).eq('entreprise_id', entrepriseId).eq('actif', true);
    if ((count || 0) >= ent.max_users) {
      return new Response(JSON.stringify({ error: `Limite d'utilisateurs atteinte (${ent.max_users})` }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    const { data: created, error: createErr } = await adminClient.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    if (createErr || !created.user) {
      return new Response(JSON.stringify({ error: createErr?.message || 'Erreur création auth' }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    const { error: profErr } = await adminClient.from('users').insert({
      id: created.user.id,
      entreprise_id: entrepriseId,
      username: String(body.username || email.split('@')[0]),
      nom_complet: body.nom_complet || null,
      email,
      telephone: body.telephone || null,
      role,
      actif: true,
    });
    if (profErr) {
      await adminClient.auth.admin.deleteUser(created.user.id);
      return new Response(JSON.stringify({ error: profErr.message }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    await adminClient.from('audit_log').insert({
      entreprise_id: entrepriseId,
      user_id: caller.id,
      username: caller.nom_complet || caller.username,
      action: 'users.INSERT.EDGE',
      table_name: 'users',
      record_id: created.user.id,
      details: `Utilisateur créé via Edge Function : ${body.nom_complet || email} (${role})`,
    });

    return new Response(JSON.stringify({ user_id: created.user.id }), { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err?.message || err) }), { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  }
});
