'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('sscl', {
  invoke(channel, payload) {
    return ipcRenderer.invoke(channel, payload);
  },
  onEvent(callback) {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('app:event', listener);
    return () => ipcRenderer.removeListener('app:event', listener);
  },
  platform: process.platform,
});
