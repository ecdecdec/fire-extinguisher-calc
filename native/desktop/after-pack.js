// Хук electron-builder после упаковки: переключает «предохранители» Electron (Fuses) в готовом EXE.
// Так EXE нельзя использовать как обычный Node.js и нельзя подгрузить код мимо архива app.asar.
const fs = require('node:fs');
const path = require('node:path');
const { flipFuses, FuseVersion, FuseV1Options } = require('@electron/fuses');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const name = (context.packager.executableName || 'Ognetushiteli') + '.exe';
  const exe = path.join(context.appOutDir, name);
  if (!fs.existsSync(exe)) throw new Error('afterPack: не найден ' + exe);
  await flipFuses(exe, {
    version: FuseVersion.V1,
    resetAdHocDarwinSignature: false,
    [FuseV1Options.RunAsNode]: false, // ELECTRON_RUN_AS_NODE не превращает EXE в Node.js
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false, // NODE_OPTIONS не действует
    [FuseV1Options.EnableNodeCliInspectArguments]: false, // --inspect не действует
    [FuseV1Options.OnlyLoadAppFromAsar]: true, // код только из app.asar
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true // проверка контрольной суммы app.asar при запуске
  });
  console.log('  предохранители Electron переключены: ' + name);
};
