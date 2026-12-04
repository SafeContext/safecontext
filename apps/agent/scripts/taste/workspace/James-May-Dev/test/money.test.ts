// Run with: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatMinor, toMinor } from '../src/lib/money.ts';

test('formats pence as pounds', () => {
	assert.equal(formatMinor(1999, 'GBP'), '£19.99');
});

test('parses a decimal amount', () => {
	assert.equal(toMinor('19.99', 'GBP'), 1999);
	assert.equal(toMinor('5', 'GBP'), 500);
});
