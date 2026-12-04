// `pnpm test`. The taste test's workspace holds made-up project files, tests included (they run
// with `node --test` inside the test's folders), so Vitest mustn't collect them.
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
	test: {
		exclude: [...configDefaults.exclude, 'scripts/taste/workspace/**']
	}
});
