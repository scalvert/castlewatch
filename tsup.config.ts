import { defineConfig } from 'tsup';

export default defineConfig([
  {
    // The library: one file per `exports` subpath, with type declarations.
    entry: {
      index: 'src/index.ts',
      sandcastle: 'src/sandcastle.ts',
    },
    format: ['esm'],
    target: 'node22',
    platform: 'node',
    dts: true,
    sourcemap: true,
    // tsup builds both configs at once, so this one leaves the bin's files
    // for the other to overwrite rather than racing it to delete them.
    clean: ['**/*', '!cli.js', '!cli.js.map'],
    outExtension: () => ({ js: '.js' }),
  },
  {
    // The bin.
    entry: { cli: 'src/cli/main.ts' },
    format: ['esm'],
    target: 'node22',
    platform: 'node',
    dts: false,
    sourcemap: true,
    banner: { js: '#!/usr/bin/env node' },
    outExtension: () => ({ js: '.js' }),
  },
]);
