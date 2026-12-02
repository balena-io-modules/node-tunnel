import { expect } from 'chai';
import { once } from 'node:events';
import http from 'node:http';
import { text } from 'node:stream/consumers';
import { describe, it } from 'node:test';

import { Tunnel } from '../build/index.js';
import { listenTunnel } from './helpers.mts';

describe('method not allowed', { timeout: 10000 }, () => {
	it('should reject non-CONNECT requests with 405 and an Allow header', async (t) => {
		const tunnel = new Tunnel();
		const port = await listenTunnel(tunnel);
		t.after(() => tunnel.close());

		const req = http.get({
			host: '127.0.0.1',
			port,
			path: '/',
			headers: { connection: 'close' },
		});
		const [res] = (await once(req, 'response')) as [http.IncomingMessage];
		expect(res.statusCode).to.equal(405);
		expect(res.headers).to.have.property('allow', 'CONNECT');
		expect(await text(res)).to.equal('Method not allowed');
	});
});
