import { expect } from 'chai';
import { once } from 'node:events';
import http from 'node:http';
import net from 'node:net';
import { describe, it } from 'node:test';

import { Tunnel } from '../build/index.js';
import { listen, listenTunnel } from './helpers.mts';

describe('connect', { timeout: 10000 }, () => {
	it('should call an overridden `connect` with the tunnel as `this`', async (t) => {
		const upstream = net.createServer((srvSocket) => {
			srvSocket.end('OK');
		});
		const upstreamPort = await listen(upstream);
		t.after(() => upstream.close());

		class MyTunnel extends Tunnel {
			public target = '127.0.0.1';
			protected override async connect(targetPort: number) {
				const srvSocket = net.connect(targetPort, this.target);
				await once(srvSocket, 'connect');
				return srvSocket;
			}
		}
		const tunnel = new MyTunnel();
		const errors: unknown[] = [];
		tunnel.on('error', (err: unknown) => errors.push(err));
		const port = await listenTunnel(tunnel);
		t.after(() => tunnel.close());

		const connectReq = http.request({
			host: '127.0.0.1',
			port,
			method: 'CONNECT',
			// The override connects to `this.target` instead of this host
			path: `example.invalid:${upstreamPort}`,
		});
		connectReq.end();
		const [connectRes, socket, head] = (await once(connectReq, 'connect')) as [
			http.IncomingMessage,
			net.Socket,
			Buffer,
		];
		expect(connectRes.statusCode).to.equal(200);
		// Upstream data can arrive along with the CONNECT response, in `head`
		let data = head.toString();
		socket.setEncoding('utf8');
		socket.on('data', (chunk: string) => (data += chunk));
		await once(socket, 'close');
		expect(data).to.equal('OK');
		expect(errors).to.deep.equal([]);
	});
});
