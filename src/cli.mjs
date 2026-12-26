#!/usr/bin/env node
// Sanad Stellar Pay CLI: `demo` (one-command end-to-end on Stellar testnet),
// `serve` (run the paid API) and `pay <url>` (agent client that settles 402s).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Keypair,
  TransactionBuilder,
  Networks,
  Asset,
  Operation,
  Memo,
  Horizon,
  BASE_FEE,
} from '@stellar/stellar-sdk';
import { createSanadServer, DEFAULT_HORIZON_URL } from './server.mjs';
import { stroopsToXlm } from './core.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const HORIZON_URL = process.env.STELLAR_HORIZON_URL || DEFAULT_HORIZON_URL;
const FRIENDBOT_URL = process.env.STELLAR_FRIENDBOT_URL || 'https://friendbot.stellar.org';

const b64 = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');

async function fundWithFriendbot(publicKey, friendbotUrl = FRIENDBOT_URL) {
  const res = await fetch(`${friendbotUrl}/?addr=${encodeURIComponent(publicKey)}`);
  if (!res.ok) throw new Error(`friendbot failed (${res.status}) for ${publicKey}`);
  return res.json();
}

/**
 * Call a URL. If it answers 402, pay the offered Stellar testnet invoice with
 * the given keypair and retry with the X-PAYMENT header.
 */
