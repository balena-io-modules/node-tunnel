import { once } from 'node:events';
import type { AddressInfo, Server } from 'node:net';
import net from 'node:net';
import type { Tunnel } from '../build/index.js';

// Listens on a free port on localhost and resolves with that port
export const listen = async (server: Server) => {
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	return (server.address() as AddressInfo).port;
};

export const listenTunnel = (tunnel: Tunnel) =>
	listen(tunnel.listen(0, '127.0.0.1'));

// Opens a raw connection to the tunnel and sends a CONNECT request for `target`
export const sendConnect = (
	tunnelPort: number,
	target: string,
	headers: Record<string, string> = {},
	socketOptions: Omit<net.NetConnectOpts, 'port' | 'host'> = {},
) => {
	const socket = net.connect({
		...socketOptions,
		port: tunnelPort,
		host: '127.0.0.1',
	});
	const headerLines = Object.entries(headers)
		.map(([name, value]) => `${name}: ${value}\r\n`)
		.join('');
	socket.write(
		`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${headerLines}\r\n`,
	);
	return socket;
};
