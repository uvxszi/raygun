import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/target/**',
      '**/coverage/**',
      'reference/**',
      'apps/raygun/src-tauri/**',
      'packages/bindings/src/index.ts',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.browser,
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
  {
    // The raygun-ext CLI runs on Node.
    files: ['packages/sdk/{lib,bin}/**/*.mjs', 'packages/*/scripts/**/*.mjs'],
    languageOptions: { globals: globals.node },
  },
  {
    // The web relay: a Cloudflare Worker, its build script and Node tests.
    files: ['tools/web-relay/**/*.mjs'],
    languageOptions: { globals: { ...globals.node, ...globals.worker } },
  },
);
