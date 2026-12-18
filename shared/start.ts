// What `bun run start` and `npm start` run: get the pages ready, then start the game.
import { prepare } from './prepare.ts';
import { messageOf } from './read.ts';
import { main } from './server.ts';

try {
  prepare();
  await main();
} catch (error) {
  process.stderr.write(`Could not start: ${messageOf(error)}\n`);
  process.exit(1);
}
