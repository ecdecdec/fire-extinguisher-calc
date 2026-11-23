// Сообщает странице, что она открыта в приложении для компьютера (js/platform.js: kind = 'desktop'),
// и даёт ей действия: сохранить файл через окно «Сохранить как», открыть только что сохранённый и
// напечатать страницу через системное окно печати (print() возвращает промис: true, если печать отправлена).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('firecalcDesktop', {
  platform: process.platform,
  saveFile: function (name, base64) { return ipcRenderer.invoke('firecalc:save-file', String(name), String(base64)); },
  openFile: function (filePath) { return ipcRenderer.invoke('firecalc:open-file', String(filePath)); },
  print: function () { return ipcRenderer.invoke('firecalc:print'); }
});
