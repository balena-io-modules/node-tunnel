import { expect } from 'chai';
import { once } from 'node:events';
import { describe, it } from 'node:test';

import { Tunnel, type Request } from '../build/index.js';
import { listenTunnel, sendConnect } from './helpers.mts';

const base64 = (str: string) => Buffer.from(str, 'utf8').toString('base64');

// Sends a CONNECT request with the given `Proxy-Authorization` header and
// resolves with the `req.auth` the built-in basicAuth middleware set, or with
// the tunnel's 'error' if that came first
const getAuth = async (
	t: { after: (fn: () => void) => void },
	proxyAuthorization?: string,
) => {
	const tunnel = new Tunnel();
	const result = new Promise<{ auth: Request['auth'] } | { error: unknown }>(
		(resolve) => {
			tunnel.once('error', (error: unknown) => {
				resolve({ error });
			});
			tunnel.use((req, cltSocket) => {
				resolve({ auth: req.auth });
				cltSocket.destroy();
			});
		},
	);
	const port = await listenTunnel(tunnel);
	t.after(() => tunnel.close());

	const client = sendConnect(
		port,
		'example.com:443',
		proxyAuthorization == null
			? {}
			: { 'Proxy-Authorization': proxyAuthorization },
	);
	client.on('error', () => {
		// The tunnel may reset the connection
	});
	client.resume();
	await once(client, 'close');
	return await result;
};

describe('basicAuth', { timeout: 10000 }, () => {
	it('should leave auth unset without a Proxy-Authorization header', async (t) => {
		expect(await getAuth(t)).to.deep.equal({ auth: undefined });
	});

	it('should parse the username and password', async (t) => {
		expect(await getAuth(t, `Basic ${base64('user:pass')}`)).to.deep.equal({
			auth: { scheme: 'Basic', username: 'user', password: 'pass' },
		});
	});

	it('should split on the first colon', async (t) => {
		expect(await getAuth(t, `Basic ${base64('user:pa:ss')}`)).to.deep.equal({
			auth: { scheme: 'Basic', username: 'user', password: 'pa:ss' },
		});
	});

	it('should use the whole token as the password without a colon', async (t) => {
		expect(await getAuth(t, `Basic ${base64('apikey')}`)).to.deep.equal({
			auth: { scheme: 'Basic', username: '', password: 'apikey' },
		});
	});

	it('should decode the credentials as UTF-8', async (t) => {
		expect(await getAuth(t, `Basic ${base64('üser:pässwörd')}`)).to.deep.equal({
			auth: { scheme: 'Basic', username: 'üser', password: 'pässwörd' },
		});
	});

	it('should only set the scheme for other schemes', async (t) => {
		expect(await getAuth(t, `Bearer ${base64('user:pass')}`)).to.deep.equal({
			auth: { scheme: 'Bearer' },
		});
	});

	it('should match the scheme case-insensitively', async (t) => {
		expect(await getAuth(t, `basic ${base64('user:pass')}`)).to.deep.equal({
			auth: { scheme: 'basic', username: 'user', password: 'pass' },
		});
	});

	it('should accept several spaces before the token', async (t) => {
		expect(await getAuth(t, `Basic   ${base64('user:pass')}`)).to.deep.equal({
			auth: { scheme: 'Basic', username: 'user', password: 'pass' },
		});
	});

	it('should only set the scheme, without an error, when the token is missing', async (t) => {
		expect(await getAuth(t, 'Basic')).to.deep.equal({
			auth: { scheme: 'Basic' },
		});
	});
});
