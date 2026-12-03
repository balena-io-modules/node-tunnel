import { expect } from 'chai';
import net from 'node:net';
import { text } from 'node:stream/consumers';
import { setTimeout } from 'node:timers/promises';
import { describe, it } from 'node:test';

import { Tunnel } from '../build/index.js';
import { listen, listenTunnel, sendConnect } from './helpers.mts';

describe('async middleware rejection', { timeout: 10000 }, () => {
	it(
		'should emit an error and close the client socket',
		{ timeout: 2000 },
		async (t) => {
			const tunnel = new Tunnel();
			const cause = new Error('rejected');
			tunnel.use(async () => {
				await Promise.resolve();
				throw cause;
			});
			const errored = new Promise<Error>((resolve) =>
				tunnel.once('error', resolve),
			);
			const port = await listenTunnel(tunnel);
			t.after(() => tunnel.close());

			const client = sendConnect(port, '127.0.0.1:1');
			t.after(() => client.destroy());
			client.on('error', () => {
				// The tunnel may reset the connection
			});
			const received = text(client);
			const err = await errored;
			expect(err).to.be.instanceof(Error);
			expect(err.message).to.equal(
				'Failed to execute tunnel middleware: Error: rejected',
			);
			expect(err.cause).to.equal(cause);
			// Resolves once the tunnel has closed the connection
			expect(await received).to.equal('');
		},
	);

	it(
		'should emit an error when rejecting after calling `next`',
		{ timeout: 2000 },
		async (t) => {
			const upstream = net.createServer((socket) => {
				socket.end('bye');
			});
			const upstreamPort = await listen(upstream);
			t.after(() => upstream.close());

			const tunnel = new Tunnel();
			const cause = new Error('rejected');
			tunnel.use(async (_req, _cltSocket, _head, next) => {
				next();
				await Promise.resolve();
				throw cause;
			});
			const errored = new Promise<Error>((resolve) =>
				tunnel.once('error', resolve),
			);
			const port = await listenTunnel(tunnel);
			t.after(() => tunnel.close());

			const client = sendConnect(port, `127.0.0.1:${upstreamPort}`);
			t.after(() => client.destroy());
			const received = text(client);
			const err = await errored;
			expect(err).to.be.instanceof(Error);
			expect(err.cause).to.equal(cause);
			// The middleware already let the request through, so it still proceeds
			expect(await received).to.match(/^HTTP\/1\.0 200 .*bye$/s);
		},
	);
	it(
		'should not depend on when later middleware call `next`',
		{ timeout: 2000 },
		async (t) => {
			const upstream = net.createServer((socket) => {
				socket.end('bye');
			});
			const upstreamPort = await listen(upstream);
			t.after(() => upstream.close());

			const tunnel = new Tunnel();
			const cause = new Error('rejected');
			tunnel.use(async (_req, _cltSocket, _head, next) => {
				next();
				await setTimeout(10);
				throw cause;
			});
			// Still running when the middleware above rejects
			tunnel.use(async (_req, _cltSocket, _head, next) => {
				await setTimeout(50);
				next();
			});
			const errored = new Promise<Error>((resolve) =>
				tunnel.once('error', resolve),
			);
			const port = await listenTunnel(tunnel);
			t.after(() => tunnel.close());

			const client = sendConnect(port, `127.0.0.1:${upstreamPort}`);
			t.after(() => client.destroy());
			const received = text(client);
			const err = await errored;
			expect(err.cause).to.equal(cause);
			expect(await received).to.match(/^HTTP\/1\.0 200 .*bye$/s);
		},
	);

	it(
		'should emit an error when throwing after calling `next`',
		{ timeout: 2000 },
		async (t) => {
			const upstream = net.createServer((socket) => {
				socket.end('bye');
			});
			const upstreamPort = await listen(upstream);
			t.after(() => upstream.close());

			const tunnel = new Tunnel();
			const cause = new Error('thrown');
			tunnel.use((_req, _cltSocket, _head, next) => {
				next();
				throw cause;
			});
			const errored = new Promise<Error>((resolve) =>
				tunnel.once('error', resolve),
			);
			const port = await listenTunnel(tunnel);
			t.after(() => tunnel.close());

			const client = sendConnect(port, `127.0.0.1:${upstreamPort}`);
			t.after(() => client.destroy());
			const received = text(client);
			const err = await errored;
			expect(err.cause).to.equal(cause);
			expect(await received).to.match(/^HTTP\/1\.0 200 .*bye$/s);
		},
	);

	it(
		'should not run later middleware if a failed middleware calls `next`',
		{ timeout: 2000 },
		async (t) => {
			const tunnel = new Tunnel();
			tunnel.use((_req, _cltSocket, _head, next) => {
				globalThis.setTimeout(() => {
					next();
				}, 10);
				throw new Error('thrown');
			});
			let laterCalls = 0;
			tunnel.use((_req, _cltSocket, _head, next) => {
				laterCalls++;
				next();
			});
			const errored = new Promise<Error>((resolve) =>
				tunnel.once('error', resolve),
			);
			const port = await listenTunnel(tunnel);
			t.after(() => tunnel.close());

			const client = sendConnect(port, '127.0.0.1:1');
			t.after(() => client.destroy());
			client.on('error', () => {
				// The tunnel may reset the connection
			});
			const received = text(client);
			await errored;
			expect(await received).to.equal('');
			// Past the failed middleware's late `next`
			await setTimeout(50);
			expect(laterCalls).to.equal(0);
		},
	);

	const nonErrors: Array<{
		description: string;
		value: unknown;
		printed: string;
		async: boolean;
	}> = [
		{
			description: 'a thrown symbol',
			value: Symbol('thrown'),
			printed: 'Symbol(thrown)',
			async: false,
		},
		{
			description: 'a rejection with a prototype-less object',
			value: Object.create(null),
			printed: 'non-printable value',
			async: true,
		},
	];
	for (const { description, value, printed, async } of nonErrors) {
		it(
			`should emit an error and close the client socket for ${description}`,
			{ timeout: 2000 },
			async (t) => {
				const tunnel = new Tunnel();
				tunnel.use(
					async
						? async () => {
								await Promise.resolve();
								throw value;
							}
						: () => {
								throw value;
							},
				);
				const errored = new Promise<Error>((resolve) =>
					tunnel.once('error', resolve),
				);
				const port = await listenTunnel(tunnel);
				t.after(() => tunnel.close());

				const client = sendConnect(port, '127.0.0.1:1');
				t.after(() => client.destroy());
				client.on('error', () => {
					// The tunnel may reset the connection
				});
				const received = text(client);
				const err = await errored;
				expect(err.message).to.equal(
					`Failed to execute tunnel middleware: ${printed}`,
				);
				expect(err.cause).to.equal(value);
				expect(await received).to.equal('');
			},
		);
	}

	it(
		'should ignore a second call of the same `next`',
		{ timeout: 2000 },
		async (t) => {
			const tunnel = new Tunnel();
			tunnel.use((_req, _cltSocket, _head, next) => {
				next();
				next();
			});
			// Refuses the request, so nothing after it may run
			tunnel.use((_req, cltSocket) => {
				cltSocket.end('HTTP/1.0 403 Forbidden\r\n\r\n');
			});
			let laterCalls = 0;
			tunnel.use((_req, _cltSocket, _head, next) => {
				laterCalls++;
				next();
			});
			const port = await listenTunnel(tunnel);
			t.after(() => tunnel.close());

			const client = sendConnect(port, '127.0.0.1:1');
			t.after(() => client.destroy());
			client.on('error', () => {
				// The tunnel may reset the connection
			});
			expect(await text(client)).to.equal('HTTP/1.0 403 Forbidden\r\n\r\n');
			expect(laterCalls).to.equal(0);
		},
	);
});
