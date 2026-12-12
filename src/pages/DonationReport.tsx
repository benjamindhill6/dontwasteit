import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth'
import { supabase } from '../lib/supabase'
import { catLabel, type Org } from '../lib/types'
import { num } from '../lib/format'
import { Page } from '../components/Common'
import { DONATION_TERMS_SINCE } from '../legal/documents'

/**
 * Donation report: every item an organization posted that another pantry claimed and the two sides
 * marked complete, for one calendar year. Meant as a record a store or restaurant can hand to its
 * accountant. Reads only through the normal RLS policies: an org sees claims on its own posts, and
 * platform admins see everyone's.
 */

type ClaimRow = {
  id: string
  method: 'pickup' | 'delivery'
  completed_at: string
  claimer: { id: string; name: string; legal_name: string | null; ein: string | null; street: string; city: string; state: string; zip: string } | null
  post: { id: string; org_id: string; created_at: string }
  claim_items: { quantity: number; line_items: { id: string; name: string; category: string; unit: string; best_by: string | null } | null }[]
}

type Recipient = {
  id: string
  name: string
  legalName: string
  ein: string
  address: string
  items: number
  ack: { accepted_at: string | null; accepted_by: string | null } | null
}

type ReportLine = {
  lineItemId: string
  date: string          // when the handoff was marked complete
  item: string
  category: string
  quantity: number
  unit: string
  bestBy: string | null
  receivedBy: string
  receiverId: string
  receiverLegalName: string
  receiverEin: string
  receiverAddress: string
  method: 'pickup' | 'delivery'
  claimId: string
}

const PAGE = 1000

/** All completed claims on this org's posts, completed in [from, to). Pages past Supabase's row cap. */
async function loadLines(orgId: string, from: Date, to: Date): Promise<ReportLine[]> {
  const rows: ClaimRow[] = []
  for (let start = 0; ; start += PAGE) {
    const { data, error } = await supabase.from('claims')
      .select('id,method,completed_at,claimer:organizations!claimer_org_id(id,name,legal_name,ein,street,city,state,zip),post:posts!inner(id,org_id,created_at),claim_items(quantity,line_items(id,name,category,unit,best_by))')
      .eq('status', 'completed')
      .eq('post.org_id', orgId)
      .gte('completed_at', from.toISOString())
      .lt('completed_at', to.toISOString())
      .order('completed_at', { ascending: true })
      .order('id', { ascending: true })
      .range(start, start + PAGE - 1)
    if (error) throw error
    rows.push(...((data as unknown as ClaimRow[]) ?? []))
    if (!data || data.length < PAGE) break
  }
  return rows.flatMap((c) => c.claim_items
    .filter((ci) => ci.line_items)
    .map((ci) => ({
      lineItemId: ci.line_items!.id,
      date: c.completed_at,
      item: ci.line_items!.name,
      category: ci.line_items!.category,
      quantity: Number(ci.quantity),
      unit: ci.line_items!.unit,
      bestBy: ci.line_items!.best_by,
      receivedBy: c.claimer?.name ?? 'Unknown pantry',
      receiverId: c.claimer?.id ?? '',
      receiverLegalName: c.claimer?.legal_name || c.claimer?.name || '',
      receiverEin: c.claimer?.ein ?? '',
      receiverAddress: c.claimer ? `${c.claimer.street}, ${c.claimer.city}, ${c.claimer.state} ${c.claimer.zip}` : '',
      method: c.method,
      claimId: c.id,
    })))
}

