import { Policy, type DataType } from './policy.ts';

/**
 * Data type ids the tier 0 detectors emit. Detectors must use these, not their own ids.
 * (Admin term lists use whatever data type the admin picks.)
 */
export const BUILTIN_DATA_TYPE = {
	/** API keys, tokens, private keys, passwords. */
	secrets: 'secrets',
	/** Emails, phone numbers, card numbers, IP addresses of customers or people (not names). */
	personalData: 'customer-personal-data'
} as const;

/**
 * Every data type Safe Context knows out of the box: the ids tier 1, tier 2 and the ML labels
 * use (`ml/src/safecontext_ml/dataset/labels.py` mirrors this list). Most are protected by
 * default (`DEFAULT_DATA_TYPES`); the rest are offered on the dashboard (`SUGGESTED_DATA_TYPES`).
 *
 * Only data types Safe Context protects (yellow or red). There are no green ones: nothing
 * looks for a green type (tier 1 skips `allow` types), so the dashboard no longer offers them
 * (issue #23). The contract still accepts green types, so older policies keep working.
 */
export const KNOWN_DATA_TYPES: DataType[] = [
	// Yellow: make it vague
	{
		id: 'revenue-figures',
		name: 'Revenue figures',
		description: 'Non-public revenue, bookings, margins or growth numbers.',
		examples: ['Q3 revenue was $4.2M', 'gross margin hit 71%'],
		tier: 'yellow',
		action: 'generalize'
	},
	{
		id: 'internal-metrics',
		name: 'Internal metrics',
		description: 'Non-public usage, adoption, churn or performance metrics.',
		examples: ['adoption reached 62%', 'churn rose among SMB customers'],
		tier: 'yellow',
		action: 'generalize'
	},
	{
		id: 'deal-sizes',
		name: 'Deal sizes',
		description: 'Contract values, renewals and pricing agreed with specific customers.',
		examples: ['a $1.1M renewal', 'their contract is worth $300k a year'],
		tier: 'yellow',
		action: 'generalize'
	},
	{
		id: 'customer-names',
		name: 'Customer names',
		description: 'Names of customer companies or organisations.',
		examples: ['Northwind', 'Acme Corp'],
		tier: 'yellow',
		action: 'pseudonymize'
	},
	// Red: never share
	{
		id: 'unreleased-roadmap',
		name: 'Unreleased roadmap',
		description: 'Plans, launch dates and codenames for products or features that are not public yet.',
		examples: ['Project Atlas launches March 3', 'the Q4 roadmap'],
		tier: 'red',
		action: 'block'
	},
	{
		id: BUILTIN_DATA_TYPE.secrets,
		name: 'API keys & secrets',
		description: 'API keys, access tokens, private keys, passwords and connection strings.',
		examples: ['sk-live-8f2a91...', 'a database password'],
		tier: 'red',
		action: 'block'
	},
	{
		id: BUILTIN_DATA_TYPE.personalData,
		name: 'Customer personal data',
		// Decided on #2 (issue #78): names of people (staff or customers, chat handles) are not
		// sensitive. IT can still protect specific names with a term list.
		description:
			'Contact and account details of customers or people: emails, phone numbers, postal addresses, card and account numbers, government IDs. Not their names: a name on its own is fine to share.',
		examples: ['jane@northwind.com', '+1 415 555 0134', 'card 4242 4242 4242 4242'],
		tier: 'red',
		action: 'pseudonymize'
	}
];

/**
 * Known data types that aren't protected by default (#158, decided 3 Dec 2026). Hiding usage
 * metrics and deal sizes cost Claude the most work in the taste test (it had to reason with
 * numbers it couldn't see) for the least risk. IT adds one back with one click on the Policy
 * page, with its known id, so tier 1 finds it as before. Revenue stays protected: for a listed
 * company, unreleased revenue is inside information.
 */
export const SUGGESTED_DATA_TYPE_IDS: readonly string[] = ['internal-metrics', 'deal-sizes'];

/** The known data types a policy starts with. Used to seed new organisations and as the agent's fallback. */
export const DEFAULT_DATA_TYPES: DataType[] = KNOWN_DATA_TYPES.filter((dt) => !SUGGESTED_DATA_TYPE_IDS.includes(dt.id));

/** Known data types the dashboard offers but a policy doesn't start with (#158). */
export const SUGGESTED_DATA_TYPES: DataType[] = KNOWN_DATA_TYPES.filter((dt) => SUGGESTED_DATA_TYPE_IDS.includes(dt.id));

/** A valid policy built from the defaults. `version` 0 means "never published". */
export function defaultPolicy(now: Date = new Date()): Policy {
	return Policy.parse({
		version: 0,
		updatedAt: now.toISOString(),
		dataTypes: DEFAULT_DATA_TYPES,
		lists: [],
		failMode: 'block'
	});
}
