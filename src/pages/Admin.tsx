import { useCallback, useEffect, useState } from 'react'
import { NavLink, Navigate, Route, Routes, useNavigate, useParams } from 'react-router-dom'
import { useAuth } from '../auth'
import { callFn, supabase } from '../lib/supabase'
import type { Org } from '../lib/types'
import { Page } from '../components/Common'
import { AddContact, ContactList, OrgForm } from './Profile'
import { DonationReportBody } from './DonationReport'

/** Platform admin area. Each organization has its own Details and Users screens, each with its own URL
    so the phone's back button steps back through them. */
export default function Admin() {
  return (
    <Routes>
      <Route index element={<OrgList />} />
      <Route path="new" element={<NewOrg />} />
      <Route path="org/:id" element={<Navigate to="details" replace />} />
      <Route path="org/:id/details" element={<OrgScreen tab="details" />} />
      <Route path="org/:id/users" element={<OrgScreen tab="users" />} />
      <Route path="org/:id/report" element={<OrgScreen tab="report" />} />
      <Route path="*" element={<Navigate to="/admin" replace />} />
    </Routes>
  )
}

const BackToAll = () => <NavLink className="btn link no-print" to="/admin">‹ All</NavLink>

function OrgList() {
  const [orgs, setOrgs] = useState<Org[]>([])
  const [userCounts, setUserCounts] = useState<Record<string, number>>({})
  const nav = useNavigate()

  useEffect(() => {
    supabase.from('organizations').select('*').order('name').then(({ data }) => setOrgs((data as Org[]) ?? []))
    supabase.from('people').select('org_id').eq('active', true).then(({ data }) => {
      const counts: Record<string, number> = {}
      for (const p of (data as { org_id: string | null }[]) ?? []) if (p.org_id) counts[p.org_id] = (counts[p.org_id] ?? 0) + 1
      setUserCounts(counts)
    })
  }, [])

  return (
    <Page title="Network" action={<button className="btn" onClick={() => nav('/admin/new')}>+ Add</button>}>
      {orgs.length === 0 && <p className="muted">No organizations yet. Add the first pantry to begin.</p>}
      {orgs.map((o) => {
        const n = userCounts[o.id] ?? 0
        return (
          <button key={o.id} className="panel list-btn" onClick={() => nav(`/admin/org/${o.id}/details`)}>
            <strong>{o.name}</strong> {!o.active && <span className="pill done">Inactive</span>}
            <span className="muted">{o.type === 'pantry' ? 'Pantry' : 'Business'} · {o.city}, {o.state} · {n} {n === 1 ? 'user' : 'users'}</span>
          </button>
        )
      })}
    </Page>
  )
}

/** Add an organization. Saving it goes straight to its Users screen to add the first person. */
function NewOrg() {
  const nav = useNavigate()
  return (
    <Page title="Add organization" action={<BackToAll />}>
      <OrgForm org={{}} admin onSaved={() => {}} onCreated={(o) => nav(`/admin/org/${o.id}/users`, { replace: true })} />
    </Page>
  )
}

function OrgScreen({ tab }: { tab: 'details' | 'users' | 'report' }) {
  const { id } = useParams()
  const { me } = useAuth()
  const [org, setOrg] = useState<Org | null | undefined>(undefined) // undefined while loading, null if not found

  const load = useCallback(async () => {
    const { data } = await supabase.from('organizations').select('*').eq('id', id!).maybeSingle()
    setOrg((data as Org) ?? null)
  }, [id])
  useEffect(() => { load() }, [load])

  if (org === undefined) return <Page title="Network" action={<BackToAll />}><p className="muted">Loading…</p></Page>
  if (org === null) return <Navigate to="/admin" replace />

  return (
    <Page title={org.name} action={<BackToAll />}>
      <p className="muted org-sub no-print">
        {org.type === 'pantry' ? 'Pantry' : 'Restaurant / store'} · {org.city}, {org.state}
        {!org.active && <span className="pill done">Inactive</span>}
      </p>
      <nav className="tabs no-print" aria-label="Organization">
        <NavLink to={`/admin/org/${org.id}/details`} replace>Details</NavLink>
        <NavLink to={`/admin/org/${org.id}/users`} replace>Users</NavLink>
        <NavLink to={`/admin/org/${org.id}/report`} replace>Report</NavLink>
      </nav>
      {tab === 'details' && <DetailsTab key={org.id} org={org} onChanged={load} />}
      {tab === 'users' && <UsersTab key={org.id} org={org} meId={me!.id} />}
      {tab === 'report' && <DonationReportBody key={org.id} org={org} />}
    </Page>
  )
}

function DetailsTab({ org, onChanged }: { org: Org; onChanged: () => void }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const kind = org.type === 'pantry' ? 'pantry' : 'business'

  async function toggleActive() {
    setBusy(true); setErr(null)
    try { await callFn('save-organization', { ...org, active: !org.active }); onChanged() }
    catch (x) { setErr((x as Error).message) }
    setBusy(false)
  }

  return <>
    <OrgForm org={org} admin onSaved={onChanged} title={kind === 'pantry' ? 'Pantry details' : 'Business details'} />
    <div className="stack panel danger-zone">
      <h2>{org.active ? 'Deactivate' : 'Reactivate'} this {kind}</h2>
      {err && <p className="error" role="alert">{err}</p>}
      <button className="btn danger" disabled={busy} onClick={toggleActive}>
        {org.active ? 'Deactivate organization' : 'Reactivate organization'}
      </button>
    </div>
  </>
}

function UsersTab({ org, meId }: { org: Org; meId: string }) {
  const [adding, setAdding] = useState(false)
  const [version, setVersion] = useState(0)
  return <>
    <button className={`btn ${adding ? 'secondary' : ''}`} onClick={() => setAdding(!adding)}>
      {adding ? 'Close the add form' : '+ Add user'}
    </button>
    {adding && <AddContact orgId={org.id} onAdded={() => setVersion((v) => v + 1)} />}
    <ContactList orgId={org.id} meId={meId} version={version} title={null} />
  </>
}
