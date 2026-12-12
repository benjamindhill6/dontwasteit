import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth'
import { callFn, supabase } from '../lib/supabase'
import type { Org, Person } from '../lib/types'
import { Note, Page, Section } from '../components/Common'
import { PRIVACY, TERMS } from '../legal/documents'
import { MyAlertsSection, PantryAlertsSection } from './Alerts'

export default function Profile() {
  const { me, org, refresh, signOut } = useAuth()
  const [name, setName] = useState(me?.name ?? '')
  const [phone, setPhone] = useState(me?.phone ?? '')
  const [msg, setMsg] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)

  async function saveMe(e: React.FormEvent) {
    e.preventDefault()
    setErr(null)
    const { error } = await supabase.rpc('update_my_profile', { p_name: name, p_phone: phone, p_prefs: null })
    if (error) setErr(error.message)
    else { setMsg('Saved.'); refresh() }
  }

  const [contactsVersion, setContactsVersion] = useState(0)
  const orgKind = org?.type === 'pantry' ? 'pantry' : 'business'
  const personal = <>
    <form className="stack panel" onSubmit={saveMe}>
      <h2>Your info</h2>
      <label>Name<input value={name} onChange={(e) => setName(e.target.value)} required /></label>
      <label>Phone (others can text you)<input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></label>
      <p className="muted">{me?.email}</p>
      {msg && <p className="ok">{msg}</p>}
      {err && <p className="error">{err}</p>}
      <button className="btn">Save</button>
    </form>
    <MyAlertsSection />
    <Link className="btn secondary" to="/set-password">Change my password</Link>
  </>

  return (
    <Page title="Profile">
      {org ? <>
        <Section title="Your personal profile">{personal}</Section>
        <Section title={`Your ${orgKind} profile`}>
          <OrgForm org={org} onSaved={refresh} title={`${orgKind === 'pantry' ? 'Pantry' : 'Business'} info`} />
          <PantryAlertsSection />
          <ContactList orgId={org.id} meId={me!.id} version={contactsVersion} />
        </Section>
        {/* Every contact sees this for now. If a per-pantry admin role is added, show it only
            to that role and platform admins. */}
        <Section title="Add a new contact">
          <AddContact orgId={org.id} onAdded={() => setContactsVersion((v) => v + 1)} />
        </Section>
      </> : <div className="stack">{personal}</div>}
      <button className="btn secondary sign-out" onClick={signOut}>Sign out</button>
      <nav className="legal-links" aria-label="Legal">
        <Link to={TERMS.path}>User Agreement</Link>
        <Link to={PRIVACY.path}>Privacy Policy</Link>
      </nav>
    </Page>
  )
}

