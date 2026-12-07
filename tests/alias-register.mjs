// Registers the `@/` path alias (see tsconfig.json) for the node:test runner.
import { register } from 'node:module';
register('./alias-hooks.mjs', import.meta.url);
