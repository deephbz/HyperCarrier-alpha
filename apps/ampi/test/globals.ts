// Process-global stubs scoped to one test. Browser globals (`window`, `location`, `history`, `webkit`) are stubs on
// `globalThis` in these tests, and a stub must end with the test that needs it. Files can share one process (run-tests
// --shared, and any `node --test --experimental-test-isolation=none a.ts b.ts`): there every file's top-level code
// runs before the tests, and a file's top-level `before` is a root hook that runs before every file's tests. A stub
// set at file level then replaces another file's stub (nav.test.ts lost its fake history to a Vite render file's
// `location`; needs-you-notify.test.ts lost `window` to touch-axis.test.ts).

/** Installs `values` on globalThis and returns the restore, which puts back each earlier property exactly. */
export function stubGlobals(values: Record<string, unknown>): () => void {
	const saved = Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
	for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { value, writable: true, configurable: true, enumerable: true });
	let restored = false;
	return () => {
		if (restored) return;
		restored = true;
		for (const [key, descriptor] of saved.reverse()) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete (globalThis as Record<string, unknown>)[key];
		}
	};
}

/** Installs `values` for the test `t`; they are restored when the test ends. */
export function stubForTest(t: { after(fn: () => void): void }, values: Record<string, unknown>): void {
	t.after(stubGlobals(values));
}
