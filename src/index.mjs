import fs from 'node:fs';
import {
  buildPrDropMemo,
  decimalToSmallestUnits,
  deterministicUuid,
  executeConnectDrop,
  extractLinkedIssueNumbers,
  extractPayoutAmount,
  formatPendingApprovalComment,
  formatReceiptComment,
  getExplorerTxUrl,
  normalizeDropReferenceUrl,
} from './payout.mjs';

function getInput(name, fallback = '') {
  const key = `INPUT_${name.replace(/ /g, '_').toUpperCase()}`;
  const value = process.env[key];
  return value !== undefined && value !== '' ? value.trim() : fallback;
}

function getBoolInput(name, defaultValue = false) {
  const raw = getInput(name, defaultValue ? 'true' : 'false').toLowerCase();
  return raw === 'true' || raw === '1' || raw === 'yes';
}

function setOutput(name, value) {
  const outputFile = process.env.GITHUB_OUTPUT;
  if (!outputFile) return;
  const serialized = String(value ?? '').replace(/\r?\n/g, ' ');
  fs.appendFileSync(outputFile, `${name}=${serialized}\n`, 'utf8');
}

async function fetchIssueLabels({ owner, repo, issueNumber, githubToken }) {
  const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/issues/${issueNumber}`, {
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${githubToken}`,
      'user-agent': 'quidli-connect-payout-action',
    },
  });
  if (!res.ok) return [];
  const issue = await res.json();
  return Array.isArray(issue?.labels) ? issue.labels : [];
}

async function postPrComment({ owner, repo, prNumber, githubToken, body }) {
  const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/issues/${prNumber}/comments`, {
    method: 'POST',
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${githubToken}`,
      'content-type': 'application/json',
      'user-agent': 'quidli-connect-payout-action',
    },
    body: JSON.stringify({ body }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    console.warn(`Warning: failed to post PR comment (HTTP ${res.status}): ${errText}`);
  }
}

