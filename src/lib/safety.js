import { supabase } from './supabase'

// Circle safety: report, block. All server-enforced (see
// supabase/migrations/20261225000001_circle_safety.sql); this file only
// turns database errors into sentences a person can read.
export const REPORT_REASONS = [
  { id: 'inappropriate', label: 'Inappropriate or offensive' },
  { id: 'harassment', label: 'Harassment or unkind to someone' },
  { id: 'unsafe', label: 'Unsafe or concerning' },
  { id: 'spam', label: 'Spam' },
  { id: 'other', label: 'Something else' }
]

export function friendlySafetyError(error) {
  const m = (error?.message || '').toLowerCase()
  if (m.includes('too many')) return 'You have sent a lot of reports today. Please email info@onetengroup.ai.'
  if (m.includes('own note') || m.includes('yourself')) return "That's you, so there is nothing to report."
  if (m.includes('not found')) return 'That is no longer at your table.'
  if (m.includes('does not exist') || m.includes('could not find the function') || error?.code === '42883' || error?.code === 'PGRST202') {
    return 'This feature is being set up. Please try again soon, or email info@onetengroup.ai.'
  }
  return 'That did not go through. Please try again, or email info@onetengroup.ai.'
}

async function call(fn, args) {
  try {
    const { data, error } = await supabase.rpc(fn, args)
    if (error) return { error: friendlySafetyError(error) }
    return { data }
  } catch (e) {
    return { error: friendlySafetyError(e) }
  }
}

export const reportNote = (noteId, reason, details) =>
  call('report_note', { note_id_input: noteId, reason_input: reason, details_input: details?.trim() || null })
export const reportMember = (memberId, reason, details) =>
  call('report_member', { member_id_input: memberId, reason_input: reason, details_input: details?.trim() || null })
export const blockUser = memberId => call('block_user', { member_id_input: memberId })
export const listBlocked = () => call('list_blocked_users', {})

export async function unblockUser(memberId) {
  try {
    const { error } = await supabase.from('user_blocks').delete().eq('blocked_id', memberId)
    if (error) return { error: friendlySafetyError(error) }
    return { data: true }
  } catch (e) {
    return { error: friendlySafetyError(e) }
  }
}
