import { expect } from 'chai';
import { once } from 'node:events';
import net from 'node:net';
import { describe, it } from 'node:test';

import { Tunnel } from '../build/index.js';
import { listen, listenTunnel, sendConnect } from './helpers.mts';

describe('client error during tunnel setup', () => {
	it(
		'should not crash when the client resets while connecting',
		{ timeout: 5000 },
		async (t) => {
			const upstream = net.createServer((socket) => {
				socket.destroy();
			});
			const upstreamPort = await listen(upstream);
			t.after(() => upstream.close());

			let connectStarted!: (started: { cltClosed: Promise<boolean> }) => void;
			const connecting = new Promise<{ cltClosed: Promise<boolean> }>(
				(resolve) => {
					connectStarted = resolve;
				},
			);
			const tunnel = new Tunnel();
			Object.assign(tunnel, {
				connect: async (p: number, host: string, cltSocket: net.Socket) => {
					// Not `once`, which would add an 'error' listener to the socket
					const closed = new Promise<boolean>((resolve) =>
						cltSocket.once('close', resolve),
					);
					connectStarted({ cltClosed: closed });
					// Hold the setup pending until the client's reset has closed it
					await closed;
					const socket = net.connect(p, host);
					await once(socket, 'connect');
					return socket;
				},
			});
			const port = await listenTunnel(tunnel);
			t.after(() => tunnel.close());
			const settled = new Promise((resolve) => {
				tunnel.once('connect', resolve);
				tunnel.once('error', resolve);
			});

			const client = sendConnect(port, `127.0.0.1:${upstreamPort}`);
			t.after(() => client.destroy());
			const { cltClosed } = await connecting;
			client.resetAndDestroy();

			// Closed by the reset itself, with an error
			expect(await cltClosed).to.equal(true);
			// and setup still runs to completion
			await settled;
		},
	);
});
