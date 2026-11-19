import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

export default tseslint.config(
  {
    ignores: [
      'dist/**',
      'build/**',
      'release/**',
      'node_modules/**',
      'public/**',
      'screenshots/**',
      'docs/**',
      'prototype/**',
      'gpt-logo/**',
      '.claude/**',
      '.better-herdr/**',
      '.better-herder/**',
      '.herdr-attachments/**',
      'tests/fixtures/**',
      // Early HTML prototypes and their standalone .mjs state modules are design
      // references, not part of the built application.
      '*.mjs',
      '*.html',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx,mjs,js}'],
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    rules: {
      // TypeScript resolves identifiers itself; `no-undef` only produces false
      // positives on DOM/Node globals and type-only names.
      'no-undef': 'off',
      // Terminal screens, ANSI escapes and control-character sanitising are the
      // point of several regexes on both sides of the API.
      'no-control-regex': 'off',
      // `let x = ''` / `let x = []` before a try/catch that always assigns is an
      // explicit initialisation for the type, not a dead store.
      'no-useless-assignment': 'off',
      // CJK ranges contain ideographic spaces by design.
      'no-irregular-whitespace': ['error', { skipRegExps: true }],
      // API and transport boundaries carry genuinely unknown payloads.
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['error', {
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        caughtErrors: 'none',
        ignoreRestSiblings: true,
      }],
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      // Too noisy as an error on the existing tree; kept visible while code moves.
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
);
