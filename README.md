# monad-auto-restake-ui

Frontend for the Monad Auto-Restake protocol (see `~/dev/monad-auto-restake`):
delegate / undelegate / withdraw / claim / compound against the native staking
precompile, plus non-custodial auto-restake via per-user vault contracts
(every step is a plain wallet transaction — any wallet works).

Stack: Vite 8 + React 19 + wagmi 3 + viem 2.58 + TanStack Query v5 +
Tailwind CSS v4 (`@tailwindcss/vite`). Layout/styling originally styled after
`~/dev/zama-react-sdk-demo`; rewritten with Tailwind (theme tokens in
`src/index.css` via `@theme`, repeated patterns as `@layer components`
classes: `.btn*`, `.badge*`, `.card`, `.data-table`, `.field-input`, …).

## Run

```bash
npm install   # already done
npm run dev   # http://localhost:5173
```

The app talks to:

- **the chain RPC directly** (wallet + reads):
  - localnet `http://127.0.0.1:48082/rpc/` (the solonet **dashboard** port — it
    serves `/rpc/` with CORS; the plain RPC port 48080 has no CORS headers and
    browsers reject it). Override: `VITE_MONAD_LOCALNET_RPC`.
  - testnet `https://testnet-rpc.monad.xyz` (override `VITE_MONAD_TESTNET_RPC`)
  - mainnet `https://rpc.monad.xyz` (override `VITE_MONAD_RPC`)
- **the UI backend** (faucet, vault deploy/derive, keeper enrollment) at
  `http://localhost:8787` (override `VITE_BACKEND_URL`). See
  `scripts/backend/server.ts` in the contracts repo.

## Features

- Network switcher: localnet (solonet) / testnet / mainnet. The selection
  drives the chain every read targets, the faucet mode, and the restake-period
  options.
- Balances: MON balance, active stake, pending (with activation ETA),
  unclaimed rewards, unbonding total (with ETA), current epoch + delay window.
- Validators (active set): paginated `getExecutionValidatorSet` +
  per-validator commission/stake, inline delegate form.
- My delegations: active/pending per validator, manual **Claim rewards** and
  **Compound now**, **Undelegate** (auto-picks a free withdrawal id).
- Unbonding: outstanding withdrawal requests with a live countdown
  (`withdrawEpoch + 1 ≤ currentEpoch` → withdrawable, per the staking contract
  source — undelegate → wait ~2 epochs → withdraw), one-click withdraw.
- Auto-restake (VaultCard): deploy the per-user vault (backend pays gas) →
  delegate through it → enable with a restake period per cluster
  (localnet 1m/5m/20m/1h · testnet 1h/6h/24h · mainnet 1w/2w/1mo) → keeper
  status from the backend; pause/resume, undelegate/withdraw/pull.
- Faucet: localnet drips from the backend; testnet links to the official
  faucet (faucet.monad.xyz).
- Tx history with explorer links.

## How the vault flow works

The staking precompile resolves delegators by `msg.sender`, so a third party
can't compound for someone else directly. Each user gets a dedicated vault
contract (`AutoCompoundVault`, deterministic CREATE2 per owner) that IS the
delegator: the user stakes through the vault with plain transactions, and a
permissionless keeper calls the vault's `compoundFor()`. Only the owner can
unstake or withdraw; the keeper can merely compound. No private keys, no
special wallet support — any injected wallet works.

## Deploy on a VPS (live localnet demo)

```bash
# on the VPS: solonet running (contracts repo: scripts/localnet.sh start)
# backend (contracts repo):
SERVER_STATIC_DIR=$PWD/../monad-auto-restake-ui/dist bun run server
# UI build + env (before the above):
VITE_MONAD_LOCALNET_RPC=http://<vps-ip>:48082/rpc/ \
VITE_BACKEND_URL=http://<vps-ip>:8787 \
  npm run build
# keeper (contracts repo, second terminal):
bun run keeper
```

Open `http://<vps-ip>:8787` — the backend serves the built UI. Wallets need
the localnet network added: connect the wallet, pick "Localnet", and the app's
"Switch to Monad Solonet" button adds chain id 20143 via
`wallet_addEthereumChain`.

## Environment

| Var | Default | Meaning |
|---|---|---|
| `VITE_MONAD_LOCALNET_RPC` | `http://127.0.0.1:48082/rpc/` | solonet RPC with CORS |
| `VITE_MONAD_TESTNET_RPC` | `https://testnet-rpc.monad.xyz` | testnet RPC |
| `VITE_MONAD_RPC` | `https://rpc.monad.xyz` | mainnet RPC |
| `VITE_BACKEND_URL` | `http://localhost:8787` | UI backend (faucet/vault/enrollment) |

## Known limitations

- Withdrawal listing probes ids 0–63 per validator plus ids this UI has seen
  (localStorage) — the precompile has no withdrawal enumerator. CLI-created
  requests with ids ≥ 64 won't show unless the UI created them before.
- On testnet the 64-probe runs every 30 s; the active-set list every 60 s.
- Commission is displayed as `commission / 1e18` (the contract's
  `checked_mul_div(reward, commission_rate, MON)` scale).
