import { readGuest, mergeFromServer } from './guestStore'

// After sign-in: send this device's favorites/completed dinner ids to
// merge_my_devotional_state() (a set-union upsert on the caller's own row)
// and keep the merged result locally. Idempotent -- running it on every
// sign-in or on several devices never creates duplicates. Ids only.
// Best-effort: if the function isn't deployed or the network fails, the
// guest data simply stays on the device.
let syncing = false

export async function syncGuestState(supabase) {
  if (syncing) return
  syncing = true
  try {
    const local = readGuest()
    const { data, error } = await supabase.rpc('merge_my_devotional_state', {
      p_favorites: local.favorites.slice(0, 500),
      p_completed: Object.keys(local.completed).slice(0, 500)
    })
    if (error || !data) return
    mergeFromServer(data)
  } catch {
    /* never block the app on sync */
  } finally {
    syncing = false
  }
}
