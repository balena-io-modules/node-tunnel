// Type-checked by `tsc -p tsconfig.test.json`, never run
import type { Middleware, Tunnel } from '../../build/index.js';

declare const tunnel: Tunnel;

tunnel.use((_req, _cltSocket, _head, next) => {
	next();
});

tunnel.use((_req, _cltSocket, _head, next) => {
	next(new Error('rejected'));
});

export const middleware: Middleware = (_req, _cltSocket, _head, next) => {
	next(new Error('rejected'));
};
