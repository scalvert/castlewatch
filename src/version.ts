import { createRequire } from 'node:module';

/**
 * The package's version, read from package.json. The source and the build sit
 * at the same depth below it (src/ and dist/), so one relative path serves both.
 */
export const VERSION: string = (
  createRequire(import.meta.url)('../package.json') as { version: string }
).version;
