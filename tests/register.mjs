// Registers a resolver so Node's built-in test runner can load the app's
// TypeScript sources: maps the `@/` alias to the repo root and adds `.ts`.
import { register } from 'node:module';

register('./alias-loader.mjs', import.meta.url);
