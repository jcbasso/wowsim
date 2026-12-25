// Prints what the in-game addon needs from the page to score gear the same way. sync_addon.py reads it.
import { loadEngine } from '../tests/engine.mjs';
process.stdout.write(JSON.stringify(loadEngine().addonData()));
