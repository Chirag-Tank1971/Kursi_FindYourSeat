// @ts-check
import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/coverage/**', '**/node_modules/**'] },

  js.configs.recommended,

  // Type-aware rules catch real bugs in async code, e.g. a forgotten `await` on a
  // database call (no-floating-promises) or passing an async function where a
  // callback's result is ignored (no-misused-promises).
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      globals: globals.node,
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': 'error',
      eqeqeq: ['error', 'always'],
      'no-console': 'error', // use the pino logger
    },
  },

  // HTTP response bodies in tests are `any` by nature; asserting on them is the point.
  {
    files: ['**/test/**/*.ts'],
    rules: {
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      // `expect(mock.method).toHaveBeenCalled()` is the standard Jest idiom.
      '@typescript-eslint/unbound-method': 'off',
    },
  },

  // Plain JS config files are not part of a TS project.
  { files: ['**/*.{js,mjs,cjs}'], ...tseslint.configs.disableTypeChecked },

  // Must be last: turns off rules that would fight with Prettier.
  prettier,
);
