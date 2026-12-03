import { defineConfig } from 'tsdown'

/** Build the browser face as a DSH Client module-loader factory. */
export default defineConfig({
  entry: { client: 'src/client.tsx' },
  outDir: 'lib',
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  dts: false,
  sourcemap: true,
  clean: false,
  deps: {
    neverBundle: (specifier) => /^@deepseek-ai\//.test(specifier) || /^react(?:\/|$)/.test(specifier),
    alwaysBundle: (specifier) => !(/^@deepseek-ai\//.test(specifier) || /^react(?:\/|$)/.test(specifier)),
  },
  outputOptions: {
    entryFileNames: 'client.js',
    chunkFileNames: 'client.[name].js',
    banner: 'window.__ModuleLoader__.load({ id: "dsh-weixin", factory: (require) => {',
    intro: 'var module = { exports: {} }; var exports = module.exports;',
    footer: 'return module.exports; } });',
  },
})
