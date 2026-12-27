// Loaded before the map module so low-memory devices can skip the first large decode.
;(() => {
  const key = 'skylens-atlas:display'
  let prefs
  try { prefs = window.skylensFiles?.preferences?.display ?? JSON.parse(localStorage.getItem(key)) } catch {}
  const state = {
    mode:['smooth','balanced','quality'].includes(prefs?.mode) ? prefs.mode : 'balanced',
    theme:['standard','simple','dark'].includes(prefs?.theme) ? prefs.theme : 'standard',
    ratio() {
      const native = window.devicePixelRatio || 1
      return Math.min(native,this.mode==='smooth'?1:this.mode==='balanced'?1.75:3)
    },
    save() {
      const value = {mode:this.mode,theme:this.theme}
      if (window.skylensFiles?.savePreferences) return window.skylensFiles.savePreferences('display',value)
      try { localStorage.setItem(key,JSON.stringify(value)); return true } catch { return false }
    }
  }
  window.atlasPrefs = state
})()
