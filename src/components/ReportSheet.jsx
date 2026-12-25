import { useState } from 'react'
import { REPORT_REASONS } from '../lib/safety'

// Small inline panel: pick a reason, optionally add a few words, send.
// `onSubmit(reason, details)` returns { error? }.
export default function ReportSheet({ title, onSubmit, onCancel }) {
  const [reason, setReason] = useState('')
  const [details, setDetails] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function send() {
    if (!reason || busy) return
    setBusy(true); setError('')
    const res = await onSubmit(reason, details)
    setBusy(false)
    if (res?.error) setError(res.error)
  }

  return (
    <div role="dialog" aria-label={title} style={{ background: 'var(--bg3)', border: '0.5px solid rgba(229,115,115,0.3)', borderRadius: 10, padding: '0.875rem', margin: '0.5rem 0' }}>
      <p style={{ fontSize: '13px', color: 'var(--white)', margin: '0 0 0.5rem' }}>{title}</p>
      <fieldset style={{ border: 'none', padding: 0, margin: 0 }}>
        <legend style={{ fontSize: '12px', color: 'var(--silver)', marginBottom: 4 }}>What is the concern?</legend>
        {REPORT_REASONS.map(r => (
          <label key={r.id} style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 44, fontSize: '13px', color: 'var(--cream)' }}>
            <input type="radio" name="report-reason" value={r.id} checked={reason === r.id} onChange={() => setReason(r.id)} />
            {r.label}
          </label>
        ))}
      </fieldset>
      <textarea
        value={details}
        onChange={e => setDetails(e.target.value.slice(0, 500))}
        placeholder="Optional: add a few words"
        aria-label="Optional details"
        style={{ minHeight: 60, resize: 'none', margin: '0.5rem 0', width: '100%' }}
      />
      {error && <p role="alert" style={{ fontSize: '12px', color: '#E57373', margin: '0 0 0.5rem' }}>{error}</p>}
      <div className="btn-row">
        <button className="btn" onClick={onCancel} style={{ flex: 1 }}>Cancel</button>
        <button className="btn" onClick={send} disabled={!reason || busy} style={{ flex: 1, color: '#E57373', borderColor: 'rgba(229,115,115,0.2)' }}>
          {busy ? 'Sending...' : 'Send report'}
        </button>
      </div>
      <p style={{ fontSize: '11px', color: 'var(--silver)', margin: '0.5rem 0 0' }}>
        Reports go privately to the Dinner with Jesus team. The person is not told who reported.
      </p>
    </div>
  )
}
