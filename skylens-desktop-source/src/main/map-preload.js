'use strict'
const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('skylensFiles', {
  preferences: ipcRenderer.sendSync('atlas:initial'),
  savePreferences: (group,data) => ipcRenderer.invoke('atlas:save',group,data),
  savePreview: dataUrl => ipcRenderer.invoke('map:save-preview', dataUrl),
  save: payload => ipcRenderer.invoke('map:save-export', payload),
})
