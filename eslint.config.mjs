// Minimal lint for the desktop pane: `no-undef` only.
//
// `node --check` validates syntax alone, so a reference to a variable that does
// not exist in its scope ships green and throws at render time (a real bug of
// that class — `scanHint` used inside DiagnosticsPanel, where it was never
// declared — reached a branch before this config existed).
export default [
  {
    files: ["desktop/plugin.js"],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "module",
      globals: {
        window: "readonly",
        document: "readonly",
        navigator: "readonly",
        console: "readonly",
        fetch: "readonly",
        setTimeout: "readonly",
        clearTimeout: "readonly",
        setInterval: "readonly",
        clearInterval: "readonly",
        requestAnimationFrame: "readonly",
        cancelAnimationFrame: "readonly",
        localStorage: "readonly",
        sessionStorage: "readonly",
        URL: "readonly",
        AbortController: "readonly",
        TextEncoder: "readonly",
        TextDecoder: "readonly",
        performance: "readonly",
        MutationObserver: "readonly",
        ResizeObserver: "readonly",
        IntersectionObserver: "readonly",
        structuredClone: "readonly",
        queueMicrotask: "readonly",
      },
    },
    rules: { "no-undef": "error" },
  },
];
