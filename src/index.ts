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

import { version } from '../package.json';

export type Middleware = (
	req: Request,
	cltSocket: net.Socket,
	head: Buffer,
	next: (err?: Error) => void,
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

// `host:port` or `[ipv6]:port`, capturing the IPv6 address or the reg-name host
// and the port. The captures still need validating by `parseConnectTarget`.
const connectTarget =
	/^(?:\[([\da-f:.]+)\]|((?:[\w-]+\.)*[\w-]+)):([1-9]\d{0,4})$/i;
// A host whose last dot-separated label is a decimal or hex number.
const endsInNumber = /(?:^|\.)(?:\d+|0x[\da-f]*)$/i;

// Splits an authority-form CONNECT target (RFC 9110 section 9.3.6), `host:port`
// or `[ipv6]:port`, and throws for anything else. Hosts are dot-separated labels
// of DNS name characters, IPv6 addresses can't have a zone ID, and ports must be
// written without leading zeros. A host ending in a numeric label must be a
// dotted-decimal IPv4 address, as the resolver would read shorthands such as
// `127.1` or `0x7f000001` as an address that differs from the text.
const parseConnectTarget = (target = '') => {
	const match = connectTarget.exec(target);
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

export interface TunnelEvents {
	connect: [hostname: string, port: string, head: Buffer];
	error: [err: Error];
}

export class Tunnel<
	Events extends TunnelEvents = TunnelEvents,
> extends EventEmitter<Events> {
	private readonly stack: Middleware[] = [];
	private readonly server = http.createServer((_req, res) => {
		res.writeHead(405, { 'Content-Type': 'text/plain', Allow: 'CONNECT' });
		res.end('Method not allowed');
	});

	constructor() {
		super();

		// `Events` is generic, so emit through the base event map
		const events: EventEmitter<TunnelEvents> = this;

		this.use(basicAuth);
		this.server.on(
			'connect',
			async (req: Request, cltSocket: net.Socket, head: Buffer) => {
				// The http server has removed its own 'error' listener, so without
				// this a client error during setup would be an uncaught exception
				cltSocket.on('error', () => {
					// Sockets destroy themselves on error
				});
				try {
					await this.handleMiddleware(req, cltSocket, head);
					const { hostname, port } = parseConnectTarget(req.url);
					await connectSocket({
						cltSocket,
						hostname,
						port: parseInt(port, 10),
						head,
						connect: this.connect.bind(this),
						req,
					});
					events.emit('connect', hostname, port, head);
				} catch (err) {
					events.emit('error', err as Error);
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
		// `Events` is generic, so emit through the base event map
		const events: EventEmitter<TunnelEvents> = this;
		await new Promise<void>((resolve, reject) => {
			const run = (index: number) => {
				// `unknown` as a `void` middleware may still return a promise
				const middleware:
					((...args: Parameters<Middleware>) => unknown) | undefined =
					this.stack[index];
				if (middleware == null) {
					resolve();
					return;
				}
				// Tracked per middleware so a failure is judged by whether this
				// middleware had let the request through, not by later timing
				let calledNext = false;

				const next = (err?: Error) => {
					if (calledNext) {
						return;
					}
					calledNext = true;
					if (err != null) {
						reject(err);
					} else {
						run(index + 1);
					}
				};

				const fail = (middlewareErr: unknown) => {
					let description: string;
					try {
						description = String(middlewareErr);
					} catch {
						// e.g. a symbol or an object without a prototype
						description = 'non-printable value';
					}
					const err = new Error(
						`Failed to execute tunnel middleware: ${description}`,
						{ cause: middlewareErr },
					);
					if (calledNext) {
						// The request was already let through so only report the error
						events.emit('error', err);
					} else {
						// Also ignore a later `next` from this middleware, as the request
						// has been rejected
						calledNext = true;
						reject(err);
					}
				};

				try {
					const result = middleware(req, cltSocket, head, next);
					const thenable = result as Partial<PromiseLike<unknown>> | undefined;
					if (typeof thenable?.then === 'function') {
						thenable.then(undefined, fail);
					}
				} catch (middlewareErr) {
					fail(middlewareErr);
				}
			};

			run(0);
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