export function OrgForm({ org, onSaved, onCreated, admin, title }: {
  org: Partial<Org>; onSaved: () => void; onCreated?: (created: Org) => void; admin?: boolean; title?: string
}) {
  const [f, setF] = useState({
    name: org.name ?? '', street: org.street ?? '', city: org.city ?? '', state: org.state ?? 'PA', zip: org.zip ?? '',
    type: org.type ?? 'pantry',
    delivery_miles: org.delivery_miles != null ? String(org.delivery_miles) : '',
    pickup_miles: org.pickup_miles != null ? String(org.pickup_miles) : '',
    is_philabundance: org.is_philabundance ?? false, is_share: org.is_share ?? false,
    legal_name: org.legal_name ?? '', ein: org.ein ?? '',
  })
  const [msg, setMsg] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const pantry = f.type === 'pantry'

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true); setErr(null); setMsg(null)
    try {
      const r = await callFn<{ organization: Org }>('save-organization', { ...f, id: org.id })
      setMsg('Saved.')
      onSaved()
      if (!org.id && r?.organization) onCreated?.(r.organization)
    } catch (x) { setErr((x as Error).message) }
    setBusy(false)
  }

  return (
    <form className="stack panel" onSubmit={save}>
      <h2>{title ?? (org.id ? (pantry ? 'Pantry profile' : 'Business profile') : 'New organization')}</h2>
      {admin && !org.id && (
        <div className="seg">
          <button type="button" className={pantry ? 'on' : ''} onClick={() => setF({ ...f, type: 'pantry' })}>Pantry</button>
          <button type="button" className={!pantry ? 'on' : ''} onClick={() => setF({ ...f, type: 'business' })}>Restaurant / store</button>
        </div>
      )}
      <label>Name<input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
      <label>Street<input required value={f.street} onChange={(e) => setF({ ...f, street: e.target.value })} /></label>
      <div className="row">
        <label>City<input required value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })} /></label>
        <label className="narrow">State<input required maxLength={2} value={f.state} onChange={(e) => setF({ ...f, state: e.target.value.toUpperCase() })} /></label>
        <label className="narrow">ZIP<input required inputMode="numeric" value={f.zip} onChange={(e) => setF({ ...f, zip: e.target.value })} /></label>
      </div>
      <label>Delivery distance (miles){pantry ? '' : ' — leave blank if you only offer pickup'}
        <input type="number" min="0" step="any" required={pantry} value={f.delivery_miles} onChange={(e) => setF({ ...f, delivery_miles: e.target.value })} />
      </label>
      {pantry && (
        <label>Pickup distance (miles)
          <input type="number" min="0" step="any" required value={f.pickup_miles} onChange={(e) => setF({ ...f, pickup_miles: e.target.value })} />
        </label>
      )}
      <Note />
      {pantry && <>
        <label>Legal name
          <input required value={f.legal_name} onChange={(e) => setF({ ...f, legal_name: e.target.value })} />
          <span className="muted">The tax-exempt organization that receives the food. If a church runs your pantry, this is usually the church's legal name.</span>
        </label>
        <label>EIN (federal tax ID)
          <input required inputMode="numeric" placeholder="12-3456789" pattern="\d{2}-?\d{7}" title="9 digits, like 12-3456789" value={f.ein} onChange={(e) => setF({ ...f, ein: e.target.value })} />
          <span className="muted">Shown on donation reports so restaurants and stores can document what they gave you.</span>
        </label>
        <label className="check big-check"><input type="checkbox" checked={f.is_philabundance} onChange={(e) => setF({ ...f, is_philabundance: e.target.checked })} /> Philabundance client</label>
        <label className="check big-check"><input type="checkbox" checked={f.is_share} onChange={(e) => setF({ ...f, is_share: e.target.checked })} /> SHARE client</label>
      </>}
      {msg && <p className="ok">{msg}</p>}
      {err && <p className="error" role="alert">{err}</p>}
      <button className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
    </form>
  )
}

/** Everyone at the organization, with deactivate and reactivate. Reloads when `version` changes. */
export function ContactList({ orgId, meId, version, title = 'Contacts' }: { orgId: string; meId: string; version?: number; title?: string | null }) {
  const { me } = useAuth()
  const isAdmin = !!me?.is_platform_admin
  const [people, setPeople] = useState<Person[]>([])
  const [err, setErr] = useState<string | null>(null)
  const [pwFor, setPwFor] = useState<string | null>(null) // person whose password tools are open

  const load = async () => {
    const { data } = await supabase.from('people').select('*').eq('org_id', orgId).order('name')
    setPeople((data as Person[]) ?? [])
  }
  useEffect(() => { load() }, [orgId, version])

  async function toggle(p: Person) {
    setErr(null)
    try { await callFn('manage-person', { action: p.active ? 'deactivate' : 'reactivate', person_id: p.id }); load() }
    catch (x) { setErr((x as Error).message) }
  }

  return (
    <div className="stack panel">
      {title && <h2>{title}</h2>}
      {people.length === 0 && <p className="muted">No one yet.</p>}
      {people.map((p) => (
        <div key={p.id} className="stack">
          <div className="contact-row">
            <div className="contact-info"><strong>{p.name}</strong>{!p.active && <span className="pill done">Deactivated</span>}<br /><span className="muted">{p.email}{p.phone ? ` · ${p.phone}` : ''}</span></div>
            {p.id !== meId && (
              <div className="row contact-actions">
                {isAdmin && p.active && (
                  <button className="btn link" onClick={() => setPwFor(pwFor === p.id ? null : p.id)}>Password</button>
                )}
                <button className="btn link" onClick={() => toggle(p)}>{p.active ? 'Deactivate' : 'Reactivate'}</button>
              </div>
            )}
          </div>
          {isAdmin && pwFor === p.id && <PasswordTools person={p} onDone={() => setPwFor(null)} />}
        </div>
      ))}
      {err && <p className="error" role="alert">{err}</p>}
    </div>
  )
}

