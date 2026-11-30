# React + TypeScript + Vite

## API documentation

The REST API is described in OpenAPI 3 at [`docs/openapi.yaml`](docs/openapi.yaml): every endpoint in the PRD's REST table, with auth, request bodies, and every success and error response. Socket.io events are defined separately in [`shared/schemas`](shared/schemas).

- SwaggerHub: _link added once the spec is published_
- `server/test/openapi.test.ts` calls every documented endpoint and fails if a response doesn't match the spec, so update the spec whenever an endpoint changes.

## Deploying

Every push to `main` deploys itself once CI passes. Deploy server goes first, then Deploy web:

1. **Deploy server** runs [`server/scripts/deploy.sh`](server/scripts/deploy.sh) on the Droplet over SSH. It checks out the exact commit CI tested, runs `npm ci`, builds, and restarts pm2 (`teraphobia-backend`). It then waits for the server to log `listening on 127.0.0.1:4000 (commit <sha>)`.
2. **Deploy web** copies the web build to `/var/www/html` only after the server is up on the same commit.

- **To check what's live:** run `pm2 logs teraphobia-backend --lines 20 --nostream` on the Droplet and compare the commit with `main`.
- **Never edit files on the Droplet.** The deploy refuses a checkout with local changes or commits that aren't on `main`, so fixes go through a PR. To roll back, rerun an older `main` workflow in GitHub Actions.
- **Setup:** the job uses the `DEPLOY_*` secrets shared with the web deploy, plus a `DEPLOY_SERVER_DIR` repository variable set to the repo checkout on the Droplet. `DEPLOY_USER` must be the user that runs pm2.

This template provides a minimal setup to get React working in Vite with HMR and some Oxlint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the Oxlint configuration

If you are developing a production application, we recommend enabling type-aware lint rules by installing `oxlint-tsgolint` and editing `.oxlintrc.json`:

```json
{
  "$schema": "./node_modules/oxlint/configuration_schema.json",
  "plugins": ["react", "typescript", "oxc"],
  "options": {
    "typeAware": true
  },
  "rules": {
    "react/rules-of-hooks": "error",
    "react/only-export-components": ["warn", { "allowConstantExport": true }]
  }
}
```

See the [Oxlint rules documentation](https://oxc.rs/docs/guide/usage/linter/rules) for the full list of rules and categories.
