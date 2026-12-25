import { useState, useEffect } from 'react'
import { useAuth } from '../context/AuthContext'
import { useFamily } from '../hooks/useFamily'
import { supabase } from '../lib/supabase'
import { track } from '../lib/analytics'
import { reportMember, blockUser, unblockUser, listBlocked } from '../lib/safety'
import ReportSheet from '../components/ReportSheet'

const FAITH_LABELS = {
  1: 'Gentle, open-ended questions',
  2: 'One layer deeper',
  3: 'Challenging & application'
}

// Fallback only, used when the browser/WebView doesn't support
// Intl.supportedValuesOf (older Android WebViews) -- the database
// validates whatever is actually sent (groups_timezone_valid check
// constraint, 20260714000004_shared_dinner_session.sql) regardless of
// what this list offers, so a missing zone here is never a data-safety
// issue, only a convenience gap.
const FALLBACK_TIMEZONES = [
  'America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix',
  'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu',
  'America/Sao_Paulo', 'Europe/London', 'Europe/Paris', 'Europe/Moscow',
  'Africa/Johannesburg', 'Asia/Dubai', 'Asia/Kolkata', 'Asia/Shanghai',
  'Asia/Tokyo', 'Australia/Sydney', 'Pacific/Auckland', 'UTC'
]

// Full worldwide IANA zone list where the runtime supports it (all
// modern Chrome/Android WebViews and desktop browsers do); falls back
// to a small curated set on anything older rather than crashing.
function getAllTimezones() {
  try {
    if (typeof Intl.supportedValuesOf === 'function') {
      return Intl.supportedValuesOf('timeZone')
    }
  } catch (err) {}
  return FALLBACK_TIMEZONES
}

// Validates a typed/pasted timezone against the ACTUAL supported list
// (not just "looks like a zone name") before anything is ever sent to
// the database -- case-insensitive match, normalized to the list's own
// canonical casing so what's stored always matches what Intl and
// Postgres both resolve identically. Returns null for anything not a
// real match, including friendly-but-non-IANA text like "Eastern Time"
// or "GMT+5".
function resolveTimezoneInput(input, allTimezones) {
  const trimmed = (input || '').trim()
  if (!trimmed) return null
  const exact = allTimezones.find(tz => tz === trimmed)
  if (exact) return exact
  const lower = trimmed.toLowerCase()
  return allTimezones.find(tz => tz.toLowerCase() === lower) || null
}

function detectDeviceTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone
  } catch (err) {
    return null
  }
}

// get_or_create_tonight_session() (20260714000004_shared_dinner_session.sql)
// is the single, atomic, server-side "lock tonight's verse" operation --
// see HomePage.jsx's copy of this same comment for why the client-side
// check-then-upsert this replaced was a real race, and why there's no
// separate "alreadyLocked" branch to handle anymore (the RPC is
// idempotent -- calling it when a verse is already locked just returns
// the existing session).
async function lockVerseForGroup(groupId) {
  if (!groupId) return { error: 'No group found' }
  const { data, error } = await supabase.rpc('get_or_create_tonight_session', {
    group_id_input: groupId
  })
  if (error || !data || data.length === 0) return { error: 'Could not lock verse' }
  return { success: true, wasCreated: data[0].was_created }
}

const memberAction = { background: 'none', border: 'none', color: 'var(--silver)', fontSize: '11px', cursor: 'pointer', minHeight: 44, padding: '0 8px' }

