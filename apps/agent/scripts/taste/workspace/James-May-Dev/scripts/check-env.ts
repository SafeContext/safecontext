// Checks that the environment variables the service needs are set, without printing their values.
// Run with: node scripts/check-env.ts
const REQUIRED = ['DATABASE_URL', 'STRIPE_SECRET_KEY', 'PORT'];

const missing = REQUIRED.filter((name) => !process.env[name]);
if (missing.length > 0) {
	console.error(`Missing: ${missing.join(', ')}`);
	process.exit(1);
}
console.log('Environment OK');
