import { expect } from 'chai';
import { text } from 'node:stream/consumers';
import { describe, it } from 'node:test';

import { Tunnel } from '../build/index.js';
import { listenTunnel, sendConnect } from './helpers.mts';

describe('middleware `next` with an error', { timeout: 10000 }, () => {
	it('should emit that error and close the client socket', async (t) => {
		const tunnel = new Tunnel();
		const rejection = new Error('rejected');
		let nextMiddlewareCalled = false;
		tunnel.use((_req, _cltSocket, _head, next) => {
			next(rejection);
		});
		tunnel.use((_req, _cltSocket, _head, next) => {
			nextMiddlewareCalled = true;
			next();
		});
		const errored = new Promise<Error>((resolve) =>
			tunnel.once('error', resolve),
		);
		const port = await listenTunnel(tunnel);
		t.after(() => tunnel.close());

		const client = sendConnect(port, '127.0.0.1:1');
		t.after(() => client.destroy());
		const received = text(client);
		expect(await errored).to.equal(rejection);
		expect(await received).to.equal('');
		expect(client.destroyed).to.equal(true);
		expect(nextMiddlewareCalled).to.equal(false);
	});
});
