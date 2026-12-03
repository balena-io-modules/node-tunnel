// Type-checked by `tsc -p tsconfig.test.json`, never run
import type { Middleware } from '../../build/index.js';
import { Tunnel } from '../../build/index.js';

const tunnel = new Tunnel();

// Returns the socket from `end`
tunnel.use((_req, cltSocket) =>
	cltSocket.end('HTTP/1.0 403 Forbidden\r\n\r\n'),
);

// Async and resolves with the socket from `destroy`
// eslint-disable-next-line @typescript-eslint/require-await -- the pattern under test
tunnel.use(async (_req, cltSocket) => cltSocket.destroy());

tunnel.use(async (_req, _cltSocket, _head, next) => {
	await Promise.resolve();
	next();
});

// Calling a middleware as a statement isn't a floating promise
export const wrap =
	(middleware: Middleware): Middleware =>
	(req, cltSocket, head, next) => {
		middleware(req, cltSocket, head, next);
	};
