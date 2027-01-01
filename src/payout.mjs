import crypto from 'node:crypto';

// Fixed DNS-style UUIDv5 namespace for deterministic per-PR idempotency keys.
const IDEMPOTENCY_NAMESPACE = '7e3a8b54-5c1c-4a62-8c5f-2e5b7c1a9f10';

export const CHAIN_EXPLORERS = {
  1: { name: 'Ethereum', txUrl: (hash) => `https://etherscan.io/tx/${hash}` },
  10: { name: 'OP Mainnet', txUrl: (hash) => `https://optimistic.etherscan.io/tx/${hash}` },
  137: { name: 'Polygon', txUrl: (hash) => `https://polygonscan.com/tx/${hash}` },
  143: { name: 'Monad', txUrl: (hash) => `https://monadexplorer.com/tx/${hash}` },
  480: { name: 'World Chain', txUrl: (hash) => `https://worldscan.org/tx/${hash}` },
  4663: { name: 'Robinhood Chain', txUrl: (hash) => `https://robinhoodchain.blockscout.com/tx/${hash}` },
  5042: { name: 'Arc', txUrl: (hash) => `https://arcscan.app/tx/${hash}` },
  8453: { name: 'Base', txUrl: (hash) => `https://basescan.org/tx/${hash}` },
  42161: { name: 'Arbitrum', txUrl: (hash) => `https://arbiscan.io/tx/${hash}` },
  42220: { name: 'Celo', txUrl: (hash) => `https://celoscan.io/tx/${hash}` },
  43114: { name: 'Avalanche', txUrl: (hash) => `https://snowtrace.io/tx/${hash}` },
  1399811149: { name: 'Solana', txUrl: (hash) => `https://solscan.io/tx/${hash}` },
};

/**
 * Generates an RFC 4122 UUIDv5 from a fixed namespace and arbitrary name string.
 * Deterministic so re-running a workflow for the same PR can never double-pay.
 */
export function deterministicUuid(name, namespace = IDEMPOTENCY_NAMESPACE) {
  const nsBytes = Buffer.from(namespace.replace(/-/g, ''), 'hex');
  if (nsBytes.length !== 16) {
    throw new Error('Invalid UUID namespace');
  }
  const hash = crypto.createHash('sha1').update(nsBytes).update(String(name), 'utf8').digest();
  hash[6] = (hash[6] & 0x0f) | 0x50; // version 5
  hash[8] = (hash[8] & 0x3f) | 0x80; // RFC 4122 variant
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Converts a non-negative decimal string (e.g. "0.01", "25") into smallest integer
 * units using BigInt arithmetic (no floating-point rounding errors).
 */
export function decimalToSmallestUnits(amountStr, decimals) {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) {
    throw new Error(`Invalid token-decimals: ${decimals}`);
  }
  const cleaned = String(amountStr ?? '').trim();
  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) {
    throw new Error(`Invalid decimal amount: "${cleaned}"`);
  }
  const [wholePart, fracPart = ''] = cleaned.split('.');
  if (fracPart.length > decimals) {
    throw new Error(`Amount "${cleaned}" has more than ${decimals} decimal places`);
  }
  const paddedFrac = fracPart.padEnd(decimals, '0');
  const raw = BigInt(`${wholePart}${paddedFrac}`);
  if (raw <= 0n) {
    throw new Error(`Amount must be greater than zero: "${cleaned}"`);
  }
  return raw.toString();
}

/**
 * Extracts a single payout amount from a list of GitHub label names matching `prefix`.
 * Returns null if no matching label is present; throws if multiple payout labels conflict.
 */
export function extractPayoutAmount(labels, prefix = 'payout:') {
  const normalizedPrefix = String(prefix).toLowerCase();
  const matches = [];

  for (const label of labels ?? []) {
    const name = typeof label === 'string' ? label : label?.name;
    if (typeof name !== 'string') continue;
    const trimmed = name.trim();
    if (!trimmed.toLowerCase().startsWith(normalizedPrefix)) continue;

    const rawAmount = trimmed.slice(normalizedPrefix.length).trim().replace(/^\$/, '');
    if (!/^\d+(?:\.\d+)?$/.test(rawAmount)) {
      throw new Error(`Invalid payout label "${trimmed}": expected "${prefix}<number>"`);
    }
    matches.push({ label: trimmed, amount: rawAmount });
  }

  if (matches.length === 0) return null;
  if (matches.length > 1) {
    throw new Error(`Multiple payout labels found (${matches.map((m) => m.label).join(', ')}); keep only one`);
  }
  return matches[0];
}

