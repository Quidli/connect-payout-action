# Quidli Connect PR Payout Action

Automatically pay merged GitHub PR authors (humans or coding agents) in any token across 12 chains through [Quidli Connect](https://connect.quidli.xyz).

- **Zero contributor setup:** Contributors never paste a wallet address or sign up in advance. Connect resolves their GitHub account ID (`pr.user.id`) to a wallet; they sign in with GitHub at [wallet.quidli.xyz](https://wallet.quidli.xyz) (our free companion interface) to view or move funds, or manage wallet routing and keys at [connect.quidli.xyz](https://connect.quidli.xyz).
- **No private keys in CI secrets:** Uses a scoped Quidli Connect API key backed by your Agent wallet, onchain rules, and rolling **Limits**.
- **Exact-once by default:** Derives a deterministic UUIDv5 `idempotencyKey` from `owner/repo#pr_number`, so re-running a workflow cannot double-pay a PR.
- **Any token across 12 chains:** Supports native tokens, ERC-20, and SPL tokens across EVM chains and Solana.

## Quick start

1. Create a scoped Connect API key with **Limits** at [connect.quidli.xyz/developers](https://connect.quidli.xyz/developers), turn on **Payments**, and fund your Agent wallet at [connect.quidli.xyz/agents](https://connect.quidli.xyz/agents).
2. Add the key as a repository secret named `QUIDLI_CONNECT_API_KEY`.
3. *(Public repositories only)* In **Settings -> Actions -> Policies**, create an active workflow execution policy that targets `.github/workflows/pr-payout.yml` and allows the `pull_request_target` event under **Restrict events**. GitHub blocks `pull_request_target` on public repos by default, which otherwise causes a `startup_failure`.
4. Add `.github/workflows/pr-payout.yml`:

```yaml
name: PR Payout

on:
  pull_request_target:
    types: [closed]

permissions:
  pull-requests: write
  issues: read

jobs:
  payout:
    if: github.event.pull_request.merged == true
    runs-on: ubuntu-latest
    steps:
      - uses: Quidli/connect-payout-action@v1
        with:
          quidli-api-key: ${{ secrets.QUIDLI_CONNECT_API_KEY }}
          chain-id: '8453' # Base (or 1399811149 for Solana, 42161 for Arbitrum, etc.)
          token-contract: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913' # omit for native token
          token-decimals: '6'
          token-symbol: 'USDC'
          max-payout: '50'
```

> **Why `pull_request_target`?** External contributors and coding agents open PRs from forks. Standard `pull_request` does not pass repository secrets to fork workflows, whereas `pull_request_target` runs the workflow from your default branch (never executing untrusted fork code) and only runs the job after a maintainer merges the PR. If you only pay same-repo PRs (no forks), you can use `pull_request` (`types: [closed]`) instead without changing Actions event policies.

5. Label a pull request `payout:10` (or `payout:0.01`) and merge it. The Action pays the PR author and comments the onchain receipt on the PR.

## Inputs

| Input | Required | Default | Description |
| --- | --- | --- | --- |
| `quidli-api-key` | Yes | | Scoped Quidli Connect API key |
| `chain-id` | Yes | | Target Connect chain ID (`8453` Base, `1399811149` Solana, `42161` Arbitrum, `10` OP Mainnet, `137` Polygon, `1` Ethereum, `43114` Avalanche, `480` World Chain, `4663` Robinhood Chain, `42220` Celo, `143` Monad, `5042` Arc) |
| `token-contract` | No | `""` | ERC-20 contract address or Solana SPL mint. Leave empty for native token (ETH, SOL, POL, AVAX, etc.) |
| `token-decimals` | No | `6` | Token decimals used to convert label amounts to smallest units |
| `token-symbol` | No | `tokens` | Display symbol in logs and PR comments |
| `label-prefix` | No | `payout:` | Label prefix parsed for amounts (e.g. `payout:10`, `payout:0.01`) |
| `check-linked-issues` | No | `false` | Also check `Fixes #N` / `Closes #N` / `Resolves #N` issue labels when the PR has no payout label |
| `max-payout` | No | `""` | Optional local cap in human units (on top of Connect API key Limits) |
| `skip-bots` | No | `true` | Skip `[bot]` accounts like `dependabot[bot]` |
| `allow-self-merge` | No | `true` | Set `false` to skip payouts when PR author equals merger |
| `comment` | No | `true` | Post receipt comment on the merged PR |
| `dry-run` | No | `false` | Validate and log without sending funds |
| `api-base-url` | No | `https://api.connect.quid.li` | Connect API base URL |
| `github-token` | No | `${{ github.token }}` | Token for commenting on PRs and reading linked issue labels |

## Outputs

`paid`, `status`, `drop-id`, `amount`, `amount-in-wei`, `recipient-login`, `recipient-id`, `tx-hash`, `explorer-url`, `idempotency-key`.

When an API key has an auto-approve threshold (`autoApproveMax`) and the PR payout exceeds it, the Action exits cleanly with `paid=false`, `status=awaiting_approval`, and `drop-id`, and comments a link to [connect.quidli.xyz/agents#approvals](https://connect.quidli.xyz/agents#approvals) for a maintainer or Approver to review.

## License

MIT
