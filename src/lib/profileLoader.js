// Loads (and if necessary recovers) the signed-in user's own profile.
// Dependency-injected so it is unit tested without React or a network.
//
// Result: { status: 'ready', profile } | { status: 'missing' } | { status: 'error', error }
//
// Recovery never names another user: ensure_my_profile() is
// SECURITY DEFINER but takes no arguments and uses auth.uid(). If that
// RPC isn't deployed yet, the fallback is a plain insert of the caller's
// OWN row, which the existing profiles_insert_own policy
// (with check id = auth.uid()) already permits -- no new privilege.

async function fetchOwn(supabase, userId) {
  return supabase.from('profiles').select('*').eq('id', userId).maybeSingle()
}

export async function loadProfile(supabase, user) {
  const first = await fetchOwn(supabase, user.id)
  if (first.error) return { status: 'error', error: first.error }
  if (first.data) return { status: 'ready', profile: first.data }

  // No row: try to recover.
  const rpc = await supabase.rpc('ensure_my_profile')
  if (rpc.error) {
    const notDeployed = rpc.error.code === 'PGRST202' || /could not find the function/i.test(rpc.error.message || '')
    if (!notDeployed) return { status: 'error', error: rpc.error }
    const name = (user.user_metadata && user.user_metadata.name) || (user.email || '').split('@')[0] || null
    const ins = await supabase.from('profiles').insert({ id: user.id, email: user.email, name })
    if (ins.error && ins.error.code !== '23505') return { status: 'missing', error: ins.error }
  }

  const second = await fetchOwn(supabase, user.id)
  if (second.error) return { status: 'error', error: second.error }
  if (second.data) return { status: 'ready', profile: second.data }
  return { status: 'missing' }
}
