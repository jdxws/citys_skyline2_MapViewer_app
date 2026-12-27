'use strict'
const path = require('node:path')

// A CLI/test override is intentional. Never copy, merge or clear user profiles.
function useAtlasProfile(app) {
  const root = app.getPath('appData')
  const previous = path.join(root, 'SKYLENS Desktop')
  const branded = path.join(root, 'SKYLENS Atlas Desktop')
  if (app.getPath('userData') === branded) {
    const session = app.getPath('sessionData')
    app.setPath('userData', previous)
    if (session === branded) app.setPath('sessionData', previous)
  }
  if (process.platform === 'win32') app.setAppUserModelId('io.github.skylens.desktop')
}

module.exports = { useAtlasProfile }
