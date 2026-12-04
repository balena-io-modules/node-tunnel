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
import basicAuthParser from 'basic-auth-parser';
import { EventEmitter } from 'eventemitter3';
import * as http from 'http';
import * as net from 'net';

import { version } from '../package.json';

export type Middleware = (
	req: Request,
	cltSocket: net.Socket,
	head: Buffer,
	next: () => void,
) => void;

export type NetConnectPromise = (
	port: number,
	hostname: string,
	cltSocket: net.Socket,
	req: Request,
) => Promise<net.Socket>;

interface ConnectSocketOptions {
	cltSocket: net.Socket;
	hostname: string;
	port: number;
	head: Buffer;
	connect: NetConnectPromise;
	req: Request;
}

// Splits an authority-form CONNECT target (RFC 9110 section 9.3.6), `host:port`
// or `[ipv6]:port`, and throws for anything else. Hosts are dot-separated labels
// of DNS name characters, IPv6 addresses can't have a zone ID, and ports must be
// written without leading zeros. A host ending in a numeric label must be a
// dotted-decimal IPv4 address, as the resolver would read shorthands such as
// `127.1` or `0x7f000001` as an address that differs from the text.
const endsInNumber = /(?:^|\.)(?:\d+|0x[\da-f]*)$/i;
const parseConnectTarget = (target = '') => {
	const match =
		/^(?:\[([\da-f:.]+)\]|((?:[\w-]+\.)*[\w-]+)):([1-9]\d{0,4})$/i.exec(target);
	if (match != null) {
		const [, ipv6, regName, port] = match;
		const isValidHost =
			ipv6 != null
				? net.isIPv6(ipv6)
				: !endsInNumber.test(regName) || net.isIPv4(regName);
		if (isValidHost && parseInt(port, 10) <= 65535) {
			// Hosts are case-insensitive (RFC 3986 section 3.2.2)
			return { hostname: (ipv6 ?? regName).toLowerCase(), port };
		}
	}
	throw new Error('Invalid Request: Hostname or Port missing or invalid');
};

// Connect an http socket to another tcp server.
// Based on tunneling proxy code from https://nodejs.org/api/http.html
const connectSocket = async ({
	cltSocket,
	hostname,
	port,
	head,
	connect,
	req,
}: ConnectSocketOptions) => {
	try {
		const srvSocket = await connect(port, hostname, cltSocket, req);
		cltSocket.write(
			`HTTP/1.0 200 Connection Established\r\nProxy-agent: balena-io/node-tunnel (v${version})\r\n\r\n`,
		);
		srvSocket.write(head);
		srvSocket.pipe(cltSocket, { end: false });
		cltSocket.pipe(srvSocket, { end: false });

		try {
			await new Promise((resolve, reject) => {
				cltSocket.on('error', reject);
				srvSocket.on('error', reject);
				cltSocket.on('end', resolve);
				srvSocket.on('end', resolve);
			});
		} finally {
			srvSocket.destroy();
			cltSocket.destroy();
		}
	} catch (err) {
		if (cltSocket.writable) {
			cltSocket.end('HTTP/1.0 500 Internal Server Error\r\n\r\n');
		}
		if (!cltSocket.destroyed) {
			cltSocket.destroy();
		}
		throw err;
	}
};

// Create an http CONNECT tunneling proxy
// Expressjs-like middleware can be used to change destination (by modifying req.url)
// or for filtering requests (for example by terminating a socket early.)
//
// Returns an object with methods "listen" to start listening on a port,
// and "use" for adding middleware.
//
// Middleware are functions of the form (request, controlSocket, head, next).
export class Request extends http.IncomingMessage {
	public auth?: ReturnType<typeof basicAuthParser>;
}

export class Tunnel extends EventEmitter {
	private readonly stack: Middleware[] = [];
	private readonly server = http.createServer((_req, res) => {
		res.writeHead(405, { 'Content-Type': 'text/plain', Allow: 'CONNECT' });
		res.end('Method not allowed');
	});

	constructor() {
		super();

		this.use(basicAuth);
		this.server.on(
			'connect',
			async (req: Request, cltSocket: net.Socket, head: Buffer) => {
				try {
					await this.handleMiddleware(req, cltSocket, head);
					const { hostname, port } = parseConnectTarget(req.url);
					await connectSocket({
						cltSocket,
						hostname,
						port: parseInt(port, 10),
						head,
						connect: this.connect,
						req,
					});
					this.emit('connect', hostname, port, head);
				} catch (err) {
					this.emit('error', err);
					cltSocket.destroy();
				}
			},
		);
	}

	public use(middleware: Middleware) {
		this.stack.push(middleware);
	}

	private async handleMiddleware(
		req: Request,
		cltSocket: net.Socket,
		head: Buffer,
	) {
		await new Promise((resolve, reject) => {
			let index = 0;

			const next = (err?: Error) => {
				const middleware = this.stack[index++];
				if (err != null) {
					reject(err);
				} else if (middleware != null) {
					try {
						middleware(req, cltSocket, head, next);
					} catch (middlewareErr) {
						reject(
							new Error(
								`Failed to execute tunnel middleware: ${middlewareErr}`,
							),
						);
					}
				} else {
					resolve(true);
				}
			};

			next();
		});
	}

	protected async connect(
		port: number,
		host: string,
		// eslint-disable-next-line @typescript-eslint/no-unused-vars -- These are placeholders to match the `NetConnectPromise` signature for downstream extension
		_cltSocket: net.Socket,
		// eslint-disable-next-line @typescript-eslint/no-unused-vars -- These are placeholders to match the `NetConnectPromise` signature for downstream extension
		_req: Request,
	): Promise<net.Socket> {
		return new Promise<net.Socket>((resolve, reject) => {
			const socket = net.connect(port, host);
			socket.on('connect', () => {
				resolve(socket);
			});
			socket.on('error', (err) => {
				reject(err);
			});
		});
	}

	public listen = this.server.listen.bind(this.server);
	public close = this.server.close.bind(this.server);
}

// Proxy authorization middleware for http tunnel.
export const basicAuth: Middleware = (req, _cltSocket, _head, next) => {
	const proxyAuth = req.headers['proxy-authorization'];
	if (proxyAuth != null) {
		req.auth = basicAuthParser(proxyAuth);
	}
	next();
};
