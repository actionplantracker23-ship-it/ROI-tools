// Gestion des comptes par un administrateur : créer un compte (mot de passe provisoire), changer le mot de passe, supprimer.
// La clé de service reste côté serveur ; l'appelant doit être administrateur (table public.members).
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from 'npm:@supabase/supabase-js@2.49.1';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const ROLES = ['admin', 'editor', 'viewer', 'pending'];

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Méthode non autorisée' }, 405);
  try {
    const url = Deno.env.get('SUPABASE_URL')!;
    const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const admin = createClient(url, service, { auth: { persistSession: false } });

    // qui appelle ?
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data: who, error: whoErr } = await admin.auth.getUser(token);
    if (whoErr || !who.user) return json({ error: 'Non connecté' }, 401);
    const { data: me } = await admin.from('members').select('role').eq('user_id', who.user.id).maybeSingle();
    if (me?.role !== 'admin') return json({ error: 'Réservé aux administrateurs' }, 403);

    const body = await req.json();
    const units: string[] = Array.isArray(body.units) ? body.units.map(String) : [];
    const role = ROLES.includes(body.role) ? body.role : 'viewer';

    if (body.action === 'create') {
      const email = String(body.email ?? '').trim().toLowerCase();
      const password = String(body.password ?? '');
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: 'Adresse e-mail invalide' }, 400);
      if (password.length < 8) return json({ error: 'Mot de passe : 8 caractères minimum' }, 400);
      const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
      if (error) return json({ error: error.message }, 400);
      // la ligne members est créée par le déclencheur à l'inscription ; on fixe rôle, unités et nom
      const { error: e2 } = await admin.from('members').upsert({ user_id: data.user.id, email, role, units, name: String(body.name ?? '') });
      if (e2) return json({ error: e2.message }, 400);
      return json({ ok: true, user_id: data.user.id });
    }
    if (body.action === 'set_password') {
      const password = String(body.password ?? '');
      if (password.length < 8) return json({ error: 'Mot de passe : 8 caractères minimum' }, 400);
      const { error } = await admin.auth.admin.updateUserById(String(body.user_id), { password });
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true });
    }
    if (body.action === 'delete') {
      if (body.user_id === who.user.id) return json({ error: 'Vous ne pouvez pas supprimer votre propre compte' }, 400);
      const { error } = await admin.auth.admin.deleteUser(String(body.user_id));
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true });
    }
    return json({ error: 'Action inconnue' }, 400);
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