async function main() {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!eventPath || !fs.existsSync(eventPath)) {
    throw new Error('GITHUB_EVENT_PATH is missing; run this action on pull_request events.');
  }

  const event = JSON.parse(fs.readFileSync(eventPath, 'utf8'));
  const pr = event.pull_request;
  const repoFullName = event.repository?.full_name ?? process.env.GITHUB_REPOSITORY ?? '';

  if (!pr || event.action !== 'closed' || !pr.merged) {
    console.log('PR is not merged; skipping payout.');
    setOutput('paid', 'false');
    setOutput('status', 'skipped');
    return;
  }

  const [owner, repo] = repoFullName.split('/');
  const prNumber = pr.number;
  const authorLogin = pr.user?.login ?? '';
  const authorId = pr.user?.id;
  const authorType = pr.user?.type ?? '';

  if (!authorId || !/^\d+$/.test(String(authorId))) {
    throw new Error(`Missing numeric GitHub user ID for PR #${prNumber} author.`);
  }

  const skipBots = getBoolInput('skip-bots', true);
  if (skipBots && (authorType === 'Bot' || authorLogin.endsWith('[bot]'))) {
    console.log(`Skipping bot author ${authorLogin} (skip-bots=true).`);
    setOutput('paid', 'false');
    setOutput('status', 'skipped');
    return;
  }

  const allowSelfMerge = getBoolInput('allow-self-merge', true);
  if (!allowSelfMerge && pr.merged_by?.id && String(pr.merged_by.id) === String(authorId)) {
    console.log(`Skipping self-merged PR #${prNumber} by ${authorLogin} (allow-self-merge=false).`);
    setOutput('paid', 'false');
    setOutput('status', 'skipped');
    return;
  }

  const labelPrefix = getInput('label-prefix', 'payout:');
  const githubToken = getInput('github-token');
  let payoutMatch = extractPayoutAmount(pr.labels, labelPrefix);

  if (!payoutMatch && getBoolInput('check-linked-issues', false) && owner && repo && githubToken) {
    const issueNumbers = extractLinkedIssueNumbers(pr.body);
    const issueMatches = [];
    for (const issueNumber of issueNumbers) {
      const labels = await fetchIssueLabels({ owner, repo, issueNumber, githubToken });
      const found = extractPayoutAmount(labels, labelPrefix);
      if (found) issueMatches.push(found);
    }
    if (issueMatches.length > 1) {
      throw new Error(`Multiple linked issues carry payout labels (${issueMatches.map((m) => m.label).join(', ')}); add one explicit label on the PR.`);
    }
    payoutMatch = issueMatches[0] ?? null;
  }

  if (!payoutMatch) {
    console.log(`No "${labelPrefix}<amount>" label found on PR #${prNumber}; skipping payout.`);
    setOutput('paid', 'false');
    setOutput('status', 'skipped');
    return;
  }

  const chainId = Number(getInput('chain-id'));
  if (!Number.isInteger(chainId) || chainId <= 0) {
    throw new Error(`Invalid chain-id: "${getInput('chain-id')}"`);
  }

  const tokenDecimals = Number(getInput('token-decimals', '6'));
  const tokenContract = getInput('token-contract') || null;
  const tokenSymbol = getInput('token-symbol', 'tokens');
  const maxPayout = getInput('max-payout');
  const dryRun = getBoolInput('dry-run', false);
  const shouldComment = getBoolInput('comment', true);
  const apiBaseUrl = getInput('api-base-url', 'https://api.connect.quid.li');
  const apiKey = getInput('quidli-api-key');

  const amountInWei = decimalToSmallestUnits(payoutMatch.amount, tokenDecimals);

  if (maxPayout) {
    const maxInWei = decimalToSmallestUnits(maxPayout, tokenDecimals);
    if (BigInt(amountInWei) > BigInt(maxInWei)) {
      throw new Error(`Payout ${payoutMatch.amount} ${tokenSymbol} exceeds max-payout (${maxPayout} ${tokenSymbol}).`);
    }
  }

  const idempotencyKey = deterministicUuid(`quidli:pr-payout:${repoFullName}#${prNumber}`);

  setOutput('amount', payoutMatch.amount);
  setOutput('amount-in-wei', amountInWei);
  setOutput('recipient-login', authorLogin);
  setOutput('recipient-id', String(authorId));
  setOutput('idempotency-key', idempotencyKey);

  if (dryRun) {
    console.log(
      `[dry-run] Would pay @${authorLogin} (github id ${authorId}) ${payoutMatch.amount} ${tokenSymbol} (${amountInWei} base units) on chain ${chainId} with idempotencyKey=${idempotencyKey}.`,
    );
    setOutput('paid', 'false');
    setOutput('status', 'dry_run');
    return;
  }

  if (!apiKey) {
    throw new Error('quidli-api-key input is required when dry-run is false.');
  }

  console.log(
    `Sending ${payoutMatch.amount} ${tokenSymbol} (${amountInWei} base units) on chain ${chainId} to @${authorLogin} (github id ${authorId})...`,
  );

  const memo = buildPrDropMemo(prNumber, pr.title, repoFullName);
  const referenceUrl = normalizeDropReferenceUrl(pr.html_url);

  const result = await executeConnectDrop({
    apiBaseUrl,
    apiKey,
    chainId,
    tokenContract,
    amountInWei,
    githubUserId: String(authorId),
    idempotencyKey,
    memo,
    referenceUrl,
  });

  if (result.status === 'awaiting_approval') {
    setOutput('paid', 'false');
    setOutput('status', 'awaiting_approval');
    setOutput('drop-id', result.dropId ?? '');
    setOutput('tx-hash', '');
    setOutput('explorer-url', '');

    console.log(
      `Payout queued for approval${result.dropId ? ` (id=${result.dropId})` : ''}: review at https://connect.quidli.xyz/agents#approvals`,
    );

    if (shouldComment && owner && repo && githubToken) {
      const body = formatPendingApprovalComment({
        login: authorLogin,
        amount: payoutMatch.amount,
        symbol: tokenSymbol,
        chainId,
        dropId: result.dropId,
      });
      await postPrComment({ owner, repo, prNumber, githubToken, body });
    }
    return;
  }

  const explorerUrl = getExplorerTxUrl(chainId, result.txHash);
  setOutput('paid', 'true');
  setOutput('status', result.status);
  setOutput('drop-id', result.dropId ?? '');
  setOutput('tx-hash', result.txHash ?? '');
  setOutput('explorer-url', explorerUrl ?? '');

  console.log(`Payout ${result.status}: tx=${result.txHash ?? 'n/a'}${explorerUrl ? ` (${explorerUrl})` : ''}`);

  if (shouldComment && owner && repo && githubToken) {
    const body = formatReceiptComment({
      login: authorLogin,
      amount: payoutMatch.amount,
      symbol: tokenSymbol,
      chainId,
      txHash: result.txHash,
      alreadyPaid: result.status === 'already_paid',
    });
    await postPrComment({ owner, repo, prNumber, githubToken, body });
  }
}

main().catch((err) => {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
