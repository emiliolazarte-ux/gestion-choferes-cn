const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  auth: {
    check: () => ipcRenderer.invoke('auth:check'),
    login: () => ipcRenderer.invoke('auth:login'),
    logout: () => ipcRenderer.invoke('auth:logout'),
  },
  sheets: {
    getData: () => ipcRenderer.invoke('sheets:getData'),
    editCell: (d) => ipcRenderer.invoke('sheets:editCell', d),
    upsert: (d) => ipcRenderer.invoke('sheets:upsert', d),
    eliminar: (d) => ipcRenderer.invoke('sheets:eliminar', d),
    bloquear: (d) => ipcRenderer.invoke('sheets:bloquear', d),
    agregarColumna: (d) => ipcRenderer.invoke('sheets:agregarColumna', d),
    saveConfig: (d) => ipcRenderer.invoke('sheets:saveConfig', d),
  },
  openExternal: (url) => ipcRenderer.invoke('app:openExternal', url),
});
