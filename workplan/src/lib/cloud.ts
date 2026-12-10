/// <reference types="vite/client" />
/**
 * Sauvegarde partagée sur Supabase.
 * Activée quand VITE_SUPABASE_URL et VITE_SUPABASE_KEY sont définies au moment du build ; sinon l'application
 * reste en mode local (navigateur). Chaque élément (plan, objectif, KR, tâche, indicateur, risque…) est une ligne
 * de la table `records` ; seules les lignes modifiées sont envoyées.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { normalize } from './storage';
import type { Workspace } from '../types';

const URL_ = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const KEY_ = import.meta.env.VITE_SUPABASE_KEY as string | undefined;

export const cloudEnabled = !!(URL_ && KEY_);
export const supabase: SupabaseClient | null = cloudEnabled ? createClient(URL_!, KEY_!) : null;

export type Role = 'admin' | 'editor' | 'viewer' | 'pending';
export interface Row { collection: string; id: string; data: any }

/** Collections tableaux du Workspace, stockées une ligne par élément. */
export const COLLECTIONS = ['units', 'plans', 'objectives', 'krs', 'activities', 'activityUpdates', 'indicators', 'indicatorValues', 'issues'] as const;
type Coll = (typeof COLLECTIONS)[number];

/** Préférences propres à chaque utilisateur : restent dans le navigateur. */
const PREFS_KEY = 'plan-de-travail.prefs';
export interface Prefs { lang?: 'fr' | 'en'; userName?: string; currentPlanId?: string | null }
export function loadPrefs(): Prefs { try { return JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}'); } catch { return {}; } }
export function savePrefs(ws: Workspace) {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify({ lang: ws.settings.lang, userName: ws.settings.userName, currentPlanId: ws.currentPlanId })); } catch { /* ignoré */ }
}

/** JSON à clés triées : Postgres (jsonb) réordonne les clés, la comparaison doit en être indépendante. */
export function canon(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
}

const key = (r: { collection: string; id: string }) => `${r.collection}/${r.id}`;

export function toRows(ws: Workspace): Row[] {
  const rows: Row[] = [];
  for (const c of COLLECTIONS) for (const item of (ws[c] as { id: string }[]) ?? []) rows.push({ collection: c, id: item.id, data: item });
  rows.push({ collection: 'settings', id: 'shared', data: { rag: ws.settings.rag, currentQuarter: ws.settings.currentQuarter } });
  return rows;
}

export function fromRows(rows: Row[], prefs: Prefs): Workspace {
  const data: any = { plans: [] };
  for (const c of COLLECTIONS) data[c] = [];
  let shared: any = {};
  for (const r of rows) {
    if (r.collection === 'settings') shared = r.data ?? {};
    else if ((COLLECTIONS as readonly string[]).includes(r.collection)) data[r.collection].push(r.data);
  }
  if (!data.units.length) delete data.units; // base vide : départements et pays par défaut
  const ws = normalize({ ...data, settings: { ...shared, lang: prefs.lang, userName: prefs.userName ?? '' } });
  const plans = ws.plans;
  const current = plans.find((p) => p.id === prefs.currentPlanId) ?? [...plans].sort((a, b) => b.year - a.year)[0];
  return { ...ws, currentPlanId: current?.id ?? null };
}

/** Instantané de ce qui est sur le serveur : clé → (objet, JSON). */
export class Snapshot {
  private m = new Map<string, { ref: unknown; json: string }>();
  set(r: Row) { this.m.set(key(r), { ref: r.data, json: canon(r.data) }); }
  delete(r: { collection: string; id: string }) { this.m.delete(key(r)); }
  reset(rows: Row[]) { this.m.clear(); rows.forEach((r) => this.set(r)); }
  get size() { return this.m.size; }
  /** Vrai si le serveur a déjà exactement cette version (écho de notre propre envoi). */
  has(r: Row) { return this.m.get(key(r))?.json === canon(r.data); }
  /** Lignes à envoyer et à supprimer pour que le serveur corresponde au Workspace. */
  diff(ws: Workspace): { upserts: Row[]; deletes: Row[] } {
    const rows = toRows(ws);
    const seen = new Set<string>();
    const upserts: Row[] = [];
    for (const r of rows) {
      const k = key(r);
      seen.add(k);
      const s = this.m.get(k);
      if (s && s.ref === r.data) continue;
      if (s && s.json === canon(r.data)) { s.ref = r.data; continue; }
      upserts.push(r);
    }
    const deletes: Row[] = [];
    for (const k of this.m.keys()) if (!seen.has(k)) { const i = k.indexOf('/'); deletes.push({ collection: k.slice(0, i), id: k.slice(i + 1), data: null }); }
    return { upserts, deletes };
  }
}

/** Applique une modification reçue en temps réel au Workspace. */
export function applyRemote(ws: Workspace, ev: 'INSERT' | 'UPDATE' | 'DELETE', row: Row): Workspace {
  if (row.collection === 'settings') return ev === 'DELETE' ? ws : { ...ws, settings: { ...ws.settings, ...row.data } };
  if (!(COLLECTIONS as readonly string[]).includes(row.collection)) return ws;
  const c = row.collection as Coll;
  const list = ws[c] as { id: string }[];
  const rest = list.filter((x) => x.id !== row.id);
  if (ev === 'DELETE') return rest.length === list.length ? ws : { ...ws, [c]: rest };
  const i = list.findIndex((x) => x.id === row.id);
  const next = i < 0 ? [...list, row.data] : list.map((x, j) => (j === i ? row.data : x));
  return { ...ws, [c]: next };
}

// ---- accès réseau ----

export async function fetchAll(): Promise<Row[]> {
  const out: Row[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase!.from('records').select('collection,id,data').order('collection').order('id').range(from, from + 999);
    if (error) throw error;
    out.push(...(data as Row[]));
    if (!data || data.length < 1000) return out;
  }
}

export async function pushDiff(upserts: Row[], deletes: Row[]) {
  for (let i = 0; i < upserts.length; i += 500) {
    const { error } = await supabase!.from('records').upsert(upserts.slice(i, i + 500).map(({ collection, id, data }) => ({ collection, id, data })));
    if (error) throw error;
  }
  const byColl = new Map<string, string[]>();
  deletes.forEach((d) => byColl.set(d.collection, [...(byColl.get(d.collection) ?? []), d.id]));
  for (const [collection, ids] of byColl) {
    for (let i = 0; i < ids.length; i += 200) {
      const { error } = await supabase!.from('records').delete().eq('collection', collection).in('id', ids.slice(i, i + 200));
      if (error) throw error;
    }
  }
}

export async function myRole(): Promise<Role | null> {
  const { data: u } = await supabase!.auth.getUser();
  if (!u.user) return null;
  const { data, error } = await supabase!.from('members').select('role').eq('user_id', u.user.id).maybeSingle();
  if (error) throw error; // une erreur d'accès ne doit pas passer pour « en attente »
  return (data?.role as Role) ?? 'pending';
}
