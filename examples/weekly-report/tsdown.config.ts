import { defineConfig } from 'tsdown'

/** Build the native DSH browser module independently of the host entry. */
export default defineConfig({
  entry: { client: 'client.tsx' },
  outDir: 'lib',
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  dts: false,
  deps: {
    neverBundle: (specifier) => /^@deepseek-ai\//.test(specifier) || /^react(?:\/|$)/.test(specifier),
  },
  outputOptions: {
    entryFileNames: 'client.js',
    banner: 'window.__ModuleLoader__.load({ id: "dsh-weekly-report-example", factory: (require) => {',
    intro: 'var module = { exports: {} }; var exports = module.exports;',
    footer: 'return module.exports; } });',
  },
})