/** Platform admin only: set a new password for someone, email them a reset link, or copy a reset link to text them. */
function PasswordTools({ person, onDone }: { person: Person; onDone: () => void }) {
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [link, setLink] = useState<string | null>(null)
  const redirect_to = `${window.location.origin}/set-password`

  async function run(fn: () => Promise<void>) {
    setBusy(true); setErr(null); setMsg(null)
    try { await fn() } catch (x) { setErr((x as Error).message) }
    setBusy(false)
  }

  const setPw = (e: React.FormEvent) => {
    e.preventDefault()
    run(async () => {
      await callFn('manage-person', { action: 'set_password', person_id: person.id, password })
      setMsg(`Password changed for ${person.name}. Give them the new one; they can change it under Profile.`)
      setPassword('')
    })
  }
  const emailReset = () => run(async () => {
    const r = await callFn<{ email: string }>('manage-person', { action: 'reset_email', person_id: person.id, redirect_to })
    setMsg(`Reset email sent to ${r.email}. The link works once and expires after about an hour.`)
  })
  const copyLink = () => run(async () => {
    const r = await callFn<{ link: string }>('manage-person', { action: 'reset_link', person_id: person.id, redirect_to })
    setLink(r.link)
    try { await navigator.clipboard.writeText(r.link); setMsg('Reset link copied. Text it to them; it works once and expires after about an hour.') }
    catch { setMsg('Here is the reset link. Copy it and text it to them; it works once and expires after about an hour.') }
  })

  return (
    <div className="stack panel">
      <form className="stack" onSubmit={setPw}>
        <label>New password for {person.name} (at least 8 characters)
          <div className="row">
            <input type="text" required minLength={8} autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} />
            <button type="button" className="btn secondary" onClick={() => setPassword(makePassword())}>Generate</button>
          </div>
        </label>
        <button className="btn" disabled={busy}>Set password</button>
      </form>
      <p className="muted">Or let them choose their own:</p>
      <div className="row">
        <button type="button" className="btn secondary" disabled={busy} onClick={emailReset}>Email a reset link</button>
        <button type="button" className="btn secondary" disabled={busy} onClick={copyLink}>Copy a reset link</button>
      </div>
      {link && <input readOnly value={link} onFocus={(e) => e.target.select()} aria-label="Reset link" />}
      {msg && <p className="ok" role="status">{msg}</p>}
      {err && <p className="error" role="alert">{err}</p>}
      <button type="button" className="btn link" onClick={onDone}>Close</button>
    </div>
  )
}

/** Invite a new contact by email, or (platform admins) create the account directly. */
export function AddContact({ orgId, onAdded }: { orgId: string; onAdded?: () => void }) {
  const { me } = useAuth()
  const isAdmin = !!me?.is_platform_admin
  const [f, setF] = useState({ name: '', email: '', phone: '' })
  const [direct, setDirect] = useState(false)
  const [password, setPassword] = useState('')
  const [msg, setMsg] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)

  async function invite(e: React.FormEvent) {
    e.preventDefault()
    setErr(null); setMsg(null)
    try {
      if (direct) {
        await callFn('manage-person', { action: 'create', org_id: orgId, ...f, password })
        setMsg(`Account created for ${f.email}. Give them the password you chose; they can change it under Profile.`)
      } else {
        await callFn('manage-person', { action: 'invite', org_id: orgId, ...f, redirect_to: `${window.location.origin}/set-password` })
        setMsg(`Invite sent to ${f.email}.`)
      }
      setF({ name: '', email: '', phone: '' })
      setPassword('')
      onAdded?.()
    } catch (x) { setErr((x as Error).message) }
  }

  return (
    <form className="stack panel" onSubmit={invite}>
      <h2>{direct ? 'Create an account' : 'Invite a contact'}</h2>
      {isAdmin && (
        <div className="seg">
          <button type="button" className={!direct ? 'on' : ''} onClick={() => setDirect(false)}>Email an invite</button>
          <button type="button" className={direct ? 'on' : ''} onClick={() => setDirect(true)}>Create it for them</button>
        </div>
      )}
      <label>Name<input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
      <label>Email<input type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
      <label>Phone<input type="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></label>
      {direct && (
        <label>Password for them (at least 8 characters)
          <div className="row">
            <input type="text" required minLength={8} autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} />
            <button type="button" className="btn secondary" onClick={() => setPassword(makePassword())}>Generate</button>
          </div>
        </label>
      )}
      {msg && <p className="ok">{msg}</p>}
      {err && <p className="error" role="alert">{err}</p>}
      <button className="btn secondary">{direct ? 'Create account' : 'Send invite'}</button>
    </form>
  )
}

function makePassword() {
  const chars = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const buf = crypto.getRandomValues(new Uint32Array(12))
  return Array.from(buf, (n) => chars[n % chars.length]).join('')
}