/**
 * Extracts issue numbers referenced with standard GitHub closing keywords
 * (Fixes #12, Closes #12, Resolves #12) in a PR body.
 */
export function extractLinkedIssueNumbers(prBody) {
  if (typeof prBody !== 'string' || !prBody) return [];
  const re = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)\b/gi;
  const numbers = new Set();
  let match;
  while ((match = re.exec(prBody)) !== null) {
    numbers.add(Number(match[1]));
  }
  return [...numbers];
}

export function getExplorerTxUrl(chainId, txHash) {
  if (!txHash) return null;
  const info = CHAIN_EXPLORERS[Number(chainId)];
  return info ? info.txUrl(txHash) : null;
}

export function getChainLabel(chainId) {
  const info = CHAIN_EXPLORERS[Number(chainId)];
  return info ? `${info.name} (${chainId})` : `chain ${chainId}`;
}

export function formatReceiptComment({ login, amount, symbol, chainId, txHash, alreadyPaid = false }) {
  const explorerUrl = getExplorerTxUrl(chainId, txHash);
  const chainLabel = getChainLabel(chainId);
  const receiptPart = txHash
    ? explorerUrl
      ? `[${txHash.slice(0, 10)}...](${explorerUrl})`
      : `\`${txHash}\``
    : 'recorded';

  const heading = alreadyPaid
    ? `Payout already recorded for @${login}: **${amount} ${symbol}** on ${chainLabel}.`
    : `Paid @${login} **${amount} ${symbol}** on ${chainLabel} via [Quidli Connect](https://connect.quidli.xyz).`;

  return [
    heading,
    '',
    `- **Receipt:** ${receiptPart}`,
    '- **Access funds:** Sign in with GitHub at [wallet.quidli.xyz](https://wallet.quidli.xyz) to view or move funds, or manage wallet settings at [connect.quidli.xyz](https://connect.quidli.xyz).',
  ].join('\n');
}

export function formatPendingApprovalComment({
  login,
  amount,
  symbol,
  chainId,
  dropId = null,
  approvalUrl = 'https://connect.quidli.xyz/agents#approvals',
}) {
  const chainLabel = getChainLabel(chainId);
  const lines = [
    `Payout for @${login} (**${amount} ${symbol}** on ${chainLabel}) is awaiting maintainer approval in [Quidli Connect](${approvalUrl}).`,
    '',
  ];
  if (dropId) {
    lines.push(`- **Payout ID:** \`${dropId}\``);
  }
  lines.push(
    `- **Review & approve:** [Open pending approvals](${approvalUrl})`,
    '- **Once approved:** Sign in with GitHub at [wallet.quidli.xyz](https://wallet.quidli.xyz) to view or move funds, or manage wallet settings at [connect.quidli.xyz](https://connect.quidli.xyz).',
  );
  return lines.join('\n');
}

export function parseConflictStatus(body) {
  const direct = typeof body?.status === 'string' ? body.status.trim().toLowerCase() : '';
  if (direct) return direct;

  const rawMessage = Array.isArray(body?.message) ? body.message.join(' ') : body?.message;
  if (typeof rawMessage === 'string') {
    const match = rawMessage.match(/\(status:\s*([a-z_]+)\)/i);
    if (match) return match[1].toLowerCase();
  }
  return '';
}

const MAX_DROP_MEMO_LENGTH = 280;
const MAX_DROP_REFERENCE_URL_LENGTH = 512;

