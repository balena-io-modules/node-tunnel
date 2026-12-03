import { expect } from 'chai';
import { once } from 'node:events';
import net from 'node:net';
import type { TestContext } from 'node:test';
import { describe, it } from 'node:test';

import { ClientDisconnectedError, Tunnel } from '../build/index.js';
import { listen, listenTunnel, sendConnect } from './helpers.mts';

describe('client gone during tunnel setup', () => {
	// `beforeConnect` runs in the tunnel's `connect()` before it connects
	const setup = async (
		t: TestContext,
		beforeConnect: (cltSocket: net.Socket) => Promise<void> | void,
	) => {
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

		let connectStarted!: () => void;
		const connecting = new Promise<void>((resolve) => {
			connectStarted = resolve;
		});
		let srvSocket: net.Socket | undefined;
		const tunnel = new Tunnel();
		Object.assign(tunnel, {
			connect: async (p: number, host: string, cltSocket: net.Socket) => {
				connectStarted();
				await beforeConnect(cltSocket);
				const socket = net.connect(p, host);
				await once(socket, 'connect');
				srvSocket = socket;
				return socket;
			},
		});
		const port = await listenTunnel(tunnel);
		t.after(() => tunnel.close());
		const errored = new Promise((resolve) => tunnel.once('error', resolve));
		const client = sendConnect(port, `127.0.0.1:${upstreamPort}`);
		t.after(() => client.destroy());
		await connecting;
		return {
			client,
			errored,
			getSrvSocket: () => srvSocket,
		};
	};

	it(
		'should close the server socket when the client socket is destroyed',
		{ timeout: 5000 },
		async (t) => {
			const { errored, getSrvSocket } = await setup(t, (cltSocket) => {
				// e.g. a consumer's timeout during setup
				cltSocket.destroy();
			});
			expect(await errored).to.be.instanceof(ClientDisconnectedError);
			const srvSocket = getSrvSocket();
			expect(srvSocket).to.be.instanceof(net.Socket);
			expect(srvSocket!.destroyed).to.equal(true);
		},
	);

	it(
		'should close the server socket when the client sends FIN',
		{ timeout: 5000 },
		async (t) => {
			const { client, errored, getSrvSocket } = await setup(
				t,
				async (cltSocket) => {
					// Hold the setup pending until the client's FIN has arrived
					if (!cltSocket.readableEnded) {
						await new Promise((resolve) => cltSocket.once('end', resolve));
					}
				},
			);
			client.resume();
			client.end();
			expect(await errored).to.be.instanceof(ClientDisconnectedError);
			const srvSocket = getSrvSocket();
			expect(srvSocket).to.be.instanceof(net.Socket);
			expect(srvSocket!.destroyed).to.equal(true);
			await once(client, 'close');
		},
	);
});
