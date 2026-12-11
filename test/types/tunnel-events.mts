// Type-checked by `tsc -p tsconfig.test.json`, never run
import type { TunnelEvents } from '../../build/index.js';
import { Tunnel } from '../../build/index.js';

type Equal<A, B> =
	(<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
		? true
		: false;
declare const expectEqual: <A, B>(value: A, check: Equal<A, B>) => void;

declare const tunnel: Tunnel;

tunnel.on('connect', (hostname, port, head) => {
	expectEqual<typeof hostname, string>(hostname, true);
	expectEqual<typeof port, string>(port, true);
	expectEqual<typeof head, Buffer>(head, true);
});

tunnel.once('error', (err) => {
	expectEqual<typeof err, Error>(err, true);
});

export class SubTunnel extends Tunnel {
	constructor() {
		super();
		this.on('error', (err) => {
			expectEqual<typeof err, Error>(err, true);
		});
	}
}

// A subclass with its own events passes its event map
export class CustomTunnel extends Tunnel<
	TunnelEvents & { custom: [n: number] }
> {
	constructor() {
		super();
		this.on('custom', (n) => {
			expectEqual<typeof n, number>(n, true);
		});
		this.on('connect', (hostname, port, head) => {
			expectEqual<typeof hostname, string>(hostname, true);
			expectEqual<typeof port, string>(port, true);
			expectEqual<typeof head, Buffer>(head, true);
		});
		this.on('error', (err) => {
			expectEqual<typeof err, Error>(err, true);
		});
		this.emit('custom', 1);
		// @ts-expect-error wrong custom event arguments
		this.emit('custom', 'one');
	}
}

declare const customTunnel: CustomTunnel;
customTunnel.once('custom', (n) => {
	expectEqual<typeof n, number>(n, true);
});

// @ts-expect-error event not in the map
tunnel.emit('custom', 1);

// @ts-expect-error misspelt event name
tunnel.on('conect', () => {
	// noop
});

// @ts-expect-error wrong listener signature
tunnel.on('connect', (hostname: number) => hostname.toFixed());

// @ts-expect-error wrong event arguments
tunnel.emit('error', 'not an error');
