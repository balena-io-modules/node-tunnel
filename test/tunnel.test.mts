/*
   Copyright 2018 Balena Ltd.

   Licensed under the Apache License, Version 2.0 (the "License");
   you may not use this file except in compliance with the License.
   You may obtain a copy of the License at

       http://www.apache.org/licenses/LICENSE-2.0

   Unless required by applicable law or agreed to in writing, software
   distributed under the License is distributed on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
   See the License for the specific language governing permissions and
   limitations under the License.
*/
import { expect } from 'chai';
import { once } from 'node:events';
import http from 'node:http';
import net from 'node:net';
import { text } from 'node:stream/consumers';
import { describe, it } from 'node:test';

import { Tunnel } from '../build/index.js';
import { listen, listenTunnel, sendConnect } from './helpers.mts';

describe('tunnel', { timeout: 10000 }, () => {
	describe('proxy', () => {
		it('should proxy http requests', async (t) => {
			const upstream = http.createServer((_req, upstreamRes) => {
				upstreamRes.end('OK');
			});
			const upstreamPort = await listen(upstream);
			t.after(() => upstream.close());
			const tunnel = new Tunnel();
			const port = await listenTunnel(tunnel);
			t.after(() => tunnel.close());

			const connectReq = http.request({
				host: '127.0.0.1',
				port,
				method: 'CONNECT',
				path: `127.0.0.1:${upstreamPort}`,
			});
			connectReq.end();
			const [connectRes, socket] = (await once(connectReq, 'connect')) as [
				http.IncomingMessage,
				net.Socket,
			];
			expect(connectRes.statusCode).to.equal(200);

			const req = http.get({
				createConnection: () => socket,
				path: '/ping',
				headers: { connection: 'close' },
			});
			const [res] = (await once(req, 'response')) as [http.IncomingMessage];
			expect(res.statusCode).to.equal(200);
			expect(await text(res)).to.equal('OK');
		});
	});

	describe('events', () => {
		const trackEvents = (tunnel: Tunnel) => {
			const events: Array<{ name: string; data: unknown[] }> = [];
			tunnel.on('connect', (...data: unknown[]) => {
				events.push({ name: 'connect', data });
			});
			tunnel.on('error', (...data: unknown[]) => {
				events.push({ name: 'error', data });
			});
			return events;
		};

		it('should generate connect event on success', async (t) => {
			const upstream = net.createServer((socket) => {
				socket.end('bye');
			});
			const upstreamPort = await listen(upstream);
			t.after(() => upstream.close());
			const tunnel = new Tunnel();
			const events = trackEvents(tunnel);
			const port = await listenTunnel(tunnel);
			t.after(() => tunnel.close());

			const connected = new Promise((resolve) =>
				tunnel.once('connect', resolve),
			);
			const client = sendConnect(port, `127.0.0.1:${upstreamPort}`);
			client.resume();
			await once(client, 'close');
			await connected;

			expect(events).to.have.length(1);
			expect(events[0]).to.have.property('name').that.equals('connect');
			expect(events[0].data).to.have.length(3);
			expect(events[0].data[0]).to.equal('127.0.0.1');
			expect(events[0].data[1]).to.equal(`${upstreamPort}`);
			expect(events[0].data[2]).to.be.instanceof(Buffer);
		});

		it('should generate an error event on error', async (t) => {
			// A port that nothing listens on
			const closed = net.createServer();
			const closedPort = await listen(closed);
			closed.close();
			await once(closed, 'close');

			const tunnel = new Tunnel();
			const events = trackEvents(tunnel);
			const port = await listenTunnel(tunnel);
			t.after(() => tunnel.close());

			const errored = new Promise((resolve) => tunnel.once('error', resolve));
			const client = sendConnect(port, `127.0.0.1:${closedPort}`);
			client.on('error', () => {
				// The tunnel may reset the connection
			});
			client.resume();
			await errored;
			await once(client, 'close');

			expect(events).to.have.length(1);
			expect(events[0]).to.have.property('name').that.equals('error');
			expect(events[0].data).to.have.length(1);
			expect(events[0].data[0]).to.be.instanceof(Error);
		});
	});

	describe('half-close connections between tunnel and server', () => {
		// The test servers allow half-open connections, so they do not send a FIN
		// back when they receive one from the tunnel. The tunnel should still close
		// its connection to the server fully, or else the connection would remain
		// bound, indefinitely, to the node process in a FIN_WAIT_2 state, wasting
		// resources.
		//
		// If the timeout is hit then the tunnel can potentially leak connections.

		const setup = async (
			t: { after: (fn: () => void) => void },
			onConnection: (socket: net.Socket) => void,
		) => {
			const serverSockets: net.Socket[] = [];
			const upstream = net.createServer({ allowHalfOpen: true }, (socket) => {
				serverSockets.push(socket);
				onConnection(socket);
			});
			const upstreamPort = await listen(upstream);
			t.after(() => {
				for (const socket of serverSockets) {
					socket.destroy();
				}
				upstream.close();
			});

			// tunnel <-> server connection sockets
			const tunnelSockets: net.Socket[] = [];
			const tunnel = new Tunnel();
			Object.assign(tunnel, {
				connect: async (p: number, host: string) => {
					const socket = net.connect(p, host);
					await once(socket, 'connect');
					tunnelSockets.push(socket);
					return socket;
				},
			});
			const port = await listenTunnel(tunnel);
			t.after(() => tunnel.close());
			return { port, upstreamPort, tunnelSockets };
		};

		it('should be fully closed when client sends FIN', async (t) => {
			const { port, upstreamPort, tunnelSockets } = await setup(t, () => {
				// Never close the connection from the server side
			});
			const client = sendConnect(port, `127.0.0.1:${upstreamPort}`);
			await once(client, 'data');
			expect(tunnelSockets).to.have.length(1);
			const closed = once(tunnelSockets[0], 'close');
			// send FIN to tunnel server
			client.end();
			await closed;
		});

		it('should be fully closed when server sends FIN', async (t) => {
			const { port, upstreamPort, tunnelSockets } = await setup(t, (socket) => {
				// send FIN to tunnel server
				socket.end();
			});
			const client = sendConnect(port, `127.0.0.1:${upstreamPort}`);
			client.resume();
			await once(client, 'close');
			expect(tunnelSockets).to.have.length(1);
			expect(tunnelSockets[0].destroyed).to.equal(true);
		});
	});
});
