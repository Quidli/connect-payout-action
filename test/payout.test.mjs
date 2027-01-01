import test from 'node:test';
import assert from 'node:assert/strict';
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
  parseConflictStatus,
} from '../src/payout.mjs';

test('deterministicUuid produces stable RFC 4122 v5 UUIDs', () => {
  const a = deterministicUuid('quidli:pr-payout:Quidli/connect-payout-action#1');
  const b = deterministicUuid('quidli:pr-payout:Quidli/connect-payout-action#1');
  const c = deterministicUuid('quidli:pr-payout:Quidli/connect-payout-action#2');

  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('decimalToSmallestUnits converts decimals with BigInt precision', () => {
  assert.equal(decimalToSmallestUnits('0.01', 6), '10000');
  assert.equal(decimalToSmallestUnits('25', 6), '25000000');
  assert.equal(decimalToSmallestUnits('1.5', 18), '1500000000000000000');
  assert.equal(decimalToSmallestUnits('0.0025', 9), '2500000');
  assert.throws(() => decimalToSmallestUnits('0', 6), /greater than zero/);
  assert.throws(() => decimalToSmallestUnits('0.0000001', 6), /more than 6 decimal places/);
  assert.throws(() => decimalToSmallestUnits('-5', 6), /Invalid decimal amount/);
});

test('extractPayoutAmount parses label values and rejects ambiguous labels', () => {
  assert.equal(extractPayoutAmount([{ name: 'bug' }, { name: 'docs' }]), null);
  assert.deepEqual(extractPayoutAmount([{ name: 'payout:0.01' }]), { label: 'payout:0.01', amount: '0.01' });
  assert.deepEqual(extractPayoutAmount([{ name: 'Payout:$25' }]), { label: 'Payout:$25', amount: '25' });
  assert.throws(() => extractPayoutAmount([{ name: 'payout:5' }, { name: 'payout:10' }]), /Multiple payout labels/);
  assert.throws(() => extractPayoutAmount([{ name: 'payout:abc' }]), /Invalid payout label/);
});

test('extractLinkedIssueNumbers finds closing keyword references', () => {
  assert.deepEqual(extractLinkedIssueNumbers('Fixes #12 and closes #44, resolves #12'), [12, 44]);
  assert.deepEqual(extractLinkedIssueNumbers('Related to #99'), []);
});

test('executeConnectDrop sends github numeric id and retries 202 processing', async () => {
  const calls = [];
  const responses = [
    { status: 202, text: async () => JSON.stringify({ status: 'processing' }) },
    { status: 201, text: async () => JSON.stringify({ status: 'success', transferHash: '0xabc123' }) },
  ];

  const res = await executeConnectDrop({
    apiBaseUrl: 'https://api.connect.quid.li',
    apiKey: 'secret-key',
    chainId: 8453,
    tokenContract: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
    amountInWei: '10000',
    githubUserId: '12345',
    idempotencyKey: deterministicUuid('test#1'),
    memo: buildPrDropMemo(42, 'Fix retry backoff', 'Quidli/connect-payout-action'),
    referenceUrl: 'https://github.com/Quidli/connect-payout-action/pull/42',
    retryDelayMs: 1,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return responses.shift();
    },
  });

  assert.equal(res.status, 'paid');
  assert.equal(res.txHash, '0xabc123');
  assert.equal(calls.length, 2);
  const body = JSON.parse(calls[0].init.body);
  assert.deepEqual(body.recipients, [{ type: 'github', id: '12345' }]);
  assert.equal(body.memo, 'Quidli/connect-payout-action#42: Fix retry backoff');
  assert.equal(body.referenceUrl, 'https://github.com/Quidli/connect-payout-action/pull/42');
  assert.equal(body.idempotencyKey, JSON.parse(calls[1].init.body).idempotencyKey);
});

test('buildPrDropMemo truncates long titles and normalizeDropReferenceUrl filters unsafe URLs', () => {
  const longMemo = buildPrDropMemo(7, 'x'.repeat(300), 'org/repo');
  assert.equal(longMemo.length, 280);
  assert.ok(longMemo.endsWith('...'));
  assert.equal(normalizeDropReferenceUrl('https://github.com/org/repo/pull/7'), 'https://github.com/org/repo/pull/7');
  assert.equal(normalizeDropReferenceUrl('javascript:alert(1)'), null);
});

test('executeConnectDrop returns awaiting_approval on 202 without retrying', async () => {
  let calls = 0;
  const res = await executeConnectDrop({
    apiBaseUrl: 'https://api.connect.quid.li',
    apiKey: 'secret-key',
    chainId: 8453,
    tokenContract: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
    amountInWei: '50000000',
    githubUserId: '12345',
    idempotencyKey: deterministicUuid('test#approval'),
    retryDelayMs: 1,
    fetchImpl: async () => {
      calls += 1;
      return {
        status: 202,
        text: async () =>
          JSON.stringify({
            id: '11111111-2222-3333-4444-555555555555',
            status: 'awaiting_approval',
            message: 'Payout exceeds auto-approve limit and is awaiting approval',
          }),
      };
    },
  });

  assert.equal(calls, 1);
  assert.equal(res.status, 'awaiting_approval');
  assert.equal(res.dropId, '11111111-2222-3333-4444-555555555555');
  assert.equal(res.txHash, null);
  assert.equal(res.httpStatus, 202);
});

test('executeConnectDrop handles 409 status messages accurately', async () => {
  assert.equal(
    parseConflictStatus({
      statusCode: 409,
      message: 'Auto-drop with this idempotency key already exists (status: awaiting_approval)',
    }),
    'awaiting_approval',
  );

  const awaiting = await executeConnectDrop({
    apiBaseUrl: 'https://api.connect.quid.li',
    apiKey: 'secret-key',
    chainId: 8453,
    tokenContract: null,
    amountInWei: '10000',
    githubUserId: '12345',
    idempotencyKey: deterministicUuid('test#409-awaiting'),
    fetchImpl: async () => ({
      status: 409,
      text: async () =>
        JSON.stringify({
          statusCode: 409,
          message: 'Auto-drop with this idempotency key already exists (status: awaiting_approval)',
          error: 'Conflict',
        }),
    }),
  });
  assert.equal(awaiting.status, 'awaiting_approval');

  const alreadyPaidFromMsg = await executeConnectDrop({
    apiBaseUrl: 'https://api.connect.quid.li',
    apiKey: 'secret-key',
    chainId: 8453,
    tokenContract: null,
    amountInWei: '10000',
    githubUserId: '12345',
    idempotencyKey: deterministicUuid('test#409-success-msg'),
    fetchImpl: async () => ({
      status: 409,
      text: async () =>
        JSON.stringify({
          statusCode: 409,
          message: 'Auto-drop with this idempotency key already exists (status: success)',
          error: 'Conflict',
        }),
    }),
  });
  assert.equal(alreadyPaidFromMsg.status, 'already_paid');

  await assert.rejects(
    executeConnectDrop({
      apiBaseUrl: 'https://api.connect.quid.li',
      apiKey: 'secret-key',
      chainId: 8453,
      tokenContract: null,
      amountInWei: '10000',
      githubUserId: '12345',
      idempotencyKey: deterministicUuid('test#409-failed'),
      fetchImpl: async () => ({
        status: 409,
        text: async () =>
          JSON.stringify({
            statusCode: 409,
            message: 'Auto-drop with this idempotency key already exists (status: failed)',
            error: 'Conflict',
          }),
      }),
    }),
    /Connect returned 409/,
  );

  await assert.rejects(
    executeConnectDrop({
      apiBaseUrl: 'https://api.connect.quid.li',
      apiKey: 'secret-key',
      chainId: 8453,
      tokenContract: null,
      amountInWei: '10000',
      githubUserId: '12345',
      idempotencyKey: deterministicUuid('test#409-rejected'),
      fetchImpl: async () => ({
        status: 409,
        text: async () =>
          JSON.stringify({
            statusCode: 409,
            message: 'Auto-drop with this idempotency key already exists (status: rejected)',
            error: 'Conflict',
          }),
      }),
    }),
    /Connect returned 409/,
  );
});

test('executeConnectDrop treats 409 completed as already_paid', async () => {
  const res = await executeConnectDrop({
    apiBaseUrl: 'https://api.connect.quid.li',
    apiKey: 'secret-key',
    chainId: 8453,
    tokenContract: null,
    amountInWei: '10000',
    githubUserId: '12345',
    idempotencyKey: deterministicUuid('test#2'),
    fetchImpl: async () => ({
      status: 409,
      text: async () => JSON.stringify({ status: 'success', transferHash: '0xalready' }),
    }),
  });

  assert.equal(res.status, 'already_paid');
  assert.equal(res.txHash, '0xalready');
});

test('formatReceiptComment and formatPendingApprovalComment format links cleanly', () => {
  assert.equal(getExplorerTxUrl(8453, '0x1234567890abcdef'), 'https://basescan.org/tx/0x1234567890abcdef');
  assert.equal(
    getExplorerTxUrl(4663, '0x1234567890abcdef'),
    'https://robinhoodchain.blockscout.com/tx/0x1234567890abcdef',
  );
  assert.equal(getExplorerTxUrl(1399811149, '5sig'), 'https://solscan.io/tx/5sig');

  const comment = formatReceiptComment({
    login: 'octocat',
    amount: '0.01',
    symbol: 'USDC',
    chainId: 8453,
    txHash: '0x1234567890abcdef',
  });
  assert.match(comment, /Paid @octocat \*\*0\.01 USDC\*\* on Base \(8453\)/);
  assert.match(comment, /https:\/\/basescan\.org\/tx\/0x1234567890abcdef/);
  assert.match(comment, /wallet\.quidli\.xyz/);
  assert.match(comment, /connect\.quidli\.xyz/);

  const pendingComment = formatPendingApprovalComment({
    login: 'octocat',
    amount: '50',
    symbol: 'USDC',
    chainId: 4663,
    dropId: '11111111-2222-3333-4444-555555555555',
  });
  assert.match(pendingComment, /awaiting maintainer approval/);
  assert.match(pendingComment, /Robinhood Chain \(4663\)/);
  assert.match(pendingComment, /11111111-2222-3333-4444-555555555555/);
  assert.match(pendingComment, /https:\/\/connect\.quidli\.xyz\/agents#approvals/);
});
