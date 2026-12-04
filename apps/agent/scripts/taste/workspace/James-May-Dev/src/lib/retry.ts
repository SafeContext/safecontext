// Retries an async call with exponential backoff. Used around calls to slow third parties.

export interface RetryOptions {
	attempts?: number;
	baseMs?: number;
	/** Return false to stop retrying this error. */
	retryable?: (err: unknown) => boolean;
}

export async function retry<T>(fn: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
	const { attempts = 3, baseMs = 200, retryable = () => true } = opts;
	let last: unknown;
	for (let i = 0; i < attempts; i++) {
		try {
			return await fn();
		} catch (err) {
			last = err;
			if (!retryable(err) || i === attempts - 1) break;
			await new Promise((r) => setTimeout(r, baseMs * 2 ** i));
		}
	}
	throw last;
}
