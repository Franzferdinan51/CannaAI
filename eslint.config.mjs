// Lint for the desktop pane: undefined names and hook rules.
//
// Two real bugs reached branches without this:
//  - `scanHint` referenced inside DiagnosticsPanel, where it is not declared
//    (a render-time ReferenceError; node --check is syntax-only);
//  - a useMemo() placed AFTER `if (!data) return null` in the status-bar chip,
//    which is React error #310 ("rendered more hooks than during the previous
//    render") the moment the first payload arrives.
// The second one is why react-hooks is here: no-undef cannot see it.
import reactHooks from "eslint-plugin-react-hooks";

export default [
  {
    files: ["desktop/**/*.js"],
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
    plugins: { "react-hooks": reactHooks },
    rules: {
      "no-undef": ["error", { typeof: true }],
      "react-hooks/rules-of-hooks": "error",
    },
  },
];
