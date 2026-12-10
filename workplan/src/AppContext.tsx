import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { setLang } from './i18n';
import { computePlan, type PlanView } from './lib/calc';
import { loadWorkspace, saveWorkspace, STORAGE_KEY } from './lib/storage';
import { applyRemote, canWrite, changedRows, fetchAll, fromRows, loadPrefs, pushDiff, savePrefs, supabase, type Role, type Row, type Snapshot } from './lib/cloud';
import { t as tr } from './i18n';
import { EMPTY_FILTER, type TaskFilter } from './lib/wbs';
import type { Plan, Quarter, Unit, Workspace } from './types';

interface Ctx {
  ws: Workspace;
  /** Applique une modification ; enregistrement automatique. */
  update: (fn: (ws: Workspace) => Workspace, message?: string) => void;
  replaceAll: (ws: Workspace) => void;
  plan: Plan | null;
  view: PlanView | null;
  quarter: Quarter;
  setQuarter: (q: Quarter) => void;
  unit: (id: string) => Unit | undefined;
  /** Filtre des tâches partagé par toutes les vues (liste, Gantt, Kanban…). */
  filter: TaskFilter;
  setFilter: (f: TaskFilter) => void;
  notice: string | null;
  notify: (m: string) => void;
  error: string | null;
  setError: (e: string | null) => void;
  /** Mode partagé (Supabase) : null en mode local. */
  cloud: CloudInfo | null;
}

export interface CloudSession { email: string; role: Role; units: string[]; snapshot: Snapshot; signOut: () => void }
export interface CloudInfo extends Omit<CloudSession, 'snapshot'> { status: 'saved' | 'saving' | 'error'; unitNames: string }

const C = createContext<Ctx | null>(null);