const fmtDay = (s: string) => new Date(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
/** best_by is a plain date (no time), so don't let the time zone shift it a day. */
const fmtBestBy = (s: string | null) => {
  if (!s) return ''
  const [y, m, d] = s.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}
const isoDay = (s: string) => {
  const d = new Date(s)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** Sum quantities per unit, since "12 lbs" and "3 cases" can't be added together. Biggest first. */
function totalsByUnit(lines: ReportLine[]): [string, number][] {
  const m = new Map<string, [string, number]>()
  for (const l of lines) {
    const key = l.unit.trim().toLowerCase()
    const cur = m.get(key)
    m.set(key, [cur?.[0] ?? l.unit.trim(), (cur?.[1] ?? 0) + l.quantity])
  }
  return [...m.values()].sort((a, b) => b[1] - a[1])
}

const csvCell = (v: string | number) => {
  const s = String(v)
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

const money = (n: number) => n.toLocaleString(undefined, { style: 'currency', currency: 'USD' })
const cents = (n: number) => n.toFixed(2)

function toCsv(lines: ReportLine[], costs: Costs): string {
  const head = ['Date given', 'Item', 'Category', 'Quantity', 'Unit', 'Best by', 'Your cost per unit', 'Your cost total',
    'Received by', 'Recipient legal name', 'Recipient EIN', 'Recipient address', 'Handoff', 'Exchange ID']
  const body = lines.map((l) => {
    const c = costs[l.lineItemId]
    return [
      isoDay(l.date), l.item, catLabel(l.category), num(l.quantity), l.unit, l.bestBy ?? '',
      c != null ? cents(c) : '', c != null ? cents(c * l.quantity) : '',
      l.receivedBy, l.receiverLegalName, l.receiverEin, l.receiverAddress, l.method === 'pickup' ? 'Pickup' : 'Delivery', l.claimId,
    ]
  })
  return [head, ...body].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n'
}

function download(name: string, text: string) {
  // The BOM makes Excel read accented names correctly.
  const url = URL.createObjectURL(new Blob(['﻿', text], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** Line item id to the donor's cost per unit. */
type Costs = Record<string, number>

/** Dollar input for one line item's cost per unit. Saves when the field loses focus. */
function CostInput({ lineItemId, value, onSaved }: { lineItemId: string; value: number | undefined; onSaved: (v: number | null) => void }) {
  const [text, setText] = useState(value != null ? cents(value) : '')
  const [state, setState] = useState<'idle' | 'saving' | 'error'>('idle')
  async function save() {
    const t = text.replace(/[$,\s]/g, '')
    const v = t === '' ? null : Number(t)
    if (v != null && (!Number.isFinite(v) || v < 0)) { setState('error'); return }
    if (v === (value ?? null)) return
    setState('saving')
    const { error } = await supabase.rpc('set_unit_cost', { p_line: lineItemId, p_cost: v })
    if (error) { setState('error'); return }
    setState('idle')
    onSaved(v)
    if (v != null) setText(cents(v))
  }
  return (
    <span className={`cost-input ${state}`}>
      <span aria-hidden>$</span>
      <input inputMode="decimal" placeholder="0.00" aria-label="Your cost per unit" value={text}
        onChange={(e) => { setText(e.target.value); setState('idle') }} onBlur={save}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
    </span>
  )
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'org'

/** The report for one organization. Used on the org's own Activity screen and in Admin. */
export function DonationReportBody({ org }: { org: Org }) {
  const { me } = useAuth()
  const canEditCost = me?.org_id === org.id   // the donor itself; admins see costs but don't set them
  const thisYear = new Date().getFullYear()
  const [year, setYear] = useState(thisYear)
  const [lines, setLines] = useState<ReportLine[] | null>(null)
  const [costs, setCosts] = useState<Costs>({})
  const [acks, setAcks] = useState<Record<string, Recipient['ack']>>({})
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    setLines(null)
    setErr(null)
    Promise.all([
      loadLines(org.id, new Date(year, 0, 1), new Date(year + 1, 0, 1)),
      supabase.from('donation_costs').select('line_item_id,unit_cost').eq('org_id', org.id),
      supabase.rpc('donation_acknowledgments', { p_poster: org.id, p_since: DONATION_TERMS_SINCE }),
    ]).then(([l, c, a]) => {
      if (!live) return
      if (c.error) throw c.error
      if (a.error) throw a.error
      setCosts(Object.fromEntries(((c.data ?? []) as { line_item_id: string; unit_cost: number }[]).map((r) => [r.line_item_id, Number(r.unit_cost)])))
      setAcks(Object.fromEntries(((a.data ?? []) as { org_id: string; accepted_at: string | null; accepted_by: string | null }[]).map((r) => [r.org_id, r])))
      setLines(l)
    }).catch((e: Error) => { if (live) setErr(e.message) })
    return () => { live = false }
  }, [org.id, year])

  const stats = useMemo(() => {
    if (!lines) return null
    const exchanges = new Set(lines.map((l) => l.claimId))
    const cats = new Map<string, number>()
    for (const l of lines) cats.set(l.category, (cats.get(l.category) ?? 0) + 1)
    const recipients = new Map<string, Recipient>()
    for (const l of lines) {
      const r = recipients.get(l.receiverId) ?? {
        id: l.receiverId, name: l.receivedBy, legalName: l.receiverLegalName, ein: l.receiverEin,
        address: l.receiverAddress, items: 0, ack: acks[l.receiverId] ?? null,
      }
      r.items++
      recipients.set(l.receiverId, r)
    }
    const costed = lines.filter((l) => costs[l.lineItemId] != null)
    const costTotal = costed.reduce((n, l) => n + costs[l.lineItemId] * l.quantity, 0)
    return {
      exchanges: exchanges.size, units: totalsByUnit(lines), cats: [...cats.entries()].sort((a, b) => b[1] - a[1]),
      recipients: [...recipients.values()].sort((a, b) => a.legalName.localeCompare(b.legalName)),
      costed: costed.length, costTotal,
    }
  }, [lines, costs, acks])

  const isCurrent = year === thisYear
  const through = isCurrent
    ? `January 1 through ${new Date().toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}, ${year}`
    : `January 1 through December 31, ${year}`

  return (
    <div className="report">
      <div className="seg no-print" role="group" aria-label="Year">
        <button className={isCurrent ? 'on' : ''} aria-pressed={isCurrent} onClick={() => setYear(thisYear)}>This year ({thisYear})</button>
        <button className={!isCurrent ? 'on' : ''} aria-pressed={!isCurrent} onClick={() => setYear(thisYear - 1)}>Last year ({thisYear - 1})</button>
      </div>

      <header className="report-head">
        <h2>Food donated through Don't Waste It</h2>
        <p><strong>{org.name}</strong><br />{org.street}, {org.city}, {org.state} {org.zip}</p>
        <p>{through}</p>
        <p className="muted">Prepared {new Date().toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })}</p>
      </header>

      {err && <p className="error" role="alert">Couldn't load the report: {err}</p>}
      {!lines && !err && <p className="muted">Loading…</p>}

      {lines && stats && (lines.length === 0 ? (
        <p className="muted">Nothing you posted was picked up or delivered in {year}. Food shows up here once the exchange is marked complete.</p>
      ) : <>
        <div className="actions no-print">
          <button className="btn" onClick={() => window.print()}>Print or save as PDF</button>
          <button className="btn secondary" onClick={() => download(`dont-waste-it-donations-${year}-${slug(org.name)}.csv`, toCsv(lines, costs))}>Download spreadsheet (CSV)</button>
        </div>

        <div className="report-summary">
          <p><strong>{stats.exchanges}</strong> {stats.exchanges === 1 ? 'exchange' : 'exchanges'} with <strong>{stats.recipients.length}</strong> {stats.recipients.length === 1 ? 'pantry' : 'pantries'}, {lines.length} {lines.length === 1 ? 'item' : 'items'} in all.</p>
          <p><strong>Total given:</strong> {stats.units.map(([u, q]) => `${num(q)} ${u}`).join(', ')}</p>
          <p><strong>By category:</strong> {stats.cats.map(([c, n]) => `${catLabel(c)} (${n})`).join(', ')}</p>
          {stats.costed > 0 && (
            <p><strong>Your cost, as entered:</strong> {money(stats.costTotal)}
              {stats.costed < lines.length && <span className="muted"> ({stats.costed} of {lines.length} items have a cost)</span>}</p>
          )}
        </div>

        {canEditCost && (
          <p className="muted no-print">Optional: enter what one unit of each item cost you, and the report adds it up. Only your organization and Don't Waste It admins can see costs. It saves when you leave the field.</p>
        )}

        <div className="table-wrap">
          <table className="report-table">
            <thead>
              <tr><th>Date</th><th>Item</th><th>Category</th><th className="numcol">Qty</th><th>Unit</th><th>Best by</th><th className="numcol">Cost / unit</th><th className="numcol">Cost</th><th>Received by</th><th>Handoff</th></tr>
            </thead>
            <tbody>
              {lines.map((l) => {
                const c = costs[l.lineItemId]
                return (
                <tr key={`${l.claimId}-${l.lineItemId}`}>
                  <td className="nowrap">{fmtDay(l.date)}</td>
                  <td>{l.item}</td>
                  <td>{catLabel(l.category)}</td>
                  <td className="numcol">{num(l.quantity)}</td>
                  <td>{l.unit}</td>
                  <td className="nowrap">{fmtBestBy(l.bestBy)}</td>
                  <td className="numcol nowrap">
                    {canEditCost && <span className="no-print">
                      <CostInput lineItemId={l.lineItemId} value={c}
                        onSaved={(v) => setCosts((m) => { const n = { ...m }; if (v == null) delete n[l.lineItemId]; else n[l.lineItemId] = v; return n })} />
                    </span>}
                    <span className={canEditCost ? 'print-only' : ''}>{c != null ? money(c) : ''}</span>
                  </td>
                  <td className="numcol nowrap">{c != null ? money(c * l.quantity) : ''}</td>
                  <td>{l.receiverLegalName}<span className="addr">EIN {l.receiverEin || 'not on file'}</span></td>
                  <td>{l.method === 'pickup' ? 'Pickup' : 'Delivery'}</td>
                </tr>
                )
              })}
            </tbody>
          </table>
        </div>

        <h3 className="report-sub">Pantries that received this food</h3>
        {stats.recipients.map((r) => (
          <div className="recipient" key={r.id}>
            <p><strong>{r.legalName}</strong>{r.legalName !== r.name && <> ({r.name})</>}<br />
              EIN {r.ein || 'not on file'} · {r.address}<br />
              <span className="muted">{r.items} {r.items === 1 ? 'item' : 'items'} on this report</span></p>
            {r.ack?.accepted_at ? (
              <p>Accepted the Don't Waste It User Agreement on {fmtDay(r.ack.accepted_at)}{r.ack.accepted_by ? `, accepted by ${r.ack.accepted_by}` : ''}.
                Under it, this pantry confirmed that donated food will be used only for the care of the ill, the needy or infants;
                that it will not be sold or traded for money, other property or services; and that no goods or services were
                given to the donor in exchange for the food.</p>
            ) : (
              <p className="warn-text">This pantry hasn't accepted the current User Agreement yet, which includes its confirmation that the food is used only for the care of the needy, isn't sold or traded, and that nothing is given in exchange. It will be asked the next time someone there opens the app.</p>
            )}
          </div>
        ))}
      </>)}

      <p className="muted report-foot">
        Lists food {org.name} posted on Don't Waste It that a pantry claimed and that was marked picked up or delivered.
        Quantities are what was entered on the post, and any costs are what {org.name} entered. Don't Waste It doesn't
        value the food or give tax advice; check with your tax advisor on what you can deduct and how to value donated inventory.
      </p>
    </div>
  )
}

/** /activity/report for the signed-in organization. */
export default function DonationReport() {
  const { org } = useAuth()
  return (
    <Page title="Donation report" action={<Link className="btn link no-print" to="/activity">‹ Activity</Link>}>
      <DonationReportBody org={org!} />
    </Page>
  )
}
