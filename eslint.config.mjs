import js from '@eslint/js';
import stylistic from '@stylistic/eslint-plugin';
import sonarjs from 'eslint-plugin-sonarjs';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import {
  LEGACY_COMPLEXITY_FILES,
  LEGACY_NESTED_TERNARY_FILES
} from './eslint-legacy-allowlist.mjs';

export default tseslint.config(
  {
    ignores: ['dist/**', 'node_modules/**', 'artifacts/**', 'public/assets/**', '.impeccable/**']
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: [
      'src/**/*.{ts,tsx}',
      'tests/**/*.{ts,tsx}',
      'scripts/**/*.ts',
      'playwright.config.ts',
      'public/skin-init.js',
      'tests/**/*.mjs'
    ],
    plugins: {
      '@stylistic': stylistic,
      sonarjs
    },
    linterOptions: {
      noInlineConfig: true
    },
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: {
        ...globals.browser,
        ...globals.node
      }
    },
    rules: {
      curly: ['error', 'all'],
      'one-var': ['error', 'never'],
      '@stylistic/max-statements-per-line': ['error', { max: 1 }],
      'no-sequences': 'error',
      'no-nested-ternary': 'error',
      'no-unused-expressions': 'off',
      '@typescript-eslint/no-unused-expressions': [
        'error',
        { allowShortCircuit: false, allowTernary: false }
      ],
      'prefer-const': ['error', { ignoreReadBeforeAssign: true }],
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-control-regex': 'off',
      'no-undef': 'off',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/ban-ts-comment': [
        'error',
        { 'ts-expect-error': true, 'ts-ignore': true, 'ts-nocheck': true }
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }
      ],
      'sonarjs/cognitive-complexity': ['error', 15],
      'sonarjs/no-identical-conditions': 'error',
      'sonarjs/no-all-duplicated-branches': 'error',
      'sonarjs/no-element-overwrite': 'error',
      'sonarjs/no-extra-arguments': 'error',
      'sonarjs/no-identical-expressions': 'error',
      'sonarjs/no-use-of-empty-return-value': 'error',
      'sonarjs/no-collection-size-mischeck': 'error'
    }
  },
  {
    files: ['src/extension/**/*.ts'],
    languageOptions: {
      globals: {
        ...globals.browser,
        chrome: 'readonly'
      }
    }
  },
  {
    files: ['public/skin-init.js'],
    languageOptions: {
      sourceType: 'script',
      globals: globals.browser
    }
  },
  {
    files: LEGACY_COMPLEXITY_FILES,
    rules: {
      'sonarjs/cognitive-complexity': ['warn', 15]
    }
  },
  {
    files: LEGACY_NESTED_TERNARY_FILES,
    rules: {
      'no-nested-ternary': 'warn'
    }
  }
);
