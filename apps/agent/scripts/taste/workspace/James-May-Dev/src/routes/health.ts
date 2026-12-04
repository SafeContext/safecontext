// Health check for the load balancer. Kept tiny on purpose: it must not touch the database.
export function health(): { ok: true; version: string; uptimeSeconds: number } {
	return { ok: true, version: process.env.npm_package_version ?? 'dev', uptimeSeconds: Math.round(process.uptime()) };
}
