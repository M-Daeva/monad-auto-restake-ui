#!/usr/bin/env bash
# deploy-vps.sh — build the UI origin-agnostically and rsync it to the VPS
# (monad-auto-restake/docs/deployment.md §5). The build contains NO hostname:
# VITE_BACKEND_URL="" and VITE_MONAD_LOCALNET_RPC="/rpc" resolve against the
# page origin, so the same dist/ works behind any domain or tunnel URL.
set -euo pipefail

VPS_SSH="${VPS_SSH:-demo}"                        # ssh host alias
VPS_UI_DIR="${VPS_UI_DIR:-~/monad-auto-restake-ui-dist}"

VITE_BACKEND_URL= \
VITE_MONAD_LOCALNET_RPC=/rpc \
bun run build

rsync -az --delete dist/ "$VPS_SSH:$VPS_UI_DIR/"
echo "✓ dist → $VPS_SSH:$VPS_UI_DIR"
echo "  SERVER_STATIC_DIR must point at $VPS_UI_DIR; then:"
echo "  ssh $VPS_SSH 'pm2 restart restake-server'"
