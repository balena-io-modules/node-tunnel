import { expect } from 'chai';
import { once } from 'node:events';
import http from 'node:http';
import type net from 'node:net';
import { describe, it } from 'node:test';

import { Tunnel } from '../build/index.js';
import { listenTunnel } from './helpers.mts';

describe('error response', { timeout: 10000 }, () => {
	it('should send a parseable 500 response when connecting fails', async (t) => {
		const tunnel = new Tunnel();
		Object.assign(tunnel, {
			connect: () => Promise.reject(new Error('connect failed')),
		});
		const errored = new Promise((resolve) => tunnel.once('error', resolve));
		const port = await listenTunnel(tunnel);
		t.after(() => tunnel.close());

		const connectReq = http.request({
			host: '127.0.0.1',
			port,
			method: 'CONNECT',
			path: '127.0.0.1:80',
		});
		connectReq.end();
		// Node emits 'connect' for any response to a CONNECT request
		const [connectRes, socket] = (await once(connectReq, 'connect')) as [
			http.IncomingMessage,
			net.Socket,
		];
		socket.destroy();
		expect(connectRes.statusCode).to.equal(500);
		expect(await errored)
			.to.be.instanceof(Error)
			.with.property('message', 'connect failed');
	});
});