export async function payAndGet(url, keypair, { horizonUrl = HORIZON_URL } = {}) {
  const first = await fetch(url);
  const firstText = await first.text();
  if (first.status !== 402) {
    return { paid: false, status: first.status, body: safeJson(firstText) };
  }

  const required = first.headers.get('payment-required');
  if (!required) throw new Error('402 response without PAYMENT-REQUIRED header');
  const challenge = JSON.parse(Buffer.from(required, 'base64').toString('utf8'));
  const offer = challenge.accepts?.[0];
  if (!offer) throw new Error('402 challenge has no accepts[] offers');
  if (offer.network !== 'stellar:testnet') {
    throw new Error(`unsupported network in challenge: ${offer.network}`);
  }

  const server = new Horizon.Server(horizonUrl);
  const account = await server.loadAccount(keypair.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      Operation.payment({
        destination: offer.payTo,
        asset: Asset.native(),
        amount: stroopsToXlm(offer.amount),
      }),
    )
    .addMemo(Memo.text(offer.memo))
    .setTimeout(offer.maxTimeoutSeconds || 60)
    .build();
  tx.sign(keypair);
  const submitted = await server.submitTransaction(tx);

  const paymentHeader = b64({
    x402Version: 2,
    scheme: 'exact',
    network: offer.network,
    payload: { txHash: submitted.hash },
  });
  const paidRes = await fetch(url, { headers: { 'X-PAYMENT': paymentHeader } });
  const paidText = await paidRes.text();
  const receiptHeader = paidRes.headers.get('x-payment-response');

  return {
    paid: true,
    status: paidRes.status,
    txHash: submitted.hash,
    horizonUrl: `${horizonUrl.replace(/\/$/, '')}/transactions/${submitted.hash}`,
    paymentHeader,
    receipt: receiptHeader
      ? JSON.parse(Buffer.from(receiptHeader, 'base64').toString('utf8'))
      : null,
    body: safeJson(paidText),
  };
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function runDemo() {
  const startedAt = new Date().toISOString();
  console.log('Sanad Stellar Pay — live demo on Stellar testnet');
  console.log('1) Creating ephemeral testnet accounts + funding via friendbot...');
  const merchant = Keypair.random();
  const agent = Keypair.random();
  await fundWithFriendbot(merchant.publicKey());
  await fundWithFriendbot(agent.publicKey());

  const server = createSanadServer({
    payTo: merchant.publicKey(),
    horizonUrl: HORIZON_URL,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    console.log('2) Free health check (no payment)...');
    const health = await (await fetch(`${baseUrl}/health`)).json();

    const calls = [
      {
        name: 'Arabic normalize',
        url: `${baseUrl}/v1/arabic/normalize?text=${encodeURIComponent('أَهْلاً بِكُمْ فِي سَنَد ١٢٣ — Hello from Stellar!')}`,
      },
      {
        name: 'MENA IBAN validate',
        url: `${baseUrl}/v1/mena/iban-validate?iban=${encodeURIComponent('SA03 8000 0000 6080 1016 7519')}`,
      },
    ];

    const results = [];
    for (const call of calls) {
      console.log(`3) Paid call: ${call.name} ...`);
      const result = await payAndGet(call.url, agent, { horizonUrl: HORIZON_URL });
      if (result.status !== 200 || !result.receipt) {
        throw new Error(`paid call failed: ${JSON.stringify(result.body)}`);
      }
      // Replay the same payment header: the single-use challenge must be rejected.
      const replay = await fetch(call.url, { headers: { 'X-PAYMENT': result.paymentHeader } });
      const replayBody = await replay.json();
      console.log(
        `   paid ${result.receipt.amount} XLM — tx ${result.txHash} (ledger ${result.receipt.ledger}); replay -> HTTP ${replay.status} ${replayBody.error}`,
      );
      results.push({
        name: call.name,
        url: call.url.replace(baseUrl, 'http://127.0.0.1:<port>'),
        paid: result.paid,
        httpStatus: result.status,
        txHash: result.txHash,
        horizonUrl: result.horizonUrl,
        amountXlm: result.receipt.amount,
        ledger: result.receipt.ledger,
        memo: result.receipt.memo,
        replayStatus: replay.status,
        replayError: replayBody.error,
        data: result.body.data,
      });
    }

    const evidence = {
      project: 'sanad-stellar-pay',
      network: 'stellar:testnet',
      executedAt: startedAt,
      finishedAt: new Date().toISOString(),
      horizonUrl: HORIZON_URL,
      accounts: {
        agent: agent.publicKey(),
        merchant: merchant.publicKey(),
        note: 'Ephemeral testnet keypairs generated in memory for this demo run; secrets were never written to disk.',
      },
      health,
      results,
    };

    const evidenceDir = path.join(PROJECT_ROOT, 'evidence');
    fs.mkdirSync(evidenceDir, { recursive: true });
    const evidencePath = path.join(evidenceDir, 'latest-demo.json');
    fs.writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);

    console.log('4) Demo complete.');
    for (const r of results) {
      console.log(`   ${r.name}: tx ${r.txHash}`);
      console.log(`     ${r.horizonUrl}`);
    }
    console.log(`   Evidence saved to ${path.relative(PROJECT_ROOT, evidencePath)}`);
    return evidence;
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function runServe() {
  const payTo = process.env.SANAD_PAY_TO;
  if (!payTo) {
    console.error('Set SANAD_PAY_TO to the merchant Stellar public key (G...) before `npm run serve`.');
    process.exit(1);
  }
  const port = Number(process.env.PORT || 4020);
  const server = createSanadServer({ payTo, horizonUrl: HORIZON_URL });
  server.listen(port, '0.0.0.0', () => {
    console.log(`Sanad Stellar Pay listening on http://127.0.0.1:${port} (payTo=${payTo}, price=0.1 XLM)`);
  });
}

async function runPay() {
  const target = process.argv[3];
  if (!target) {
    console.error('Usage: node src/cli.mjs pay <url>   (set STELLAR_AGENT_SECRET to the agent secret seed)');
    process.exit(1);
  }
  const secret = process.env.STELLAR_AGENT_SECRET;
  if (!secret) {
    console.error('STELLAR_AGENT_SECRET is not set (testnet secret seed; never commit it).');
    process.exit(1);
  }
  const keypair = Keypair.fromSecret(secret);
  const result = await payAndGet(target, keypair, { horizonUrl: HORIZON_URL });
  console.log(JSON.stringify({ paid: result.paid, status: result.status, txHash: result.txHash, body: result.body }, null, 2));
}

const command = process.argv[2];
if (import.meta.url === `file://${process.argv[1]}`) {
  if (command === 'demo') {
    runDemo().catch((err) => {
      console.error('demo failed:', err?.message || err);
      process.exit(1);
    });
  } else if (command === 'serve') {
    runServe();
  } else if (command === 'pay') {
    runPay().catch((err) => {
      console.error('pay failed:', err?.message || err);
      process.exit(1);
    });
  } else {
    console.error('Usage: node src/cli.mjs <demo|serve|pay <url>>');
    process.exit(1);
  }
}
