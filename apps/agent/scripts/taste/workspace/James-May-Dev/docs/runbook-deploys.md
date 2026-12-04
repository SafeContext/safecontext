# Deploying orders-api

1. Merge to `main`. CI runs lint and tests.
2. Tag the release: `git tag vX.Y.Z && git push --tags`.
3. The deploy job builds the image and rolls it out to staging.
4. Check `/health` on staging and run the checkout smoke test.
5. Promote to production from the deploy dashboard.
6. Watch error rates for 15 minutes. Roll back from the dashboard if they rise.

Migrations run before the new version starts. A migration must work with the old code too,
so a rollback never needs a down migration.
