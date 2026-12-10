/** Paramètres : départements globaux et pays, trimestre en cours, seuils RAG, nom de l'utilisateur. */
import { useEffect, useState } from 'react';
import { adminUsers, supabase, type Member, type Role } from '../lib/cloud';
import { useApp } from '../AppContext';
import { Button, Card, Field, inputCls, PageHeader } from '../components/ui';
import { addUnit, remove, upsert } from '../lib/ops';
import { emptyWorkspace, type Quarter, type UnitType } from '../types';
import { t as tr } from '../i18n';

export default function Settings() {
  const { ws, update, replaceAll, notify, cloud } = useApp();
  const [name, setName] = useState('');
  const [type, setType] = useState<UnitType>('department');
  const s = ws.settings;
  const set = (patch: Partial<typeof s>) => update((w) => ({ ...w, settings: { ...w.settings, ...patch } }));
  return (
    <div className="space-y-5">
      <PageHeader eyebrow={tr("Paramètres")} title={tr("Paramètres")} subtitle={tr("Départements globaux et pays (communs à tous les plans annuels), trimestre en cours, seuils de couleur.")} />
      <Card title={tr("Général")}>
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label={tr("Votre nom (tracé dans l’historique)")}><input className={inputCls} value={s.userName} onChange={(e) => set({ userName: e.target.value })} /></Field>
          <Field label={tr("Trimestre en cours")}><select className={inputCls} value={s.currentQuarter} onChange={(e) => set({ currentQuarter: Number(e.target.value) as Quarter })}>{[1, 2, 3, 4].map((q) => <option key={q} value={q}>{tr("Q")}{q}</option>)}</select></Field>
          <Field label={tr("Vert à partir de (%)")}><input type="number" min={0} max={100} className={inputCls} value={s.rag.green} onChange={(e) => set({ rag: { ...s.rag, green: Number(e.target.value) } })} /></Field>
          <Field label={tr("Ambre à partir de (%)")}><input type="number" min={0} max={100} className={inputCls} value={s.rag.amber} onChange={(e) => set({ rag: { ...s.rag, amber: Number(e.target.value) } })} /></Field>
        </div>
        {s.rag.amber >= s.rag.green && <p className="mt-2 text-sm text-rag-red">{tr("Le seuil Ambre doit être inférieur au seuil Vert.")}</p>}
      </Card>
      {(['department', 'country'] as UnitType[]).map((t) => (
        <Card key={t} title={t === 'department' ? tr("Départements globaux") : tr("Pays")}>
          <ul className="divide-y divide-[#eef0f3]">
            {ws.units.filter((u) => u.type === t).sort((a, b) => a.order - b.order).map((u) => {
              const n = ws.activities.filter((a) => a.unitId === u.id).length;
              return (
                <li key={u.id} className="grid grid-cols-[1fr,1fr,90px,auto] items-center gap-2 py-2">
                  <input className={inputCls} value={u.name} onChange={(e) => update((w) => upsert(w, 'units', { ...u, name: e.target.value }))} aria-label={tr("Nom")} />
                  <input className={inputCls} value={u.group ?? ''} placeholder={tr("Regroupement (ex. Global Programs)")} onChange={(e) => update((w) => upsert(w, 'units', { ...u, group: e.target.value || undefined }))} aria-label={tr("Regroupement")} />
                  <span className="text-xs text-slate-500">{n} {tr("activité(s)")}</span>
                  <button className="text-sm text-rag-red hover:underline" onClick={() => { if (confirm(n ? tr("Supprimer {0} et ses {1} activité(s) dans tous les plans ?", { 0: u.name, 1: n }) : tr("Supprimer {0} ?", { 0: u.name }))) update((w) => remove(w, 'units', u.id), tr("Supprimé.")); }}>{tr("Supprimer")}</button>
                </li>
              );
            })}
          </ul>
        </Card>
      ))}
      <Card title={tr("Ajouter un département ou un pays")}>
        <div className="grid gap-2 sm:grid-cols-[1fr,200px,auto]">
          <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder={tr("Nom")} />
          <select className={inputCls} value={type} onChange={(e) => setType(e.target.value as UnitType)}><option value="department">{tr("Département global")}</option><option value="country">{tr("Pays")}</option></select>
          <Button variant="primary" disabled={!name.trim()} onClick={() => { update((w) => addUnit(w, name.trim(), type), tr("Ajouté.")); setName(''); }}>{tr("Ajouter")}</Button>
        </div>
      </Card>
      {cloud?.role === 'admin' && <Members />}
      {!cloud && <Card title={tr("Réinitialiser")}>
        <p className="mb-2 text-sm text-slate-600">{tr("Efface tous les plans et le suivi de ce navigateur. Exportez d’abord une sauvegarde (Plans annuels).")}</p>
        <Button variant="danger" onClick={() => { if (confirm(tr("Effacer toutes les données de ce navigateur ?"))) { replaceAll(emptyWorkspace()); notify(tr("Données effacées.")); } }}>{tr("Tout effacer")}</Button>
      </Card>}
    </div>
  );
}

