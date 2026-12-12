import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth'
import { supabase } from '../lib/supabase'
import { catLabel, type Org } from '../lib/types'
import { num } from '../lib/format'
import { Page } from '../components/Common'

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
  claimer: { name: string; street: string; city: string; state: string; zip: string } | null
  post: { id: string; org_id: string; created_at: string }
  claim_items: { quantity: number; line_items: { name: string; category: string; unit: string; best_by: string | null } | null }[]
}

type ReportLine = {
  date: string          // when the handoff was marked complete
  item: string
  category: string
  quantity: number
  unit: string
  bestBy: string | null
  receivedBy: string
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
      .select('id,method,completed_at,claimer:organizations!claimer_org_id(name,street,city,state,zip),post:posts!inner(id,org_id,created_at),claim_items(quantity,line_items(name,category,unit,best_by))')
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
      date: c.completed_at,
      item: ci.line_items!.name,
      category: ci.line_items!.category,
      quantity: Number(ci.quantity),
      unit: ci.line_items!.unit,
      bestBy: ci.line_items!.best_by,
      receivedBy: c.claimer?.name ?? 'Unknown pantry',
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

function toCsv(lines: ReportLine[]): string {
  const head = ['Date given', 'Item', 'Category', 'Quantity', 'Unit', 'Best by', 'Received by', 'Recipient address', 'Handoff', 'Exchange ID']
  const body = lines.map((l) => [
    isoDay(l.date), l.item, catLabel(l.category), num(l.quantity), l.unit, l.bestBy ?? '',
    l.receivedBy, l.receiverAddress, l.method === 'pickup' ? 'Pickup' : 'Delivery', l.claimId,
  ])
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

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'org'

/** The report for one organization. Used on the org's own Activity screen and in Admin. */
export function DonationReportBody({ org }: { org: Org }) {
  const thisYear = new Date().getFullYear()
  const [year, setYear] = useState(thisYear)
  const [lines, setLines] = useState<ReportLine[] | null>(null)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    setLines(null)
    setErr(null)
    loadLines(org.id, new Date(year, 0, 1), new Date(year + 1, 0, 1))
      .then((l) => { if (live) setLines(l) })
      .catch((e: Error) => { if (live) setErr(e.message) })
    return () => { live = false }
  }, [org.id, year])

  const stats = useMemo(() => {
    if (!lines) return null
    const pantries = new Set(lines.map((l) => l.receivedBy))
    const exchanges = new Set(lines.map((l) => l.claimId))
    const cats = new Map<string, number>()
    for (const l of lines) cats.set(l.category, (cats.get(l.category) ?? 0) + 1)
    return { pantries: pantries.size, exchanges: exchanges.size, units: totalsByUnit(lines), cats: [...cats.entries()].sort((a, b) => b[1] - a[1]) }
  }, [lines])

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
          <button className="btn secondary" onClick={() => download(`dont-waste-it-donations-${year}-${slug(org.name)}.csv`, toCsv(lines))}>Download spreadsheet (CSV)</button>
        </div>

        <div className="report-summary">
          <p><strong>{stats.exchanges}</strong> {stats.exchanges === 1 ? 'exchange' : 'exchanges'} with <strong>{stats.pantries}</strong> {stats.pantries === 1 ? 'pantry' : 'pantries'}, {lines.length} {lines.length === 1 ? 'item' : 'items'} in all.</p>
          <p><strong>Total given:</strong> {stats.units.map(([u, q]) => `${num(q)} ${u}`).join(', ')}</p>
          <p><strong>By category:</strong> {stats.cats.map(([c, n]) => `${catLabel(c)} (${n})`).join(', ')}</p>
        </div>

        <div className="table-wrap">
          <table className="report-table">
            <thead>
              <tr><th>Date</th><th>Item</th><th>Category</th><th className="numcol">Qty</th><th>Unit</th><th>Best by</th><th>Received by</th><th>Handoff</th></tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i}>
                  <td className="nowrap">{fmtDay(l.date)}</td>
                  <td>{l.item}</td>
                  <td>{catLabel(l.category)}</td>
                  <td className="numcol">{num(l.quantity)}</td>
                  <td>{l.unit}</td>
                  <td className="nowrap">{fmtBestBy(l.bestBy)}</td>
                  <td>{l.receivedBy}<span className="addr">{l.receiverAddress}</span></td>
                  <td>{l.method === 'pickup' ? 'Pickup' : 'Delivery'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </>)}

      <p className="muted report-foot">
        Lists food {org.name} posted on Don't Waste It that a pantry claimed and that was marked picked up or delivered.
        Quantities are what was entered on the post. This report doesn't put a dollar value on the food; check with your
        tax advisor on how to value donated inventory.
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
