/**
 * Mode partagé (Supabase) : connexion, attente de validation, chargement des données, puis l'application.
 * Sans configuration Supabase, l'application démarre directement en mode local.
 */
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { AppProvider, type CloudSession } from '../AppContext';
import { cloudEnabled, fetchAll, fromRows, loadPrefs, myRole, Snapshot, supabase, type Me } from '../lib/cloud';
import { getLang, setLang, t as tr } from '../i18n';
import type { Workspace } from '../types';
import { Button, Field, inputCls } from './ui';

type State =
  | { kind: 'checking' }
  | { kind: 'signedOut' }
  | { kind: 'pending'; email: string }
  | { kind: 'loading'; email: string; me: Me }
  | { kind: 'ready'; email: string; me: Me; ws: Workspace; snapshot: Snapshot }
  | { kind: 'error'; message: string };

export default function CloudGate({ children }: { children: ReactNode }) {
  if (!cloudEnabled) return <AppProvider>{children}</AppProvider>;
  return <Gate>{children}</Gate>;
}

function Gate({ children }: { children: ReactNode }) {
  const [st, setSt] = useState<State>({ kind: 'checking' });
  setLang(loadPrefs().lang ?? 'fr');

  const start = async () => {
    try {
      const { data } = await supabase!.auth.getSession();
      const email = data.session?.user.email ?? '';
      if (!data.session) return setSt({ kind: 'signedOut' });
      const me = await myRole();
      if (!me || me.role === 'pending') return setSt({ kind: 'pending', email });
      setSt({ kind: 'loading', email, me });
      const rows = await fetchAll();
      const ws = fromRows(rows, loadPrefs());
      const snapshot = new Snapshot();
      snapshot.reset(rows);
      setSt({ kind: 'ready', email, me, ws, snapshot });
    } catch (e: any) {
      setSt({ kind: 'error', message: e?.message ?? String(e) });
    }
  };

  useEffect(() => {
    void start();
    const { data } = supabase!.auth.onAuthStateChange((ev) => {
      if (ev === 'SIGNED_IN' || ev === 'SIGNED_OUT') void start();
    });
    return () => data.subscription.unsubscribe();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const signOut = () => { void supabase!.auth.signOut(); };
  const session = useMemo<CloudSession | undefined>(
    () => (st.kind === 'ready' ? { email: st.email, role: st.me.role, units: st.me.units, snapshot: st.snapshot, signOut } : undefined),
    [st], // eslint-disable-line react-hooks/exhaustive-deps
  );

  if (st.kind === 'ready') return <AppProvider key={st.email} initial={st.ws} session={session}>{children}</AppProvider>;
  return (
    <Screen>
      {st.kind === 'checking' && <p>{tr("Connexion…")}</p>}
      {st.kind === 'loading' && <p>{tr("Chargement des données…")}</p>}
      {st.kind === 'signedOut' && <Login />}
      {st.kind === 'pending' && (
        <div className="space-y-3">
          <p>{tr("Compte {0} créé. Un administrateur doit valider votre accès (Paramètres → Membres).", { 0: st.email })}</p>
          <div className="flex gap-2"><Button onClick={() => void start()}>{tr("Réessayer")}</Button><Button variant="ghost" onClick={signOut}>{tr("Se déconnecter")}</Button></div>
        </div>
      )}
      {st.kind === 'error' && (
        <div className="space-y-3">
          <p className="text-rag-red">{tr("Impossible de charger les données : {0}", { 0: st.message })}</p>
          <div className="flex gap-2"><Button onClick={() => void start()}>{tr("Réessayer")}</Button><Button variant="ghost" onClick={signOut}>{tr("Se déconnecter")}</Button></div>
        </div>
      )}
    </Screen>
  );
}

function Screen({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen bg-white">
      <header className="bg-brand-600 px-5 py-3 text-[21px] tracking-wide text-white">{tr("Plan de travail")}</header>
      <main className="mx-auto mt-16 max-w-md rounded-2xl border border-[#e5e8ec] px-6 py-6 text-[16px] shadow-sm">{children}</main>
    </div>
  );
}

function Login() {
  const [mode, setMode] = useState<'in' | 'up' | 'reset'>('in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [, rerender] = useState(0);
  const redirect = window.location.origin + window.location.pathname;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setMsg(null);
    try {
      if (mode === 'in') {
        const { error } = await supabase!.auth.signInWithPassword({ email, password });
        if (error) throw error;
      } else if (mode === 'up') {
        const { data, error } = await supabase!.auth.signUp({ email, password, options: { emailRedirectTo: redirect } });
        if (error) throw error;
        if (!data.session) setMsg({ ok: true, text: tr("Compte créé : confirmez votre adresse via le lien reçu par e-mail, puis connectez-vous.") });
      } else {
        const { error } = await supabase!.auth.resetPasswordForEmail(email, { redirectTo: redirect });
        if (error) throw error;
        setMsg({ ok: true, text: tr("E-mail de réinitialisation envoyé.") });
      }
    } catch (err: any) {
      setMsg({ ok: false, text: err?.message ?? String(err) });
    } finally { setBusy(false); }
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-[24px] font-semibold text-brand-600">{mode === 'up' ? tr("Créer un compte") : mode === 'reset' ? tr("Mot de passe oublié") : tr("Connexion")}</h1>
        <div className="flex rounded-full border border-[#d5dbe1] p-0.5 text-[13px]">
          {(['fr', 'en'] as const).map((l) => (
            <button type="button" key={l} onClick={() => { setLang(l); try { localStorage.setItem('plan-de-travail.prefs', JSON.stringify({ ...loadPrefs(), lang: l })); } catch { /* */ } setMsg(null); rerender((n) => n + 1); }}
              className={`rounded-full px-2 py-0.5 font-semibold ${getLang() === l ? 'bg-brand-600 text-white' : 'text-[#6D6E71]'}`}>{l.toUpperCase()}</button>
          ))}
        </div>
      </div>
      <Field label={tr("Adresse e-mail")}><input type="email" required autoComplete="email" className={inputCls} value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
      {mode !== 'reset' && (
        <Field label={tr("Mot de passe")}><input type="password" required minLength={6} autoComplete={mode === 'up' ? 'new-password' : 'current-password'} className={inputCls} value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
      )}
      {msg && <p className={msg.ok ? 'text-[#2E9E4F]' : 'text-rag-red'}>{msg.text}</p>}
      <Button type="submit" variant="primary" disabled={busy} className="w-full">{mode === 'up' ? tr("Créer le compte") : mode === 'reset' ? tr("Envoyer le lien") : tr("Se connecter")}</Button>
      <div className="flex justify-between text-[14px] text-brand-600">
        <button type="button" className="hover:underline" onClick={() => { setMode(mode === 'up' ? 'in' : 'up'); setMsg(null); }}>{mode === 'up' ? tr("J’ai déjà un compte") : tr("Créer un compte")}</button>
        {mode !== 'reset' && <button type="button" className="hover:underline" onClick={() => { setMode('reset'); setMsg(null); }}>{tr("Mot de passe oublié ?")}</button>}
      </div>
    </form>
  );
}