const ROLE_LABEL: Record<Role, string> = { admin: 'Administrateur', editor: 'Éditeur', viewer: 'Lecteur', pending: 'En attente' };

function tempPassword() {
  const a = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const v = crypto.getRandomValues(new Uint32Array(12));
  return Array.from(v, (x) => a[x % a.length]).join('');
}

/** Choix des départements / pays d'un compte éditeur (aucun = tout le plan). */
function UnitPicker({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const { ws } = useApp();
  const groups: [string, typeof ws.units][] = [
    [tr("Départements"), ws.units.filter((u) => u.type === 'department')],
    [tr("Pays"), ws.units.filter((u) => u.type === 'country')],
  ];
  return (
    <div className="space-y-1.5">
      {groups.map(([label, list]) => (
        <div key={label} className="flex flex-wrap items-center gap-1.5">
          <span className="w-28 text-[14px] text-[#6D6E71]">{label}</span>
          {list.sort((a, b) => a.order - b.order).map((u) => {
            const on = value.includes(u.id);
            return (
              <button type="button" key={u.id} aria-pressed={on} onClick={() => onChange(on ? value.filter((x) => x !== u.id) : [...value, u.id])}
                className={`rounded-full border px-2.5 py-0.5 text-[14px] ${on ? 'border-brand-600 bg-brand-600 text-white' : 'border-[#d5dbe1] text-[#1d2327] hover:border-brand-500'}`}>{u.name}</button>
            );
          })}
        </div>
      ))}
    </div>
  );
}

const scopeText = (m: Pick<Member, 'role' | 'units'>, name: (id: string) => string) =>
  m.role === 'admin' ? tr("Tout le plan + gestion des comptes")
    : m.role === 'viewer' ? tr("Consultation de tout le plan")
    : m.role === 'pending' ? tr("Aucun accès")
    : m.units.length ? m.units.map(name).join(', ') : tr("Tout le plan");

/** Comptes ayant accès aux données partagées (Supabase), leur rôle et leurs départements / pays. */
function Members() {
  const { ws, notify, setError, cloud } = useApp();
  const [list, setList] = useState<Member[]>([]);
  const [edit, setEdit] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ role: Role; units: string[] }>({ role: 'editor', units: [] });
  const [form, setForm] = useState({ name: '', email: '', password: tempPassword(), role: 'editor' as Role, units: [] as string[] });
  const [created, setCreated] = useState<{ email: string; password: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const unitName = (id: string) => ws.units.find((u) => u.id === id)?.name ?? id;

  const load = async () => {
    const { data, error } = await supabase!.from('members').select('user_id,email,name,role,units').order('created_at');
    if (error) setError(error.message); else setList(data as Member[]);
  };
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async (m: Member) => {
    const units = draft.role === 'editor' ? draft.units : [];
    if (m.email === cloud?.email && draft.role !== 'admin' && !confirm(tr("Vous allez retirer vos propres droits d’administrateur. Continuer ?"))) return;
    const { error } = await supabase!.from('members').update({ role: draft.role, units }).eq('user_id', m.user_id);
    if (error) setError(error.message); else { notify(tr("Accès mis à jour.")); setEdit(null); void load(); }
  };
  const run = async (body: Record<string, unknown>, ok: string) => {
    setBusy(true);
    try { await adminUsers(body); notify(ok); void load(); return true; } catch (e) { setError((e as Error).message); return false; } finally { setBusy(false); }
  };
  const create = async () => {
    const units = form.role === 'editor' ? form.units : [];
    if (await run({ action: 'create', ...form, units }, tr("Compte créé."))) {
      setCreated({ email: form.email, password: form.password });
      setForm({ name: '', email: '', password: tempPassword(), role: form.role, units: [] });
    }
  };

  return (
    <>
      <Card title={tr("Créer un compte")}>
        <p className="mb-3 text-sm text-slate-600">{tr("Le compte est actif immédiatement, sans e-mail de confirmation. Transmettez l’adresse et le mot de passe provisoire à la personne ; elle pourra le changer avec « Mot de passe oublié ».")}</p>
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label={tr("Nom")}><input className={inputCls} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label={tr("Adresse e-mail")}><input type="email" className={inputCls} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
          <Field label={tr("Mot de passe provisoire")}>
            <div className="flex gap-1"><input className={inputCls} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
              <button type="button" className="px-2 text-brand-600" title={tr("Générer")} onClick={() => setForm({ ...form, password: tempPassword() })}>↻</button></div>
          </Field>
          <Field label={tr("Rôle")}>
            <select className={inputCls} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}>
              {(['admin', 'editor', 'viewer'] as Role[]).map((r) => <option key={r} value={r}>{tr(ROLE_LABEL[r])}</option>)}
            </select>
          </Field>
        </div>
        {form.role === 'editor' && (
          <div className="mt-3">
            <p className="mb-1.5 text-[15px] text-[#6D6E71]">{tr("Peut modifier les tâches de (aucune sélection = tout le plan) :")}</p>
            <UnitPicker value={form.units} onChange={(units) => setForm({ ...form, units })} />
          </div>
        )}
        <div className="mt-4 flex items-center gap-3">
          <Button variant="primary" disabled={busy || !form.email.trim() || form.password.length < 8} onClick={() => void create()}>{tr("Créer le compte")}</Button>
          {form.password.length < 8 && <span className="text-sm text-rag-red">{tr("Mot de passe : 8 caractères minimum")}</span>}
        </div>
        {created && (
          <div className="mt-4 rounded-xl border border-[#2E9E4F] bg-[#eef8f1] px-4 py-3 text-[15px]">
            {tr("Compte créé. À transmettre :")} <b>{created.email}</b> · {tr("mot de passe")} <code className="rounded bg-white px-1.5">{created.password}</code> · {window.location.origin + window.location.pathname}
            <button className="ml-3 text-brand-600 hover:underline" onClick={() => setCreated(null)}>{tr("Fermer")}</button>
          </div>
        )}
      </Card>

      <Card title={tr("Membres")}>
        <p className="mb-3 text-sm text-slate-600">{tr("Administrateur : tout le plan et la gestion des comptes. Éditeur : modifie tout le plan, ou seulement les tâches (avec leurs indicateurs et risques) des départements / pays choisis. Lecteur : consultation. Les comptes créés depuis la page de connexion restent « En attente » jusqu’à validation.")}</p>
        <ul className="divide-y divide-[#eef0f3]">
          {list.map((m) => (
            <li key={m.user_id} className="py-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="min-w-0 flex-1">
                  <span className="font-semibold">{m.name || m.email}</span>{m.name && <span className="ml-2 text-[14px] text-[#6D6E71]">{m.email}</span>}
                  <span className="block text-[14px] text-[#6D6E71]">{tr(ROLE_LABEL[m.role])} · {scopeText(m, unitName)}</span>
                </span>
                {edit !== m.user_id && (
                  <>
                    <button className="text-[14px] text-brand-600 hover:underline" onClick={() => { setEdit(m.user_id); setDraft({ role: m.role, units: m.units ?? [] }); }}>{tr("Modifier l’accès")}</button>
                    <button className="text-[14px] text-brand-600 hover:underline" disabled={busy} onClick={() => {
                      const p = prompt(tr("Nouveau mot de passe pour {0} (8 caractères minimum) :", { 0: m.email }), tempPassword());
                      if (p) void run({ action: 'set_password', user_id: m.user_id, password: p }, tr("Mot de passe changé : {0}", { 0: p }));
                    }}>{tr("Mot de passe")}</button>
                    {m.email !== cloud?.email && (
                      <button className="text-[14px] text-rag-red hover:underline" disabled={busy} onClick={() => { if (confirm(tr("Supprimer le compte {0} ?", { 0: m.email }))) void run({ action: 'delete', user_id: m.user_id }, tr("Compte supprimé.")); }}>{tr("Supprimer")}</button>
                    )}
                  </>
                )}
              </div>
              {edit === m.user_id && (
                <div className="mt-3 space-y-3 rounded-xl border border-[#e5e8ec] p-3">
                  <select className={`${inputCls} max-w-xs`} value={draft.role} onChange={(e) => setDraft({ ...draft, role: e.target.value as Role })} aria-label={tr("Rôle")}>
                    {(Object.keys(ROLE_LABEL) as Role[]).map((r) => <option key={r} value={r}>{tr(ROLE_LABEL[r])}</option>)}
                  </select>
                  {draft.role === 'editor' && <UnitPicker value={draft.units} onChange={(units) => setDraft({ ...draft, units })} />}
                  <div className="flex gap-2"><Button variant="primary" onClick={() => void save(m)}>{tr("Enregistrer")}</Button><Button variant="ghost" onClick={() => setEdit(null)}>{tr("Annuler")}</Button></div>
                </div>
              )}
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}