export function AppProvider({ children, initial, session }: { children: ReactNode; initial?: Workspace; session?: CloudSession }) {
  const [ws, setWs] = useState<Workspace>(() => initial ?? loadWorkspace());
  const [quarter, setQuarter] = useState<Quarter>(ws.settings.currentQuarter);
  const [notice, setNotice] = useState<string | null>(null);
  const [filter, setFilter] = useState<TaskFilter>(EMPTY_FILTER);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<number>();
  const dirty = useRef(false);

  const [status, setStatus] = useState<CloudInfo['status']>('saved');
  const pushing = useRef<Promise<void>>(Promise.resolve());

  // mode partagé : envoi des seules lignes modifiées vers Supabase (regroupé toutes les 400 ms)
  useEffect(() => {
    if (!session) return;
    savePrefs(ws);
    const id = window.setTimeout(() => {
      let { upserts, deletes } = session.snapshot.diff(ws);
      if (session.role !== 'admin' && !(session.role === 'editor' && !session.units.length)) {
        // droits limités : on n'envoie que ce que le compte peut modifier (le reste ne serait que refusé)
        const me = { role: session.role, units: session.units };
        upserts.filter((r) => !canWrite(me, ws, r)).forEach((r) => session.snapshot.set(r));
        // une suppression se juge sur l'état d'avant (la tâche supprimée porte encore son pays)
        const gone = (c: string) => deletes.filter((r) => r.collection === c).map((r) => r.data);
        const before = { ...ws, activities: [...ws.activities, ...gone('activities')], indicators: [...ws.indicators, ...gone('indicators')] };
        deletes.filter((r) => !canWrite(me, before, r)).forEach((r) => session.snapshot.delete(r));
        upserts = upserts.filter((r) => canWrite(me, ws, r));
        deletes = deletes.filter((r) => canWrite(me, before, r));
      }
      if (!upserts.length && !deletes.length) return;
      setStatus('saving');
      pushing.current = pushing.current.then(async () => {
        try {
          await pushDiff(upserts, deletes);
          upserts.forEach((r) => session.snapshot.set(r));
          deletes.forEach((r) => session.snapshot.delete(r));
          setStatus('saved');
        } catch (e: any) {
          setStatus('error');
          if (e?.code === '42501') {
            // refus des règles d'accès : on revient à l'état du serveur
            setError(tr("Modification refusée : vos droits ne permettent pas de modifier cet élément."));
            try { const rows = await fetchAll(); session.snapshot.reset(rows); setWs(fromRows(rows, loadPrefs())); setStatus('saved'); } catch { /* garde l'erreur */ }
          } else setError(tr("Enregistrement sur Supabase impossible : {0}", { 0: e?.message ?? String(e) }));
        }
      });
    }, 400);
    return () => window.clearTimeout(id);
  }, [ws, session]);
  // mode partagé : modifications des collègues reçues en temps réel
  useEffect(() => {
    if (!session || !supabase) return;
    const ch = supabase.channel('records').on('postgres_changes', { event: '*', schema: 'public', table: 'records' }, (p: any) => {
      const ev = p.eventType as 'INSERT' | 'UPDATE' | 'DELETE';
      const row = (ev === 'DELETE' ? p.old : p.new) as Row;
      if (!row?.collection) return;
      if (ev === 'DELETE') session.snapshot.delete(row);
      else if (session.snapshot.has(row)) return; // écho de notre propre enregistrement
      else session.snapshot.set(row);
      setWs((w) => applyRemote(w, ev, row));
    }).subscribe();
    return () => { supabase!.removeChannel(ch); };
  }, [session]);

  // enregistrement différé (regroupe les saisies rapides), uniquement après une modification dans CET onglet
  useEffect(() => {
    if (session || !dirty.current) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { dirty.current = false; const e = saveWorkspace(ws); if (e) setError(e); }, 250);
    const flush = () => { if (dirty.current) { dirty.current = false; saveWorkspace(ws); } };
    window.addEventListener('beforeunload', flush);
    return () => { window.clearTimeout(timer.current); window.removeEventListener('beforeunload', flush); };
  }, [ws]);
  // plusieurs onglets ouverts : on recharge ce qu'un autre onglet vient d'enregistrer
  useEffect(() => {
    if (session) return;
    const onStorage = (e: StorageEvent) => { if (e.key === STORAGE_KEY && !dirty.current) setWs(loadWorkspace()); };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [session]);

  const notify = useCallback((m: string) => {
    setNotice(m);
    window.setTimeout(() => setNotice((n) => (n === m ? null : n)), 3000);
  }, []);
  const wsRef = useRef(ws);
  wsRef.current = ws;
  const unitNames = useMemo(() => (session?.units ?? []).map((id) => ws.units.find((u) => u.id === id)?.name ?? id).join(', '), [session, ws.units]);
  const update = useCallback((fn: (w: Workspace) => Workspace, message?: string) => {
    if (session && session.role !== 'admin' && !(session.role === 'editor' && !session.units.length)) {
      // droits limités : on vérifie avant d'appliquer (même règle que la base)
      const prev = wsRef.current;
      const next = fn(prev);
      const { changed, removed } = changedRows(prev, next);
      const me = { role: session.role, units: session.units };
      const ok = changed.every((r) => canWrite(me, next, r)) && removed.every((r) => canWrite(me, prev, r));
      const prefsOnly = { ...prev, currentPlanId: next.currentPlanId, settings: { ...prev.settings, lang: next.settings.lang, userName: next.settings.userName } };
      if (!ok) {
        setWs(prefsOnly);
        if (changed.length || removed.length) setError(session.role === 'viewer'
          ? tr("Accès en lecture seule : modification non enregistrée.")
          : tr("Vous pouvez modifier uniquement les tâches de : {0}.", { 0: unitNames }));
        return;
      }
      wsRef.current = next;
      setWs(next);
      if (message) notify(message);
      return;
    }
    dirty.current = true;
    setWs((w) => fn(w));
    if (message) notify(message);
  }, [notify, session, unitNames]);

  // langue de l'interface : fixée avant le rendu des pages (voir i18n.ts)
  setLang(ws.settings.lang ?? 'fr');
  useEffect(() => { document.documentElement.lang = ws.settings.lang ?? 'fr'; }, [ws.settings.lang]);
  const plan = ws.plans.find((p) => p.id === ws.currentPlanId) ?? null;
  const view = useMemo(() => (plan ? computePlan(ws, plan.id, quarter) : null), [ws, plan, quarter, ws.settings.lang]); // eslint-disable-line react-hooks/exhaustive-deps
  const units = useMemo(() => new Map(ws.units.map((u) => [u.id, u])), [ws.units]);

  return (
    <C.Provider value={{
      ws, update, replaceAll: (w) => { dirty.current = true; setWs(w); setQuarter(w.settings.currentQuarter); }, plan, view, quarter, setQuarter,
      unit: (id) => units.get(id), filter, setFilter, notice, notify, error, setError,
      cloud: session ? { email: session.email, role: session.role, units: session.units, unitNames, signOut: session.signOut, status } : null,
    }}>
      {children}
    </C.Provider>
  );
}

export function useApp(): Ctx {
  const c = useContext(C);
  if (!c) throw new Error('useApp hors AppProvider');
  return c;
}
