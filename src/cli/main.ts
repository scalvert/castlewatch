// The castlewatch bin. The command line itself is run.ts. The build
// (tsup.config.ts) adds the #!/usr/bin/env node line to dist/cli.js.
import { main } from './run.ts';

process.exitCode = await main(process.argv.slice(2));
