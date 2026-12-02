import { expect } from 'chai';
import { once } from 'node:events';
import { describe, it } from 'node:test';

import { Tunnel } from '../build/index.js';
import { listenTunnel, sendConnect } from './helpers.mts';

// Deprecation warnings are only emitted once per process, so collect them
// from the start
const warnings: Error[] = [];
process.on('warning', (warning: Error & { code?: string }) => {
	if (warning.code === 'DEP0169') {
		warnings.push(warning);
	}
});

const connectCalled = new Error('connect called');

// Sends a CONNECT request for `target` and resolves with the tunnel's 'error'
// and the arguments of any `connect()` call, which always fails
const sendTarget = async (
	t: { after: (fn: () => void) => void },
	target: string,
) => {
	const tunnel = new Tunnel();
	const calls: Array<[port: number, host: string]> = [];
	Object.assign(tunnel, {
		connect: (p: number, host: string) => {
			calls.push([p, host]);
			return Promise.reject(connectCalled);
		},
	});
	const errored = new Promise<unknown>((resolve) =>
		tunnel.once('error', resolve),
	);
	const port = await listenTunnel(tunnel);
	t.after(() => tunnel.close());

	const client = sendConnect(port, target);
	client.on('error', () => {
		// The tunnel may reset the connection
	});
	client.resume();
	const error = await errored;
	await once(client, 'close');
	return { error, calls };
};

describe('CONNECT target', { timeout: 10000 }, () => {
	for (const [target, host, port] of [
		['example.com:443', 'example.com', 443],
		['Example.COM:443', 'example.com', 443],
		['127.0.0.1:80', '127.0.0.1', 80],
		['[::1]:443', '::1', 443],
		['[::FFFF:127.0.0.1]:443', '::ffff:127.0.0.1', 443],
		['my_host.example:8080', 'my_host.example', 8080],
		['123.example:443', '123.example', 443],
		['0x7f.example:443', '0x7f.example', 443],
		['localhost:65535', 'localhost', 65535],
	] as const) {
		it(`should connect to ${target}`, async (t) => {
			const { error, calls } = await sendTarget(t, target);
			expect(error).to.equal(connectCalled);
			expect(calls).to.deep.equal([[port, host]]);
		});
	}

	for (const target of [
		'example.com',
		'example.com:',
		':443',
		'example.com:abc',
		'example.com:0',
		'example.com:65536',
		'example.com:99999',
		'user@example.com:443',
		'example.com:443/path',
		'example.com:443?query',
		'http://localhost:80',
		'[example.com]:443',
		'::1:443',
		'[127.0.0.1]:443',
		'[]:443',
		'[fe80::1%eth0]:443',
		'[fe80::1%25eth0]:443',
		'a%2eb:443',
		'a;b:443',
		'example.com:0443',
		'example.com:00443',
		'127.1:80',
		'2130706433:80',
		'0x7f000001:80',
		'0x7f.1:80',
		'017700000001:80',
		'127.0.0.01:80',
		'0:80',
		'localhost.:80',
		'.example.com:443',
		'a..b:443',
	]) {
		it(`should reject ${target}`, async (t) => {
			const { error, calls } = await sendTarget(t, target);
			expect(error).to.be.instanceof(Error);
			expect((error as Error).message).to.equal(
				'Invalid Request: Hostname or Port missing or invalid',
			);
			expect(calls).to.deep.equal([]);
		});
	}

	it('should not emit the url.parse() deprecation warning', async (t) => {
		await sendTarget(t, 'example.com:443');
		expect(
			warnings.map(({ name, message }) => ({ name, message })),
		).to.deep.equal([]);
	});
});
