// Date helpers for invoices. All dates are UTC calendar dates, written YYYY-MM-DD.

export function isoDate(d: Date): string {
	return d.toISOString().slice(0, 10);
}

/** Adds calendar days. */
export function addDays(date: string, days: number): string {
	const d = new Date(`${date}T00:00:00Z`);
	d.setUTCDate(d.getUTCDate() + days);
	return isoDate(d);
}

/** The invoice due date: `terms` days after issue. */
export function dueDate(issued: string, terms = 30): string {
	return addDays(issued, terms);
}
