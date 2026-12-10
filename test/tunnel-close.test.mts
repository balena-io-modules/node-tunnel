import { expect } from 'chai';
import { once } from 'node:events';
import net from 'node:net';
import { describe, it } from 'node:test';

import { Tunnel } from '../build/index.js';
import { listen, listenTunnel, sendConnect } from './helpers.mts';

describe('tunnel closed without an error', () => {
	const setup = async (t: { after: (fn: () => void) => void }) => {
		const serverSockets: net.Socket[] = [];
		// Never closes its side of the connection
		const upstream = net.createServer({ allowHalfOpen: true }, (socket) => {
			serverSockets.push(socket);
		});
		const upstreamPort = await listen(upstream);
		t.after(() => {
			for (const socket of serverSockets) {
				socket.destroy();
			}
			upstream.close();
		});

		const sockets: Array<{ cltSocket: net.Socket; srvSocket: net.Socket }> = [];
		const tunnel = new Tunnel();
		Object.assign(tunnel, {
			connect: async (p: number, host: string, cltSocket: net.Socket) => {
				const srvSocket = net.connect(p, host);
				await once(srvSocket, 'connect');
				sockets.push({ cltSocket, srvSocket });
				return srvSocket;
			},
		});
		const port = await listenTunnel(tunnel);
		t.after(() => tunnel.close());
		const connected = new Promise((resolve) => tunnel.once('connect', resolve));

		const client = sendConnect(port, `127.0.0.1:${upstreamPort}`);
		t.after(() => {
			client.destroy();
			for (const { cltSocket, srvSocket } of sockets) {
				cltSocket.destroy();
				srvSocket.destroy();
			}
		});
		// The tunnel's 200 response
		await once(client, 'data');
		expect(sockets).to.have.length(1);
		return { client, connected, ...sockets[0] };
	};

	it(
		'should close the server socket when the client socket is destroyed',
		{ timeout: 5000 },
		async (t) => {
			const { client, connected, cltSocket, srvSocket } = await setup(t);
			client.resume();
			const closed = Promise.all([
				once(srvSocket, 'close'),
				once(client, 'close'),
			]);
			// e.g. a consumer's idle timeout
			cltSocket.destroy();
			await closed;
			await connected;
		},
	);

	it(
		'should close the client socket when the server socket is destroyed',
		{ timeout: 5000 },
		async (t) => {
			const { client, connected, srvSocket } = await setup(t);
			client.resume();
			const closed = once(client, 'close');
			srvSocket.destroy();
			await closed;
			await connected;
		},
	);
});
