import { connect } from 'node:net';
import { resolve } from 'node:path';
import { appOptions, loadEnvFiles } from './config.ts';
import { socketPath } from './mcpProtocol.ts';

// What an AI client starts: it joins the client's stdio to the running tickr, which holds the data and its caches.
// Only protocol messages may go to stdout.
if (process.platform === 'win32') {
  console.error('tickr can only be read by AI clients on Linux and macOS.');
  process.exit(1);
}
const home = process.env.TICKR_HOME || resolve(import.meta.dirname, '..');
loadEnvFiles(home);
const socket = connect(socketPath(appOptions(process.env, home).dataDir));
socket.on('connect', () => {
  process.stdin.pipe(socket);
  socket.pipe(process.stdout);
});
socket.on('error', () => {
  console.error('tickr isn’t running. Start it with `npm start`, then connect again.');
  process.exit(1);
});
socket.on('close', () => process.stdout.write('', () => process.exit(0)));