export function buildPrDropMemo(prNumber, prTitle, repoFullName = '') {
  const prefix = repoFullName ? `${repoFullName}#${prNumber}` : `PR #${prNumber}`;
  const cleanTitle = String(prTitle ?? '').replace(/\s+/g, ' ').trim();
  const full = cleanTitle ? `${prefix}: ${cleanTitle}` : prefix;
  if (full.length <= MAX_DROP_MEMO_LENGTH) return full;
  return `${full.slice(0, MAX_DROP_MEMO_LENGTH - 3)}...`;
}

export function normalizeDropReferenceUrl(url) {
  if (typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > MAX_DROP_REFERENCE_URL_LENGTH || !/^https?:\/\//i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? trimmed : null;
  } catch {
    return null;
  }
}

/**
 * Calls POST /drop on Quidli Connect with automatic retry on 202 (processing, e.g.
 * cold-start wallet provisioning) reusing the exact same idempotencyKey.
 */
export async function executeConnectDrop({
  apiBaseUrl,
  apiKey,
  chainId,
  tokenContract,
  amountInWei,
  githubUserId,
  idempotencyKey,
  memo = null,
  referenceUrl = null,
  fetchImpl = fetch,
  maxProcessingRetries = 5,
  retryDelayMs = 4000,
}) {
  const endpoint = `${apiBaseUrl.replace(/\/$/, '')}/drop`;
  const payload = {
    chainId,
    idempotencyKey,
    tokenContract: tokenContract ? tokenContract.trim() : null,
    amountInWeiPerRecipient: amountInWei,
    recipients: [{ type: 'github', id: String(githubUserId) }],
  };
  const cleanMemo = typeof memo === 'string' ? memo.trim().slice(0, MAX_DROP_MEMO_LENGTH) : '';
  if (cleanMemo) payload.memo = cleanMemo;
  const cleanReferenceUrl = normalizeDropReferenceUrl(referenceUrl);
  if (cleanReferenceUrl) payload.referenceUrl = cleanReferenceUrl;

  for (let attempt = 0; attempt <= maxProcessingRetries; attempt++) {
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
      },
      body: JSON.stringify(payload),
    });

    const bodyText = await res.text();
    let body = null;
    try {
      body = bodyText ? JSON.parse(bodyText) : null;
    } catch {
      body = { raw: bodyText };
    }

    if (res.status === 200 || res.status === 201) {
      const txHash = body?.transferHash ?? body?.txHash ?? body?.signature ?? null;
      return { status: 'paid', dropId: body?.id ?? null, txHash, body, httpStatus: res.status };
    }

    const responseStatus = typeof body?.status === 'string' ? body.status.trim().toLowerCase() : '';
    if (res.status === 202 && responseStatus === 'awaiting_approval') {
      return {
        status: 'awaiting_approval',
        dropId: body?.id ?? null,
        txHash: null,
        body,
        httpStatus: 202,
      };
    }

    if (res.status === 202 || responseStatus === 'processing') {
      if (attempt < maxProcessingRetries) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
        continue;
      }
      throw new Error(
        `Connect payout is still processing after ${maxProcessingRetries + 1} attempts (idempotencyKey=${idempotencyKey}). Re-run the workflow to check or finish safely.`,
      );
    }

    if (res.status === 409) {
      const txHash = body?.transferHash ?? body?.txHash ?? body?.signature ?? null;
      const recordedStatus = parseConflictStatus(body);
      if (recordedStatus === 'awaiting_approval') {
        return {
          status: 'awaiting_approval',
          dropId: body?.id ?? null,
          txHash: null,
          body,
          httpStatus: 409,
        };
      }
      if (
        recordedStatus === 'success' ||
        recordedStatus === 'completed' ||
        recordedStatus === 'partial_success' ||
        (!recordedStatus && Boolean(txHash))
      ) {
        return { status: 'already_paid', dropId: body?.id ?? null, txHash, body, httpStatus: 409 };
      }
      throw new Error(`Connect returned 409 for idempotencyKey=${idempotencyKey}: ${JSON.stringify(body)}`);
    }

    const message = body?.message ?? body?.error ?? bodyText ?? `HTTP ${res.status}`;
    throw new Error(`Connect /drop failed (HTTP ${res.status}): ${Array.isArray(message) ? message.join('; ') : message}`);
  }
}
