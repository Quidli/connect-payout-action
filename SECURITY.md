# Security model

This Action is designed so maintainers never put raw wallet private keys in GitHub Actions secrets:

- **Scoped API keys and Limits:** Create a dedicated Quidli Connect API key at [connect.quidli.xyz/developers](https://connect.quidli.xyz/developers) with rolling spend Limits, allowed tokens, and an expiry date.
- **Maintainer-gated triggers:** Payouts only run when `pull_request_target` fires on `closed` with `merged == true`, and only when a maintainer has applied a matching `payout:<amount>` label. Untrusted fork code is never checked out or executed.
- **Exact-once idempotency:** Each PR derives a deterministic UUIDv5 `idempotencyKey` from `owner/repo#pr_number`, so re-running a workflow cannot double-pay a PR.
- **Stable recipient IDs:** Payouts target the PR author's numeric GitHub user ID (`pr.user.id`), not a mutable username.
