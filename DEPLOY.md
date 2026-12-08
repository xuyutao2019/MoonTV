# MoonTV Deployment

Cloudflare Pages settings:
- Build: pnpm install --frozen-lockfile && pnpm run pages:build
- Output: .vercel/output/static
- Branch: main
- Vars: PASSWORD, NODE_VERSION=22.23.2
- Compatibility flag: nodejs_compat
