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
import { EventEmitter } from 'eventemitter3';
import * as http from 'http';
import * as net from 'net';
import * as url from 'url';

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

// The client disconnected before the tunnel was established
export class ClientDisconnectedError extends Error {
	constructor(message = 'Client disconnected during tunnel setup') {
		super(message);
		this.name = 'ClientDisconnectedError';
	}
}

interface ConnectSocketOptions {
	cltSocket: net.Socket;
	hostname: string;
	port: number;
	head: Buffer;
	connect: NetConnectPromise;
	req: Request;
}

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
		// The client may have gone before there were listeners to notice
		if (cltSocket.destroyed || cltSocket.readableEnded) {
			srvSocket.destroy();
			throw new ClientDisconnectedError();
		}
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
				// Destroyed without an error, e.g. by a consumer's timeout
				cltSocket.on('close', resolve);
				srvSocket.on('close', resolve);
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
export interface BasicAuth {
	scheme: string;
	username?: string;
	password?: string;
}

export class Request extends http.IncomingMessage {
	public auth?: BasicAuth;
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
					const { hostname, port } = url.parse(`http://${req.url}`);
					if (hostname == null || port == null) {
						throw new Error('Invalid Request: Hostname or Port missing');
					}
					await connectSocket({
						cltSocket,
						hostname,
						port: parseInt(port, 10),
						head,
						connect: this.connect.bind(this),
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

// Parses a `Basic` credentials header (RFC 7617). Only `scheme` is set for
// other schemes or when the token is missing.
const parseBasicAuth = (header: string): BasicAuth => {
	const [scheme, ...rest] = header.split(' ');
	// The scheme is case-insensitive and separated from the token by 1*SP
	const token = rest.find((part) => part !== '');
	if (scheme.toLowerCase() !== 'basic' || token == null) {
		return { scheme };
	}
	const decoded = Buffer.from(token, 'base64').toString('utf8');
	const colon = decoded.indexOf(':');
	if (colon === -1) {
		// Without a colon the whole decoded token is the password
		return { scheme, username: '', password: decoded };
	}
	return {
		scheme,
		username: decoded.slice(0, colon),
		password: decoded.slice(colon + 1),
	};
};

// Proxy authorization middleware for http tunnel.
export const basicAuth: Middleware = (req, _cltSocket, _head, next) => {
	const proxyAuth = req.headers['proxy-authorization'];
	if (proxyAuth != null) {
		req.auth = parseBasicAuth(proxyAuth);
	}
	next();
};
