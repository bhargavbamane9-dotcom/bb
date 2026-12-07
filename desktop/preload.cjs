// The only bridge between the page and the main process. The page never sees the broker token.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tradedesk', {
  info: () => ipcRenderer.invoke('app:info'),
  loadState: () => ipcRenderer.invoke('state:load'),
  saveState: (text) => ipcRenderer.invoke('state:save', text),
  saveStateSync: (text) => ipcRenderer.sendSync('state:saveSync', text),
  resetState: () => ipcRenderer.invoke('state:reset'),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  brokers: {
    list: () => ipcRenderer.invoke('broker:list'),
    save: (entry) => ipcRenderer.invoke('broker:save', entry),
    remove: (market) => ipcRenderer.invoke('broker:remove', market),
    request: (req) => ipcRenderer.invoke('broker:request', req),
    openLogin: (market) => ipcRenderer.invoke('broker:openLogin', market),
  },
});
