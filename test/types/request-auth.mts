// Type-checked by `tsc -p tsconfig.test.json`, never run
import type { BasicAuth, Request } from '../../build/index.js';

type Equal<A, B> =
	(<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
		? true
		: false;
type Expect<T extends true> = T;

export type Tests = [
	Expect<Equal<Request['auth'], BasicAuth | undefined>>,
	Expect<Equal<NonNullable<Request['auth']>['scheme'], string>>,
	Expect<Equal<NonNullable<Request['auth']>['password'], string | undefined>>,
];

export const checkPassword = (req: Request) => {
	// @ts-expect-error `password` is a string, not a number
	const password: number | undefined = req.auth?.password;
	return password;
};
