import { describe, expect, it } from 'vitest';
import { applyRemote, canon, canWrite, changedRows, fromRows, Snapshot, toRows } from '../src/lib/cloud';
import { importOkr, readOkrWorkbook } from '../src/lib/importer';
import { createPlan, upsert } from '../src/lib/ops';
import { emptyWorkspace } from '../src/types';
import { workbook } from './fixture';

function sample() {
  const { ws: w0, planId } = createPlan(emptyWorkspace(), { year: 2027 });
  return importOkr({ ...w0, currentPlanId: planId }, planId, readOkrWorkbook(workbook()), { replace: true }).ws;
}

describe('synchronisation Supabase', () => {
  it('aller-retour lignes ↔ workspace sans perte', () => {
    const ws = sample();
    const rows = toRows(ws);
    // simule le réordonnancement des clés par jsonb
    const fromDb = rows.map((r) => ({ ...r, data: JSON.parse(canon(r.data)) }));
    const back = fromRows(fromDb, { currentPlanId: ws.currentPlanId });
    expect(back.activities.length).toBe(ws.activities.length);
    expect(back.plans).toEqual(ws.plans);
    const snap = new Snapshot();
    snap.reset(fromDb);
    expect(snap.diff(back)).toEqual({ upserts: [], deletes: [] });
  });

  it('n’envoie que les éléments modifiés ou supprimés', () => {
    const ws = sample();
    const snap = new Snapshot();
    snap.reset(toRows(ws));
    const a = ws.activities[0];
    let next = upsert(ws, 'activities', { ...a, progress: 55 });
    next = { ...next, issues: next.issues.slice(1) };
    const { upserts, deletes } = snap.diff(next);
    expect(upserts.map((r) => `${r.collection}/${r.id}`)).toEqual([`activities/${a.id}`]);
    expect(deletes.length).toBe(ws.issues.length ? 1 : 0);
  });

  it('applique les changements reçus en temps réel', () => {
    const ws = sample();
    const a = ws.activities[0];
    const up = applyRemote(ws, 'UPDATE', { collection: 'activities', id: a.id, data: { ...a, title: 'X' } });
    expect(up.activities.find((x) => x.id === a.id)!.title).toBe('X');
    const del = applyRemote(up, 'DELETE', { collection: 'activities', id: a.id, data: null });
    expect(del.activities.some((x) => x.id === a.id)).toBe(false);
  });
});

describe('droits par département / pays', () => {
  it('un éditeur Kenya ne modifie que les tâches du Kenya et leurs risques', () => {
    const ws = sample();
    const me = { role: 'editor' as const, units: ['kenya'] };
    const ke = ws.activities.find((a) => a.unitId === 'kenya')!;
    const ug = ws.activities.find((a) => a.unitId !== 'kenya')!;
    const a = changedRows(ws, upsert(ws, 'activities', { ...ke, progress: 50 }));
    expect(a.changed.every((r) => canWrite(me, ws, r))).toBe(true);
    const b = changedRows(ws, upsert(ws, 'activities', { ...ug, progress: 50 }));
    expect(b.changed.length).toBe(1);
    expect(b.changed.every((r) => canWrite(me, ws, r))).toBe(false);
    // déplacer sa tâche vers un autre pays est refusé
    const c = changedRows(ws, upsert(ws, 'activities', { ...ke, unitId: 'uganda' }));
    expect(c.changed.every((r) => canWrite(me, ws, r))).toBe(false);
    // KR et paramètres : réservés
    const d = changedRows(ws, { ...ws, settings: { ...ws.settings, currentQuarter: 2 } });
    expect(d.changed.every((r) => canWrite(me, ws, r))).toBe(false);
    // la langue est une préférence personnelle, pas une donnée partagée
    expect(changedRows(ws, { ...ws, settings: { ...ws.settings, lang: 'en' } }).changed).toEqual([]);
    expect(canWrite({ role: 'editor', units: [] }, ws, b.changed[0])).toBe(true);
    expect(canWrite({ role: 'viewer', units: [] }, ws, a.changed[0])).toBe(false);
  });
});
