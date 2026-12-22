// In-app navigation that works in the browser, the Android TWA and the
// bundled iOS webview (whose origin is not a real http URL, so a plain
// anchor navigation could leave the app). App.jsx re-reads the pathname
// on every popstate.
export function navigate(path) {
  window.history.pushState({}, '', path)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

export function linkTo(path) {
  return (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return
    e.preventDefault()
    navigate(path)
  }
}
