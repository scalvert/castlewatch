import eslint from '@eslint/js';
import tseslint from '@typescript-eslint/eslint-plugin';
import jsdoc from 'eslint-plugin-jsdoc';
import unicorn from 'eslint-plugin-unicorn';
import prettier from 'eslint-config-prettier';
import globals from 'globals';

export default [
  {
    ignores: ['node_modules/', 'dist/', 'coverage/'],
  },
  {
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.node },
    },
  },
  eslint.configs.recommended,
  ...tseslint.configs['flat/recommended'],
  jsdoc.configs['flat/recommended'],
  unicorn.configs.recommended,
  {
    // In TypeScript the signature carries the types, so JSDoc need not repeat
    // them.
    files: ['**/*.ts'],
    rules: {
      'jsdoc/require-param-type': 'off',
      'jsdoc/require-returns-type': 'off',
      'jsdoc/no-types': 'error',
    },
  },
  prettier,
];
