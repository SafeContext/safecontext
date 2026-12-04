// Money helpers. Amounts are kept in minor units (pence, cents) as integers everywhere.

const DIGITS: Record<string, number> = { GBP: 2, EUR: 2, USD: 2, JPY: 0 };

/** 1999 GBP → "£19.99". Unknown currencies get the ISO code in front. */
export function formatMinor(amount: number, currency: string): string {
	const digits = DIGITS[currency] ?? 2;
	const value = amount / 10 ** digits;
	return new Intl.NumberFormat('en-GB', { style: 'currency', currency, minimumFractionDigits: digits }).format(value);
}

/** "19.99" → 1999. Throws on anything that isn't a plain decimal. */
export function toMinor(text: string, currency: string): number {
	const digits = DIGITS[currency] ?? 2;
	if (!/^\d+(\.\d+)?$/.test(text)) throw new Error(`not an amount: ${text}`);
	const [whole, frac = ''] = text.split('.');
	return Number(whole) * 10 ** digits + Number(frac.padEnd(digits, '0').slice(0, digits));
}

/** Splits an amount into `parts` near-equal integer shares that add up to it. */
export function split(amount: number, parts: number): number[] {
	const base = Math.floor(amount / parts);
	return Array.from({ length: parts }, (_, i) => base + (i < amount % parts ? 1 : 0));
}
