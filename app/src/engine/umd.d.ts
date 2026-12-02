// Объявления UMD-модулей расчётного ядра из корня репозитория (js/*.js).
// Файл намеренно без top-level import/export, чтобы объявления оставались глобальными.

declare module '*/js/norms.js' {
  const api: import('./types').FireNormsApi;
  export default api;
}

declare module '*/js/engine.js' {
  const api: import('./types').FireEngineApi;
  export default api;
}

declare module '*/js/presets.js' {
  const api: import('./types').FirePresetsApi;
  export default api;
}

declare module '*/js/signs.js' {
  const api: import('./types').FireSignsApi;
  export default api;
}

declare module '*/js/plan.js' {
  const api: import('./types').FirePlanApi;
  export default api;
}

declare module '*/js/library.js' {
  const api: import('./types').LibraryDoc[];
  export default api;
}

declare module '*/js/report.js' {
  const api: import('./types').FireReportApi;
  export default api;
}

declare module '*/js/share.js' {
  const api: import('./types').FireShareApi;
  export default api;
}

declare module '*/js/vision.js' {
  const api: import('./types').FireVisionApi;
  export default api;
}
