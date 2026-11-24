import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import pluginVue from 'eslint-plugin-vue';
import prettierConfig from 'eslint-config-prettier';

export default tseslint.config(
  {
    ignores: [
      'dist/**',
      'out/**',
      'release/**',
      'node_modules/**',
      'js/**',
      'css/**',
      'tests/**',
      'tools/**',
      'vendor/**',
      'native/**',
      'bench/**',
      'icons/**',
      'examples/**',
      'sw.js',
      'test-results/**',
      'playwright-report/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...pluginVue.configs['flat/recommended'],
  {
    files: ['app/src/**/*.{ts,vue}', 'app/e2e/**/*.ts', 'vite.config.mts', 'playwright.config.mts'],
    languageOptions: {
      ecmaVersion: 2020,
      sourceType: 'module',
      globals: {
        ...globals.browser,
        ...globals.node,
        __APP_VERSION__: 'readonly',
      },
      parserOptions: {
        parser: tseslint.parser,
        extraFileExtensions: ['.vue'],
      },
    },
    rules: {
      // Компоненты Ionic используют стандартный HTML-атрибут slot="start|end|fixed"
      'vue/no-deprecated-slot-attribute': 'off',
      // В Ionic-экранах встречаются однословные имена файлов (например App.vue)
      'vue/multi-word-component-names': 'off',
      // Знаки ГОСТ и иконки Material Symbols рендерятся из доверенных локальных модулей
      'vue/no-v-html': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  prettierConfig,
);