export default function SettingsPage({ isAdmin = false, onOpenAdmin }) {
  const { user, profile, signOut, updateProfile, deleteAccount } = useAuth()
  const { group, members, memberProfiles, createGroup, joinGroup, leaveGroup, transferOwnership, deleteGroup, removeMember, reload: reloadFamily } = useFamily()

  const [toast, setToast] = useState('')
  const [mode, setMode] = useState('none')
  const [newGroupName, setNewGroupName] = useState('')
  const [joinCode, setJoinCode] = useState('')
  const [creating, setCreating] = useState(false)
  const [joining, setJoining] = useState(false)
  const [showLeaveConfirm, setShowLeaveConfirm] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [verseLocked, setVerseLocked] = useState(false)
  const [lockingVerse, setLockingVerse] = useState(false)
  const [accountMode, setAccountMode] = useState('none')
  const [newName, setNewName] = useState('')
  const [newEmail, setNewEmail] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [accountSaving, setAccountSaving] = useState(false)
  const [removeConfirm, setRemoveConfirm] = useState(null) // { id, name } of member pending removal
  const [removing, setRemoving] = useState(false)
  const [reportTarget, setReportTarget] = useState(null) // { id, name } of member being reported
  const [blockTarget, setBlockTarget] = useState(null)   // { id, name } pending block confirmation
  const [blocked, setBlocked] = useState([])             // people this person has blocked
  const [savingTimezone, setSavingTimezone] = useState(false)
  const [tzInput, setTzInput] = useState('')
  const [showTransfer, setShowTransfer] = useState(false)
  const [transferTarget, setTransferTarget] = useState('')
  const [transferring, setTransferring] = useState(false)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [deleteConfirmText, setDeleteConfirmText] = useState('')
  const [showDeleteAccountConfirm, setShowDeleteAccountConfirm] = useState(false)
  const [deleteAccountText, setDeleteAccountText] = useState('')
  const [deletingAccount, setDeletingAccount] = useState(false)
  const [deletingTable, setDeletingTable] = useState(false)

  // Populated once; Intl.supportedValuesOf('timeZone') returns ~400+
  // real IANA zone names on any modern runtime -- computed once per
  // mount, not per render, since it never changes during a session.
  const [allTimezones] = useState(getAllTimezones)

  useEffect(() => {
    if (!user?.id) return
    listBlocked().then(res => { if (res.data) setBlocked(res.data) })
  }, [user?.id, group?.id])

  async function handleReportMember(reason, details) {
    const res = await reportMember(reportTarget.id, reason, details)
    if (res.error) return res
    setReportTarget(null)
    showToast('Thank you. We will look at it privately.')
    return {}
  }

  async function handleBlockMember() {
    const target = blockTarget
    setBlockTarget(null)
    const res = await blockUser(target.id)
    if (res.error) { showToast(res.error); return }
    setBlocked(prev => prev.some(b => b.id === target.id) ? prev : [...prev, target])
    showToast(`${target.name} is blocked. Their notes are hidden from you.`)
  }

  async function handleUnblock(b) {
    const res = await unblockUser(b.id)
    if (res.error) { showToast(res.error); return }
    setBlocked(prev => prev.filter(x => x.id !== b.id))
    showToast(`${b.name} is unblocked.`)
  }

  useEffect(() => {
    setTzInput(group?.timezone || '')
  }, [group?.timezone])

  // memberProfiles (id + name only, never email) comes from useFamily(),
  // which sources it from the get_my_group_members() RPC -- profiles
  // has no same-group SELECT policy, so a direct query here would
  // return nothing for anyone but the caller's own row.
  useEffect(() => {
    checkVerseLocked()
  }, [group])

  async function checkVerseLocked() {
    if (!group?.id) return
    // get_canonical_dinner_date_for_group() resolves "today" using the
    // group's own timezone + 4am cutoff, server-side -- not a
    // client-computed date, and without the side effect of creating a
    // session just to check whether one exists yet.
    const { data: today } = await supabase.rpc('get_canonical_dinner_date_for_group', {
      group_id_input: group.id
    })
    if (!today) return
    const { data } = await supabase
      .from('group_verse')
      .select('id')
      .eq('group_id', group.id)
      .eq('verse_date', today)
      .single()
    setVerseLocked(!!data)
  }

  async function handleLockVerse() {
    if (!group?.id) { showToast('You need a dinner circle first.'); return }
    setLockingVerse(true)
    const result = await lockVerseForGroup(group.id)
    if (result.success) {
      track('verse_locked')
      showToast(result.wasCreated ? "Tonight's table is ready. 🙏" : 'Tonight\'s table was already set. 🙏')
      setVerseLocked(true)
    } else {
      showToast(result.error || 'Could not set verse. Try again.')
    }
    setLockingVerse(false)
  }

  async function handleChangeTimezone(tz) {
    if (!group?.id || !group.isOwner) return
    // Validated against the ACTUAL supported IANA list before this
    // call ever reaches the network -- rejects friendly-but-non-IANA
    // text ("Eastern Time", "GMT+5") and typos with a clear message,
    // rather than relying solely on the database's own
    // groups_timezone_valid check constraint to catch it after the
    // fact. That constraint still exists and still enforces this
    // server-side regardless -- this is an additional, earlier gate,
    // not a replacement for it.
    const resolved = resolveTimezoneInput(tz, allTimezones)
    if (!resolved) {
      showToast('Not a recognized timezone. Choose one from the suggestions, or use "my device\'s timezone."')
      return
    }
    if (resolved === group.timezone) return
    setSavingTimezone(true)
    try {
      // groups_update_owner RLS policy already permits this (owner-only
      // update on their own group). DST is handled entirely by
      // Postgres resolving this IANA name at query time (see
      // canonical_dinner_date()), never by a stored offset here, so
      // switching zones is inherently DST-safe with no extra logic
      // needed on this end.
      const { error } = await supabase.from('groups').update({ timezone: resolved }).eq('id', group.id)
      if (error) throw error
      setTzInput(resolved)
      await reloadFamily()
      showToast('Table timezone updated. Future dinners will use it. ✓')
    } catch (err) {
      console.error('[settings:handleChangeTimezone]', err?.message)
      showToast('Could not update timezone. Try again.')
    }
    setSavingTimezone(false)
  }

  function handleUseDeviceTimezone() {
    const detected = detectDeviceTimezone()
    if (!detected) { showToast('Could not detect your device timezone.'); return }
    setTzInput(detected)
    handleChangeTimezone(detected)
  }

  function showToast(msg) {
    setToast(msg)
    setTimeout(() => setToast(''), 2800)
  }

  async function handleCreateGroup() {
    if (!newGroupName.trim()) { showToast('Give your group a name first.'); return }
    setCreating(true)
    const result = await createGroup(newGroupName)
    if (result.error) {
      showToast(result.error)
    } else {
      setNewGroupName('')
      setMode('none')
      track('group_created')
      showToast(`${result.group.name} is ready! 🙏`)
    }
    setCreating(false)
  }

  async function handleJoinGroup() {
    if (!joinCode.trim() || joinCode.length !== 6) { showToast('Enter a valid 6-character code.'); return }
    setJoining(true)
    const result = await joinGroup(joinCode)
    if (result.error) {
      showToast(result.error)
    } else {
      setJoinCode('')
      setMode('none')
      track('group_joined')
      showToast(`Welcome to ${result.groupName}! 🙏`)
    }
    setJoining(false)
  }

  async function handleLeaveGroup() {
    setLeaving(true)
    const result = await leaveGroup()
    if (result.error) {
      showToast(result.error)
    } else {
      setShowLeaveConfirm(false)
      showToast('You have left the group.')
    }
    setLeaving(false)
  }

  async function handleTransferOwnership() {
    if (!transferTarget) { showToast('Choose who takes over first.'); return }
    setTransferring(true)
    const result = await transferOwnership(transferTarget)
    if (result.error) {
      showToast(result.error)
    } else {
      setShowTransfer(false)
      setTransferTarget('')
      showToast('Ownership transferred. ✓')
    }
    setTransferring(false)
  }

  async function handleDeleteAccount() {
    if (deleteAccountText !== 'DELETE') return
    setDeletingAccount(true)
    const result = await deleteAccount()
    if (result.error) {
      showToast(result.error)
      setDeletingAccount(false)
    }
    // On success, signOut() inside deleteAccount() already fired --
    // AuthContext's onAuthStateChange listener takes App.jsx back to
    // AuthPage on its own; nothing else to do here.
  }

  async function handleDeleteGroup() {
    if (deleteConfirmText !== group?.name) return
    setDeletingTable(true)
    const result = await deleteGroup()
    if (result.error) {
      showToast(result.error)
    } else {
      setShowDeleteConfirm(false)
      setDeleteConfirmText('')
      showToast('The table has been deleted.')
    }
    setDeletingTable(false)
  }

  async function handleRemoveMember() {
    if (!removeConfirm) return
    setRemoving(true)
    const result = await removeMember(removeConfirm.id)
    if (result.error) {
      showToast(result.error)
    } else {
      // removeMember() already reloads group/memberProfiles internally
      // on success (see useFamily.js) -- no separate refresh needed here.
      showToast(`${removeConfirm.name} has been removed from the table.`)
    }
    setRemoveConfirm(null)
    setRemoving(false)
  }

  function copyInviteCode() {
    navigator.clipboard.writeText(group.invite_code)
    showToast('Invite code copied! ✓')
  }

  function shareInviteCode() {
    const msg = `Hey — we set a place for you at our table tonight.\n\nWe're doing Dinner with Jesus — one verse, one real conversation, one prayer. Takes 15 minutes and it's genuinely special.\n\nDownload the app at flippingtables.ai and enter this code in Settings:\n\n${group.invite_code}\n\nDon't be late. 🙏`
    if (navigator.share) {
      navigator.share({ text: msg })
    } else {
      navigator.clipboard.writeText(msg)
      showToast('Invite message copied! ✓')
    }
  }

  async function handleFaithLevel(level) {
    const { error } = await updateProfile({ faith_level: level })
    if (error) {
      console.error('[settings:handleFaithLevel]', error.message)
      showToast('Could not update faith level. Try again.')
    } else {
      showToast('Faith journey level updated ✓')
    }
  }

  async function handleUpdateName() {
    if (!newName.trim()) { showToast('Enter a name.'); return }
    setAccountSaving(true)
    try {
      const { error } = await supabase.from('profiles').update({ name: newName.trim() }).eq('id', user.id)
      if (error) throw error
      await updateProfile({ name: newName.trim() })
      showToast('Name updated ✓')
      setAccountMode('none')
      setNewName('')
    } catch (err) { showToast('Could not update name. Try again.') }
    setAccountSaving(false)
  }

  async function handleUpdateEmail() {
    if (!newEmail.trim()) { showToast('Enter an email.'); return }
    setAccountSaving(true)
    try {
      const { error } = await supabase.auth.updateUser({ email: newEmail.trim() })
      if (error) throw error
      await supabase.from('profiles').update({ email: newEmail.trim() }).eq('id', user.id)
      showToast('Check your new email to confirm the change ✓')
      setAccountMode('none')
      setNewEmail('')
    } catch (err) { showToast(err.message || 'Could not update email.') }
    setAccountSaving(false)
  }

  async function handleUpdatePassword() {
    if (!newPassword) { showToast('Enter a password.'); return }
    if (newPassword.length < 6) { showToast('Password must be at least 6 characters.'); return }
    if (newPassword !== confirmPassword) { showToast('Passwords do not match.'); return }
    setAccountSaving(true)
    try {
      const { error } = await supabase.auth.updateUser({ password: newPassword })
      if (error) throw error
      showToast('Password updated ✓')
      setAccountMode('none')
      setNewPassword('')
      setConfirmPassword('')
    } catch (err) { showToast(err.message || 'Could not update password.') }
    setAccountSaving(false)
  }

  return (
    <div className="screen" style={{ paddingTop: '1rem' }}>
      <h2 style={{ fontFamily: 'Lora, serif', fontSize: '1.3rem', fontWeight: 600, color: 'var(--white)', marginBottom: '0.25rem' }}>Settings</h2>
      <p style={{ fontSize: '13px', color: 'var(--silver)', fontWeight: 300, marginBottom: '1.25rem' }}>Your table, your way.</p>

      {/* Account */}
      <span className="section-label">Your Account</span>
      <div className="card" style={{ marginBottom: '1.5rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: accountMode === 'none' ? 0 : '1rem' }}>
          <div style={{ width: 42, height: 42, borderRadius: '50%', background: 'var(--bg4)', border: '0.5px solid var(--border-gold)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '1rem', color: 'var(--gold)', fontWeight: 500, flexShrink: 0 }}>
            {profile?.name?.charAt(0) || '?'}
          </div>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: '15px', color: 'var(--white)' }}>{profile?.name}</div>
            <div style={{ fontSize: '12px', color: 'var(--silver)', marginTop: 2 }}>{profile?.email || user?.email || ''}</div>
          </div>
          <button onClick={() => setAccountMode(accountMode === 'none' ? 'menu' : 'none')} style={{ background: 'none', border: '0.5px solid var(--border)', borderRadius: 8, padding: '6px 12px', color: 'var(--silver)', fontSize: '12px', cursor: 'pointer' }}>
            {accountMode === 'none' ? 'Edit' : 'Cancel'}
          </button>
        </div>
        {accountMode === 'menu' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: '0.75rem' }}>
            <button className="btn" style={{ width: '100%', textAlign: 'left', fontSize: '13px' }} onClick={() => { setNewName(profile?.name || ''); setAccountMode('name') }}>✏️ Change display name</button>
            <button className="btn" style={{ width: '100%', textAlign: 'left', fontSize: '13px' }} onClick={() => { setNewEmail(profile?.email || ''); setAccountMode('email') }}>📧 Change email</button>
            <button className="btn" style={{ width: '100%', textAlign: 'left', fontSize: '13px' }} onClick={() => setAccountMode('password')}>🔒 Change password</button>
          </div>
        )}
        {accountMode === 'name' && (
          <div style={{ marginTop: '0.75rem' }}>
            <p style={{ fontSize: '12px', color: 'var(--silver)', marginBottom: '0.5rem' }}>Display name</p>
            <input type="text" value={newName} onChange={e => setNewName(e.target.value)} placeholder="Your name" maxLength={40} style={{ marginBottom: 8 }} />
            <div className="btn-row">
              <button className="btn" onClick={() => setAccountMode('menu')}>Cancel</button>
              <button className="btn btn-gold" onClick={handleUpdateName} disabled={accountSaving}>{accountSaving ? 'Saving...' : 'Save'}</button>
            </div>
          </div>
        )}
        {accountMode === 'email' && (
          <div style={{ marginTop: '0.75rem' }}>
            <p style={{ fontSize: '12px', color: 'var(--silver)', marginBottom: '0.5rem' }}>New email address</p>
            <input type="email" value={newEmail} onChange={e => setNewEmail(e.target.value)} placeholder="new@email.com" style={{ marginBottom: 8 }} />
            <p style={{ fontSize: '11px', color: 'var(--silver)', opacity: 0.6, marginBottom: 8, fontStyle: 'italic' }}>You'll need to confirm the change from your new email address.</p>
            <div className="btn-row">
              <button className="btn" onClick={() => setAccountMode('menu')}>Cancel</button>
              <button className="btn btn-gold" onClick={handleUpdateEmail} disabled={accountSaving}>{accountSaving ? 'Saving...' : 'Save'}</button>
            </div>
          </div>
        )}
        {accountMode === 'password' && (
          <div style={{ marginTop: '0.75rem' }}>
            <p style={{ fontSize: '12px', color: 'var(--silver)', marginBottom: '0.5rem' }}>New password</p>
            <input type="password" value={newPassword} onChange={e => setNewPassword(e.target.value)} placeholder="New password (min 6 characters)" minLength={6} style={{ marginBottom: 8 }} />
            <input type="password" value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} placeholder="Confirm new password" minLength={6} style={{ marginBottom: 8 }} />
            <div className="btn-row">
              <button className="btn" onClick={() => setAccountMode('menu')}>Cancel</button>
              <button className="btn btn-gold" onClick={handleUpdatePassword} disabled={accountSaving}>{accountSaving ? 'Saving...' : 'Save'}</button>
            </div>
          </div>
        )}
      </div>

      {/* Dinner Circle */}
      <span className="section-label">Your Dinner Circle</span>
      {group ? (
        <div className="card" style={{ marginBottom: '1.5rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.25rem' }}>
            <p style={{ fontSize: '14px', color: 'var(--white)', fontWeight: 500, margin: 0 }}>{group.name}</p>
            <span style={{ fontSize: '11px', color: 'var(--gold)', opacity: 0.7 }}>{group.isOwner ? '⭐ Owner' : 'Member'}</span>
          </div>

          {/* Members */}
          <div style={{ marginBottom: '1rem', marginTop: '0.5rem' }}>
            <p style={{ fontSize: '12px', color: 'var(--silver)', marginBottom: '0.5rem', fontWeight: 300 }}>
              At the table:
            </p>
            {memberProfiles.length > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {memberProfiles.map(m => {
                  const isSelf = m.id === user.id
                  const canRemove = group.isOwner && !isSelf
                  return (
                    <div
                      key={m.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        fontSize: '12px',
                        color: 'var(--cream)',
                        background: 'var(--bg3)',
                        border: '0.5px solid var(--border)',
                        borderRadius: 8,
                        padding: '2px 4px 2px 12px'
                      }}
                    >
                      <span>{m.name}{isSelf ? ' (you)' : ''}</span>
                      {!isSelf && (
                        <span style={{ display: 'flex' }}>
                          <button onClick={() => setReportTarget({ id: m.id, name: m.name })} aria-label={`Report ${m.name}`} style={memberAction}>Report</button>
                          <button onClick={() => setBlockTarget({ id: m.id, name: m.name })} aria-label={`Block ${m.name}`} style={memberAction}>Block</button>
                          {canRemove && <button onClick={() => setRemoveConfirm({ id: m.id, name: m.name })} aria-label={`Remove ${m.name} from the table`} style={{ ...memberAction, color: '#E57373' }}>Remove</button>}
                        </span>
                      )}
                    </div>
                  )
                })}
              </div>
            ) : (
              <p style={{ fontSize: '12px', color: 'var(--silver)', fontStyle: 'italic' }}>Just you so far. Share your code to invite others.</p>
            )}
          </div>

          {reportTarget && (
            <ReportSheet title={`Report ${reportTarget.name}`} onSubmit={handleReportMember} onCancel={() => setReportTarget(null)} />
          )}
          {blockTarget && (
            <div style={{ background: 'var(--bg3)', borderRadius: 10, padding: '0.875rem', marginBottom: '0.875rem', border: '0.5px solid rgba(229,115,115,0.3)', textAlign: 'center' }}>
              <p style={{ fontSize: '13px', color: 'var(--white)', marginBottom: '0.75rem' }}>
                Block {blockTarget.name}? Their notes at this table will be hidden from you. They are not told.
              </p>
              <div className="btn-row">
                <button className="btn" onClick={() => setBlockTarget(null)} style={{ flex: 1 }}>Cancel</button>
                <button className="btn" onClick={handleBlockMember} style={{ flex: 1, color: '#E57373', borderColor: 'rgba(229,115,115,0.2)' }}>Yes, block</button>
              </div>
            </div>
          )}
          {blocked.length > 0 && (
            <div style={{ marginBottom: '0.875rem' }}>
              <p style={{ fontSize: '12px', color: 'var(--silver)', marginBottom: '0.4rem', fontWeight: 300 }}>People you blocked:</p>
              {blocked.map(b => (
                <div key={b.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '12px', color: 'var(--cream)' }}>
                  <span>{b.name}</span>
                  <button onClick={() => handleUnblock(b)} style={memberAction}>Unblock</button>
                </div>
              ))}
            </div>
          )}

          {/* Remove confirmation */}
          {removeConfirm && (
            <div style={{ background: 'var(--bg3)', borderRadius: 10, padding: '0.875rem', marginBottom: '0.875rem', border: '0.5px solid rgba(229,115,115,0.3)', textAlign: 'center' }}>
              <p style={{ fontSize: '13px', color: 'var(--white)', marginBottom: '0.75rem' }}>
                Remove {removeConfirm.name} from {group.name}? They'll need a new invite code to rejoin.
              </p>
              <div className="btn-row">
                <button className="btn" onClick={() => setRemoveConfirm(null)} style={{ flex: 1 }}>Cancel</button>
                <button
                  className="btn"
                  onClick={handleRemoveMember}
                  disabled={removing}
                  style={{ flex: 1, color: '#E57373', borderColor: 'rgba(229,115,115,0.2)' }}
                >
                  {removing ? 'Removing...' : 'Yes, remove'}
                </button>
              </div>
            </div>
          )}

          {/* Lock verse + instructions */}
          <div style={{ background: 'var(--bg3)', borderRadius: 10, padding: '0.875rem', marginBottom: '0.875rem', border: '0.5px solid var(--border)' }}>
            <p style={{ fontSize: '12px', color: 'var(--silver)', marginBottom: '0.75rem', lineHeight: 1.6 }}>
              <span style={{ color: 'var(--gold)', fontWeight: 500 }}>Before you invite:</span> Set tonight's verse first so everyone sees the same one. Then share your code.
            </p>
            <button
              className="btn"
              style={{ width: '100%', background: verseLocked ? 'var(--bg4)' : 'var(--gold-soft)', borderColor: 'var(--border-gold)', color: verseLocked ? 'var(--silver)' : 'var(--gold)', fontSize: '13px' }}
              onClick={handleLockVerse}
              disabled={lockingVerse || verseLocked}
            >
              {lockingVerse ? 'Setting the table...' : verseLocked ? "✓ Tonight's verse is set" : "🔒 Set tonight's verse"}
            </button>
          </div>

          {/* Table timezone — owner only. Determines when "tonight's"
              dinner day starts/ends (4am local cutoff) for every member,
              regardless of their own device's timezone. */}
          {group.isOwner && (
            <div style={{ background: 'var(--bg3)', borderRadius: 10, padding: '0.875rem', marginBottom: '0.875rem', border: '0.5px solid var(--border)' }}>
              <p style={{ fontSize: '12px', color: 'var(--silver)', marginBottom: '0.5rem', lineHeight: 1.6 }}>
                <span style={{ color: 'var(--gold)', fontWeight: 500 }}>Table timezone:</span> used to decide when tonight's dinner begins for everyone at the table, no matter where they are.
              </p>
              <p style={{ fontSize: '12px', color: 'var(--cream)', marginBottom: '0.5rem' }}>
                Currently: <strong>{group.timezone || 'America/Chicago'}</strong>
              </p>
              <button
                className="btn"
                style={{ width: '100%', marginBottom: 8, fontSize: '12px' }}
                onClick={handleUseDeviceTimezone}
                disabled={savingTimezone}
              >
                📍 Use my device's timezone
              </button>
              <input
                type="text"
                list="dwj-timezone-options"
                value={tzInput}
                onChange={e => setTzInput(e.target.value)}
                placeholder="Search or type an IANA timezone (e.g. Europe/London)"
                disabled={savingTimezone}
                style={{ marginBottom: 8 }}
              />
              <datalist id="dwj-timezone-options">
                {allTimezones.map(tz => <option key={tz} value={tz} />)}
              </datalist>
              {tzInput.trim() && (() => {
                const resolved = resolveTimezoneInput(tzInput, allTimezones)
                return (
                  <p style={{ fontSize: '11px', marginBottom: 8, color: resolved ? 'var(--gold)' : '#E57373' }}>
                    {resolved ? `✓ Recognized — ${resolved}` : '✕ Not a recognized IANA timezone. Pick a suggestion or use "my device\'s timezone."'}
                  </p>
                )
              })()}
              <button
                className="btn btn-gold"
                style={{ width: '100%', fontSize: '13px' }}
                onClick={() => handleChangeTimezone(tzInput)}
                disabled={savingTimezone || !resolveTimezoneInput(tzInput, allTimezones) || resolveTimezoneInput(tzInput, allTimezones) === group.timezone}
              >
                {savingTimezone ? 'Saving...' : 'Save timezone'}
              </button>
              <p style={{ fontSize: '11px', color: 'var(--silver)', opacity: 0.6, marginTop: '0.5rem', fontStyle: 'italic' }}>
                Any real-world (IANA) timezone works, worldwide. Daylight saving is handled automatically — this is never a fixed offset.
              </p>
            </div>
          )}

          {/* Invite code */}
          <p style={{ fontSize: '12px', color: 'var(--silver)', marginBottom: '0.75rem', fontWeight: 300 }}>Share this code so others can join your table.</p>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, background: 'var(--bg3)', borderRadius: 10, padding: '0.875rem 1rem', border: '0.5px solid var(--border-gold)', marginBottom: '0.875rem' }}>
            <div style={{ fontFamily: 'Lora, serif', fontSize: '1.8rem', fontWeight: 600, color: 'var(--gold)', letterSpacing: '0.2em', flex: 1, textAlign: 'center' }}>
              {group.invite_code}
            </div>
          </div>
          <div className="btn-row" style={{ marginBottom: '0.875rem' }}>
            <button className="btn" onClick={copyInviteCode}>📋 Copy code</button>
            <button className="btn btn-gold" onClick={shareInviteCode}>📤 Share invite</button>
          </div>

          {/* Ownership protection: a sole owner can't orphan the table
              by leaving (delete is the correct action instead); an
              owner of a multi-member table must transfer ownership
              before leaving. leave_group() (see
              20260725000001_group_ownership_protection.sql) enforces
              this server-side regardless of what this UI shows -- the
              conditional rendering below just guides toward the
              correct action instead of a dead-end error. */}
          {group.isOwner && memberProfiles.length > 1 && (
            <div style={{ marginTop: '0.5rem' }}>
              {!showTransfer ? (
                <button className="btn" onClick={() => setShowTransfer(true)} style={{ width: '100%', fontSize: '12px' }}>
                  👑 Transfer ownership
                </button>
              ) : (
                <div style={{ background: 'var(--bg3)', borderRadius: 10, padding: '0.875rem', border: '0.5px solid var(--border)', textAlign: 'center' }}>
                  <p style={{ fontSize: '13px', color: 'var(--white)', marginBottom: '0.625rem' }}>Who should take over as owner?</p>
                  <select value={transferTarget} onChange={e => setTransferTarget(e.target.value)} style={{ width: '100%', marginBottom: 8 }}>
                    <option value="">Choose a member...</option>
                    {memberProfiles.filter(m => m.id !== user.id).map(m => (
                      <option key={m.id} value={m.id}>{m.name}</option>
                    ))}
                  </select>
                  <div className="btn-row">
                    <button className="btn" onClick={() => { setShowTransfer(false); setTransferTarget('') }} style={{ flex: 1 }}>Cancel</button>
                    <button className="btn btn-gold" onClick={handleTransferOwnership} disabled={transferring || !transferTarget} style={{ flex: 1 }}>
                      {transferring ? 'Transferring...' : 'Transfer'}
                    </button>
                  </div>
                </div>
              )}
              {!showLeaveConfirm ? (
                <button className="btn" onClick={() => setShowLeaveConfirm(true)} style={{ width: '100%', fontSize: '12px', color: '#E57373', borderColor: 'rgba(229,115,115,0.2)', marginTop: '0.5rem' }}>
                  🚪 Leave this group
                </button>
              ) : (
                <div style={{ textAlign: 'center', marginTop: '0.5rem' }}>
                  <p style={{ fontSize: '13px', color: 'var(--silver)', marginBottom: '0.75rem' }}>Are you sure you want to leave {group.name}?</p>
                  <div className="btn-row">
                    <button className="btn" onClick={() => setShowLeaveConfirm(false)} style={{ flex: 1 }}>Cancel</button>
                    <button className="btn" onClick={handleLeaveGroup} disabled={leaving} style={{ flex: 1, color: '#E57373', borderColor: 'rgba(229,115,115,0.2)' }}>
                      {leaving ? 'Leaving...' : 'Yes, leave'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {group.isOwner && memberProfiles.length <= 1 && (
            !showDeleteConfirm ? (
              <button className="btn" onClick={() => setShowDeleteConfirm(true)} style={{ width: '100%', fontSize: '12px', color: '#E57373', borderColor: 'rgba(229,115,115,0.2)', marginTop: '0.5rem' }}>
                🗑 Delete this table
              </button>
            ) : (
              <div style={{ textAlign: 'center', marginTop: '0.5rem' }}>
                <p style={{ fontSize: '13px', color: 'var(--silver)', marginBottom: '0.5rem' }}>
                  This removes {group.name} from your account and your account only — your sign-in, your personal journal, and your own history are never touched or deleted.
                </p>
                <p style={{ fontSize: '12px', color: 'var(--silver)', marginBottom: '0.75rem', fontStyle: 'italic' }}>
                  Type <strong style={{ color: 'var(--cream)' }}>{group.name}</strong> to confirm.
                </p>
                <input
                  type="text"
                  value={deleteConfirmText}
                  onChange={e => setDeleteConfirmText(e.target.value)}
                  placeholder={group.name}
                  style={{ marginBottom: 8, textAlign: 'center' }}
                />
                <div className="btn-row">
                  <button className="btn" onClick={() => { setShowDeleteConfirm(false); setDeleteConfirmText('') }} style={{ flex: 1 }}>Cancel</button>
                  <button
                    className="btn"
                    onClick={handleDeleteGroup}
                    disabled={deletingTable || deleteConfirmText !== group.name}
                    style={{ flex: 1, color: '#E57373', borderColor: 'rgba(229,115,115,0.2)' }}
                  >
                    {deletingTable ? 'Deleting...' : 'Yes, delete'}
                  </button>
                </div>
              </div>
            )
          )}

          {!group.isOwner && (
            !showLeaveConfirm ? (
              <button className="btn" onClick={() => setShowLeaveConfirm(true)} style={{ width: '100%', fontSize: '12px', color: '#E57373', borderColor: 'rgba(229,115,115,0.2)', marginTop: '0.5rem' }}>
                🚪 Leave this group
              </button>
            ) : (
              <div style={{ textAlign: 'center', marginTop: '0.5rem' }}>
                <p style={{ fontSize: '13px', color: 'var(--silver)', marginBottom: '0.75rem' }}>Are you sure you want to leave {group.name}?</p>
                <div className="btn-row">
                  <button className="btn" onClick={() => setShowLeaveConfirm(false)} style={{ flex: 1 }}>Cancel</button>
                  <button className="btn" onClick={handleLeaveGroup} disabled={leaving} style={{ flex: 1, color: '#E57373', borderColor: 'rgba(229,115,115,0.2)' }}>
                    {leaving ? 'Leaving...' : 'Yes, leave'}
                  </button>
                </div>
              </div>
            )
          )}

          {/* Setup guide — always visible */}
          <p style={{ textAlign: 'center', marginTop: '1rem' }}>
            <button
              onClick={async () => {
                await updateProfile({ onboarding_complete: false })
                window.location.reload()
              }}
              style={{ background: 'none', border: 'none', color: 'var(--gold)', fontSize: '14px', fontWeight: 600, cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: '3px' }}
            >
              Need help? Restart the setup guide
            </button>
          </p>
        </div>
      ) : (
        <div className="card" style={{ marginBottom: '1.5rem' }}>
          {mode === 'none' && (
            <>
              <p style={{ fontSize: '13px', color: 'var(--silver)', marginBottom: '1rem', lineHeight: 1.6 }}>Start your own dinner circle or join one you've been invited to.</p>
              <div className="btn-row">
                <button className="btn btn-gold" onClick={() => setMode('create')}>🍽️ Start a circle</button>
                <button className="btn" onClick={() => setMode('join')}>🔑 Join a circle</button>
              </div>
              <p style={{ textAlign: 'center', marginTop: '1rem' }}>
                <button
                  onClick={async () => {
                    await updateProfile({ onboarding_complete: false })
                    window.location.reload()
                  }}
                  style={{ background: 'none', border: 'none', color: 'var(--silver)', fontSize: '12px', cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: '3px', opacity: 0.6 }}
                >
                  Need help? Restart the setup guide
                </button>
              </p>
            </>
          )}
          {mode === 'create' && (
            <>
              <p style={{ fontSize: '13px', color: 'var(--white)', marginBottom: '0.25rem', fontWeight: 500 }}>Name your dinner circle</p>
              <p style={{ fontSize: '12px', color: 'var(--silver)', marginBottom: '0.875rem', fontWeight: 300 }}>Usually your family name — e.g. "The Johnson's"</p>
              <input type="text" placeholder="The ___ Family" value={newGroupName} onChange={e => setNewGroupName(e.target.value)} maxLength={40} style={{ marginBottom: 8 }} />
              <button className="btn btn-gold" onClick={handleCreateGroup} disabled={creating} style={{ marginBottom: 8 }}>{creating ? 'Setting the table...' : 'Create my circle 🙏'}</button>
              <button onClick={() => setMode('none')} style={{ fontSize: '13px', color: 'var(--silver)', background: 'none', border: 'none', cursor: 'pointer', width: '100%', padding: '6px 0' }}>Cancel</button>
            </>
          )}
          {mode === 'join' && (
            <>
              <p style={{ fontSize: '13px', color: 'var(--white)', marginBottom: '0.25rem', fontWeight: 500 }}>Join a dinner circle</p>
              <p style={{ fontSize: '12px', color: 'var(--silver)', marginBottom: '0.875rem', fontWeight: 300 }}>Enter the 6-character code from the person who invited you.</p>
              <input type="text" placeholder="Enter invite code" value={joinCode} onChange={e => setJoinCode(e.target.value.toUpperCase())} maxLength={6} style={{ marginBottom: 8, textAlign: 'center', fontSize: '1.2rem', letterSpacing: '0.2em', textTransform: 'uppercase' }} />
              <button className="btn btn-gold" onClick={handleJoinGroup} disabled={joining} style={{ marginBottom: 8 }}>{joining ? 'Joining...' : 'Join this circle 🙏'}</button>
              <button onClick={() => setMode('none')} style={{ fontSize: '13px', color: 'var(--silver)', background: 'none', border: 'none', cursor: 'pointer', width: '100%', padding: '6px 0' }}>Cancel</button>
            </>
          )}
        </div>
      )}

      {/* Setup video — public help that works before or after onboarding */}
      <span className="section-label">Help</span>
      <div className="card" style={{ marginBottom: '1.5rem', textAlign: 'center' }}>
        <div style={{ fontSize: '14px', color: 'var(--cream)', marginBottom: 4 }}>Need a hand setting your table?</div>
        <p style={{ fontSize: '12px', color: 'var(--silver)', lineHeight: 1.6, marginBottom: '0.875rem' }}>
          Watch the one-minute guide to creating a Dinner Circle, sharing your code, and managing members.
        </p>
        <a href="https://flippingtables.ai/how-to" target="_blank" rel="noreferrer" className="btn btn-gold" style={{ display: 'block', textDecoration: 'none' }}>
          ▶ Watch the setup video
        </a>
      </div>

      {/* Faith Level */}
      <span className="section-label">Faith Journey</span>
      <div style={{ marginBottom: '1.5rem' }}>
        {[{ level: 1, label: 'Exploring' }, { level: 2, label: 'Growing' }, { level: 3, label: 'Going Deeper' }].map(({ level, label }) => (
          <div key={level} className="card"
            style={{ marginBottom: 6, cursor: 'pointer', borderColor: profile?.faith_level === level ? 'var(--gold)' : 'var(--border)', background: profile?.faith_level === level ? 'var(--gold-soft)' : 'var(--bg2)' }}
            onClick={() => handleFaithLevel(level)}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div>
                <div style={{ fontSize: '14px', color: 'var(--cream)' }}>{label}</div>
                <div style={{ fontSize: '12px', color: 'var(--silver)', marginTop: 2 }}>{FAITH_LABELS[level]}</div>
              </div>
              {profile?.faith_level === level && <div style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--gold)' }} />}
            </div>
          </div>
        ))}
        <p style={{ fontSize: '11px', color: 'var(--silver)', opacity: 0.6, marginTop: '0.5rem', fontStyle: 'italic' }}>All 3 question levels shown at the table — your level sets which appears first.</p>
      </div>

      {/* Translation */}
      <span className="section-label">Dinner Scripture Translation</span>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: '0.5rem' }}>
        <div style={{ padding: '6px 14px', borderRadius: 999, border: '0.5px solid var(--border-gold)', background: 'var(--gold-soft)', color: 'var(--gold)', fontSize: '13px' }}>
          WEB
        </div>
      </div>
      <p style={{ fontSize: '11px', color: 'var(--silver)', opacity: 0.6, marginBottom: '1.5rem', fontStyle: 'italic' }}>Dinner verses use the World English Bible. The Bible reader also includes KJV.</p>

      {/* About */}
      <span className="section-label">About</span>
      <div className="card" style={{ marginBottom: '1.5rem' }}>
        <div style={{ fontSize: '14px', color: 'var(--cream)', marginBottom: 4 }}>Dinner with Jesus</div>
        <div style={{ fontSize: '12px', color: 'var(--silver)' }}>A table for every family · 1:10</div>
        <div style={{ height: '0.5px', background: 'var(--border)', margin: '0.875rem 0' }} />
        <div style={{ fontSize: '12px', color: 'var(--silver)', fontStyle: 'italic', lineHeight: 1.7 }}>
          "That you may walk worthily of the Lord, to please him in all respects, bearing fruit in every good work, and increasing in the knowledge of God."
        </div>
        <div style={{ fontSize: '11px', color: 'var(--gold)', marginTop: '0.5rem' }}>Colossians 1:10</div>
        <div style={{ height: '0.5px', background: 'var(--border)', margin: '0.875rem 0' }} />
        <div style={{ fontSize: '11px', color: 'var(--silver)', opacity: 0.6 }}>Built by <span style={{ color: 'var(--gold)' }}>OneTen Group</span> · onetengroup.ai</div>
        <div style={{ fontSize: '10px', color: 'var(--silver)', opacity: 0.4, marginTop: '0.375rem' }}>App version: {typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'unknown'}</div>
        <div style={{ height: '0.5px', background: 'var(--border)', margin: '0.875rem 0' }} />
        <div style={{ display: 'flex', gap: 16, justifyContent: 'center' }}>
          {/* Absolute URLs, deliberately -- not relative paths. Two
              independent reasons: (1) nativeBridge.js's
              installExternalLinkHandler only intercepts links matching
              /^https?:\/\//, specifically so Privacy Policy/Terms open in
              an in-app Safari view inside the native iOS shell (see that
              file's own comment, which already names these two pages as
              the reason the handler exists) -- a relative href never
              matched that check, so native taps silently fell through to
              default WKWebView anchor handling. (2) The bundled native
              app has no Vercel rewrite layer (capacitor.config.json has
              no server.url -- it serves the local dist/ build directly),
              so even where a relative tap did navigate, "/privacy-policy"
              (no .html) only resolves on the live Vercel deployment's
              rewrite rule, never inside the local bundle -- it fell
              through to the SPA's own index.html shell instead, which
              has no route for it and rendered blank. An absolute URL
              fixes both: it's always fetched from the real, live,
              rewrite-capable server, on every platform. */}
          <a href="https://flippingtables.ai/privacy-policy" target="_blank" rel="noreferrer" style={{ fontSize: '11px', color: 'var(--gold)', textDecoration: 'underline', textUnderlineOffset: '3px' }}>Privacy Policy</a>
          <a href="https://flippingtables.ai/terms-of-service" target="_blank" rel="noreferrer" style={{ fontSize: '11px', color: 'var(--gold)', textDecoration: 'underline', textUnderlineOffset: '3px' }}>Terms of Service</a>
        </div>
      </div>

      {/* Share the app */}
      <div style={{ marginBottom: '0.75rem' }}>
        <button
          className="btn"
          style={{ color: 'var(--gold)', borderColor: 'var(--border-gold)', background: 'var(--gold-soft)', width: '100%' }}
          onClick={() => {
            const msg = `Check out Dinner with Jesus — one verse, one real conversation, one prayer at dinner. It's changing how families connect. flippingtables.ai 🙏`
            if (navigator.share) {
              navigator.share({ text: msg })
            } else {
              navigator.clipboard.writeText(msg)
              showToast('Copied! Share it with someone. 🙏')
            }
          }}
        >
          🙏 Share Dinner with Jesus
        </button>
      </div>

      {/* Feedback */}
      <div style={{ marginBottom: '0.75rem' }}>
        <a href="mailto:info@onetengroup.ai?subject=DWJ Feedback&body=Hi Friends,%0D%0A%0D%0AHere's my feedback on Dinner with Jesus:%0D%0A%0D%0A" style={{ display: 'block', textDecoration: 'none' }}>
          <button className="btn" style={{ color: 'var(--gold)', borderColor: 'var(--border-gold)', background: 'var(--gold-soft)', width: '100%' }}>💬 Send Feedback</button>
        </a>
      </div>

      {isAdmin && (
        <button className="btn" style={{ marginBottom: '0.75rem', color: 'var(--gold)', borderColor: 'var(--border-gold)', background: 'var(--gold-soft)' }} onClick={onOpenAdmin}>⚙️ Admin Dashboard</button>
      )}

      <button className="btn" style={{ marginBottom: '0.75rem', color: '#E57373', borderColor: 'rgba(229,115,115,0.2)' }} onClick={signOut}>Sign out</button>

      {!showDeleteAccountConfirm ? (
        <p style={{ textAlign: 'center', marginBottom: '2rem' }}>
          <button
            onClick={() => setShowDeleteAccountConfirm(true)}
            style={{ background: 'none', border: 'none', fontSize: '14px', minHeight: 44, padding: '10px 14px', color: 'var(--silver)', opacity: 0.9, textDecoration: 'underline', textUnderlineOffset: '3px', cursor: 'pointer' }}
          >
            Delete my account
          </button>
        </p>
      ) : (
        <div style={{ textAlign: 'center', marginBottom: '2rem', background: 'var(--bg2)', border: '0.5px solid rgba(229,115,115,0.3)', borderRadius: 10, padding: '1rem' }}>
          <p style={{ fontSize: '13px', color: 'var(--white)', marginBottom: '0.5rem' }}>
            This permanently deletes your account, sign-in, and personal journal. If you own a dinner circle with others, ownership passes to another member automatically; if you're the only one at your table, it's archived (never lost — see the account deletion policy for details).
          </p>
          <p style={{ fontSize: '12px', color: 'var(--silver)', marginBottom: '0.75rem', fontStyle: 'italic' }}>
            Type <strong style={{ color: 'var(--cream)' }}>DELETE</strong> to confirm.
          </p>
          <input
            type="text"
            value={deleteAccountText}
            onChange={e => setDeleteAccountText(e.target.value)}
            placeholder="DELETE"
            style={{ marginBottom: 8, textAlign: 'center' }}
          />
          <div className="btn-row">
            <button className="btn" onClick={() => { setShowDeleteAccountConfirm(false); setDeleteAccountText('') }} style={{ flex: 1 }}>Cancel</button>
            <button
              className="btn"
              onClick={handleDeleteAccount}
              disabled={deletingAccount || deleteAccountText !== 'DELETE'}
              style={{ flex: 1, color: '#E57373', borderColor: 'rgba(229,115,115,0.2)' }}
            >
              {deletingAccount ? 'Deleting...' : 'Yes, delete my account'}
            </button>
          </div>
          <p style={{ marginTop: '0.75rem' }}>
            <a href="/delete-account" target="_blank" rel="noreferrer" style={{ fontSize: '11px', color: 'var(--silver)', opacity: 0.5, textDecoration: 'underline', textUnderlineOffset: '3px' }}>
              Prefer email instead? Request deletion by email
            </a>
          </p>
        </div>
      )}

      <div className={`toast ${toast ? 'show' : ''}`}>{toast}</div>
    </div>
  )
}
