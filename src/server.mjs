// HTTP server: bilingual MENA data endpoints behind an x402-style 402 paywall.
// Payment is settled on Stellar testnet in native XLM and verified against Horizon.

import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { Horizon } from '@stellar/stellar-sdk';
import { normalizeArabic, validateIban, xlmToStroops, stroopsToXlm } from './core.mjs';

export const DEFAULT_PRICE_XLM = '0.1';
export const DEFAULT_NETWORK = 'stellar:testnet';
export const DEFAULT_HORIZON_URL = 'https://horizon-testnet.stellar.org';

const b64 = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');

function fromB64(text) {
  return JSON.parse(Buffer.from(String(text), 'base64').toString('utf8'));
}

function sendJson(res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

const PAID_ROUTES = [
  {
    path: '/v1/arabic/normalize',
    description: 'Normalize Arabic text (diacritics, alef/ya, Arabic-Indic digits) + search key + SHA-256',
    run: (query) => {
      const text = query.get('text');
      if (!text) return { error: 'missing_text_query_parameter' };
      const out = normalizeArabic(text);
      return {
        ...out,
        sha256: createHash('sha256').update(out.normalized, 'utf8').digest('hex'),
      };
    },
  },
  {
    path: '/v1/mena/iban-validate',
    description: 'Validate a MENA IBAN (21-country length registry + ISO mod-97 checksum)',
    run: (query) => {
      const iban = query.get('iban');
      if (!iban) return { error: 'missing_iban_query_parameter' };
      return validateIban(iban);
    },
  },
];

/**
 * Create a request handler with an in-memory challenge store.
 * Challenges are keyed by the Stellar transaction memo, single-use and time-limited.
 */
export function createSanadHandler({
  payTo,
  network = DEFAULT_NETWORK,
  horizonUrl = DEFAULT_HORIZON_URL,
  priceXlm = DEFAULT_PRICE_XLM,
  challengeTtlMs = 120_000,
} = {}) {
  if (!payTo) throw new Error('payTo (Stellar public key) is required');
  if (network !== DEFAULT_NETWORK) {
    throw new Error(`only ${DEFAULT_NETWORK} is supported by this MVP (got ${network})`);
  }
  const priceStroops = xlmToStroops(priceXlm);
  const server = new Horizon.Server(horizonUrl);
  const challenges = new Map(); // memo -> { resource, createdAt, expiresAt, usedAt }

  function pruneChallenges(now) {
    if (challenges.size < 500) return;
    for (const [memo, ch] of challenges) {
      if (ch.expiresAt + 600_000 < now) challenges.delete(memo);
    }
  }

  function issueChallenge(resource, detail) {
    const now = Date.now();
    pruneChallenges(now);
    const memo = `sanad-${randomBytes(6).toString('hex')}`;
    challenges.set(memo, {
      resource,
      createdAt: now,
      expiresAt: now + challengeTtlMs,
      usedAt: null,
    });
    const challenge = {
      x402Version: 2,
      error: 'payment_required',
      accepts: [
        {
          scheme: 'exact',
          network,
          asset: 'native',
          amount: priceStroops.toString(), // stroops
          amountXlm: priceXlm,
          payTo,
          memo,
          resource,
          description: detail,
          maxTimeoutSeconds: Math.round(challengeTtlMs / 1000),
        },
      ],
    };
    return challenge;
  }

  async function verifyPayment(paymentHeader, resource) {
    let payment;
    try {
      payment = fromB64(paymentHeader);
    } catch {
      return { ok: false, status: 400, error: 'invalid_payment_header' };
    }
    const txHash = payment?.payload?.txHash;
    if (typeof txHash !== 'string' || !/^[0-9a-f]{64}$/i.test(txHash)) {
      return { ok: false, status: 400, error: 'invalid_tx_hash' };
    }

    let tx;
    let ops;
    try {
      tx = await server.transactions().transaction(txHash).call();
      ops = await server.operations().forTransaction(txHash).call();
    } catch {
      return { ok: false, status: 402, error: 'payment_not_found_on_horizon' };
    }
    if (!tx.successful) return { ok: false, status: 402, error: 'payment_failed_on_chain' };

    const challenge = challenges.get(tx.memo);
    if (!challenge) return { ok: false, status: 402, error: 'unknown_or_expired_challenge' };
    if (challenge.resource !== resource) return { ok: false, status: 402, error: 'challenge_resource_mismatch' };
    if (challenge.usedAt) return { ok: false, status: 409, error: 'payment_already_used' };
    if (Date.now() > challenge.expiresAt) return { ok: false, status: 402, error: 'challenge_expired' };

    const payOp = ops.records.find(
      (op) => op.type === 'payment' && op.to === payTo && op.asset_type === 'native',
    );
    if (!payOp) return { ok: false, status: 402, error: 'no_matching_payment_operation' };

    const paidStroops = xlmToStroops(payOp.amount);
    if (paidStroops < priceStroops) {
      return {
        ok: false,
        status: 402,
        error: 'underpaid',
        required: stroopsToXlm(priceStroops),
        paid: payOp.amount,
      };
    }

    challenge.usedAt = Date.now();
    return {
      ok: true,
      receipt: {
        scheme: 'exact',
        network,
        txHash,
        ledger: tx.ledger_attr ?? tx.ledger,
        memo: tx.memo,
        from: tx.source_account,
        to: payTo,
        amount: payOp.amount,
        asset: 'XLM (native, Stellar testnet)',
        resource,
        verifiedAt: new Date().toISOString(),
      },
    };
  }

  return async function handler(req, res) {
    try {
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const path = url.pathname.replace(/\/+$/, '') || '/';

      if (req.method === 'GET' && path === '/health') {
        return sendJson(res, 200, {
          ok: true,
          service: 'sanad-stellar-pay',
          network,
          payTo,
          priceXlm,
          horizonUrl,
          endpoints: PAID_ROUTES.map((r) => r.path),
        });
      }

      if (req.method === 'GET' && path === '/') {
        return sendJson(res, 200, {
          service: 'Sanad Stellar Pay',
          description: 'Bilingual MENA data endpoints behind an x402-style paywall on Stellar testnet.',
          network,
          priceXlmPerCall: priceXlm,
          payTo,
          endpoints: PAID_ROUTES.map((r) => ({
            method: 'GET',
            path: r.path,
            priceXlm,
            description: r.description,
          })),
          paymentHeader: 'X-PAYMENT',
          docs: 'https://github.com/gamalmado3-svg/sanad-stellar-pay#readme',
        });
      }

      const route = PAID_ROUTES.find((r) => r.path === path);
      if (!route) return sendJson(res, 404, { error: 'not_found', path });
      if (req.method !== 'GET') {
        return sendJson(res, 405, { error: 'method_not_allowed', allowed: ['GET'] });
      }

      const paymentHeader = req.headers['x-payment'];
      if (!paymentHeader) {
        const challenge = issueChallenge(path, route.description);
        const encoded = b64(challenge);
        return sendJson(res, 402, challenge, { 'PAYMENT-REQUIRED': encoded });
      }

      const verdict = await verifyPayment(paymentHeader, path);
      if (!verdict.ok) {
        const { ok, status, ...errorBody } = verdict;
        return sendJson(res, status, { x402Version: 2, error: errorBody.error, ...errorBody });
      }

      const result = route.run(url.searchParams);
      if (result && result.error) return sendJson(res, 400, result);

      const receipt = verdict.receipt;
      return sendJson(
        res,
        200,
        { ok: true, data: result, receipt },
        { 'X-PAYMENT-RESPONSE': b64(receipt) },
      );
    } catch (err) {
      return sendJson(res, 500, { error: 'internal_error', message: String(err?.message || err) });
    }
  };
}

export function createSanadServer(options = {}) {
  const server = http.createServer(createSanadHandler(options));
  return server;
}
