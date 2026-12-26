# Sanad Stellar Pay

**x402-style pay-per-call checkout for the CLI + a bilingual MENA data API, settled on Stellar testnet in native XLM.**

Built for **Stellar Hacks: Full Orbit** (Stellar Development Foundation, DoraHacks, Dec 14–29, 2026).

- **Repo:** https://github.com/gamalmado3-svg/sanad-stellar-pay
- **Network:** Stellar testnet only (no real funds, no mainnet keys)
- **Price in this MVP:** 0.1 XLM per paid API call (testnet XLM from Friendbot)
- **License:** MIT

---

## What it does

Sanad Stellar Pay turns a deterministic MENA data API into a machine-payable endpoint for AI agents:

1. An agent calls a paid endpoint **without payment** → server answers **HTTP 402** with a `PAYMENT-REQUIRED` challenge (network `stellar:testnet`, price in stroops, merchant address, single-use memo).
2. The agent's CLI builds and signs a **Stellar testnet payment** for the exact amount with the challenge memo, submits it to Horizon, and retries the request with an `X-PAYMENT` header containing the transaction hash.
3. The server **verifies the transaction on Horizon** (successful, memo matches an open challenge, payment to the merchant for at least the required amount), burns the challenge, and returns `200` with the data plus an `X-PAYMENT-RESPONSE` receipt. Replaying the same payment returns `409 payment_already_used`.

This is an x402-style flow implemented directly on Stellar testnet transactions (payment + memo + Horizon verification). It is **not** yet wired to the official Stellar x402 facilitator or MPP channels — see [Status](#status--what-is-not-done-yet).

## Who it is for

- **AI agents and CLI tools** that need Arabic/MENA utilities (text normalization, IBAN validation, and more) and should pay per call in stablecoins/XLM instead of holding API subscriptions.
- **MENA developers and businesses** building on Stellar that need Arabic-first primitives and a checkout path for machine payments.

## How it works

```
agent CLI ──GET /v1/...──────────────▶ server: 402 + PAYMENT-REQUIRED
   │                                      (network, amount, payTo, memo, expiry)
   ├─ sign Stellar testnet payment tx (amount + memo)
   ├─ submit to Horizon ──▶ tx hash
   └─GET /v1/... + X-PAYMENT: base64({payload:{txHash}})──▶ server
                                          ├─ Horizon: tx successful?
                                          ├─ memo = open, unused challenge?
                                          ├─ payment op → payTo, native XLM, amount ≥ price?
                                          └─ 200 + data + X-PAYMENT-RESPONSE receipt
```

Challenges are stored in memory, expire after 120 s, and are single-use.

## How to run

Requirements: **Node.js ≥ 20** and internet access to Stellar testnet (Friendbot + Horizon). No API keys or secrets are needed for the demo.

```bash
# 1) Install dependencies
npm install

# 2) Offline unit tests (7 tests, no network)
npm test

# 3) One-command live demo on Stellar testnet
npm run demo
```

`npm run demo` creates two **ephemeral** testnet keypairs in memory (agent + merchant), funds them with Friendbot, starts the paid API on a local port, performs two real paid calls, checks replay protection, prints the transaction hashes, and writes `evidence/latest-demo.json`. Secrets are never written to disk or printed.

### Run the server and the client separately

```bash
# Terminal A — start the paid API (merchant public key only; no secret needed to verify payments)
SANAD_PAY_TO=G... PORT=4020 npm run serve

# Terminal B — agent pays a 402 invoice (testnet secret seed, never commit it)
STELLAR_AGENT_SECRET=S... node src/cli.mjs pay "http://127.0.0.1:4020/v1/arabic/normalize?text=أهلاً%20بكم"
```

Environment variables (all optional except `SANAD_PAY_TO` / `STELLAR_AGENT_SECRET`):

| Variable | Default | Purpose |
|---|---|---|
| `SANAD_PAY_TO` | — | Merchant Stellar public key (`G...`) for `serve` |
| `STELLAR_AGENT_SECRET` | — | Agent testnet secret seed (`S...`) for `pay`; never commit or print |
| `PORT` | `4020` | Local port for `serve` |
| `STELLAR_HORIZON_URL` | `https://horizon-testnet.stellar.org` | Horizon endpoint |
| `STELLAR_FRIENDBOT_URL` | `https://friendbot.stellar.org` | Friendbot endpoint for `demo` |

## Endpoints

| Method | Path | Price | Description |
|---|---|---|---|
| `GET` | `/health` | free | Service metadata, network, merchant address, endpoint list |
| `GET` | `/` | free | JSON catalog |
| `GET` | `/v1/arabic/normalize?text=...` | 0.1 XLM | Strip diacritics/tatweel, unify alef/ya, convert Arabic-Indic & Persian digits, build a folded search key, SHA-256 |
| `GET` | `/v1/mena/iban-validate?iban=...` | 0.1 XLM | Validate a MENA IBAN: 21-country length registry, ISO mod-97 checksum, formatting, bank code, Arabic/English country names |

Response shape for paid calls:

```json
{
  "ok": true,
  "data": { "...": "endpoint result" },
  "receipt": {
    "scheme": "exact",
    "network": "stellar:testnet",
    "txHash": "…",
    "ledger": 6457623,
    "memo": "sanad-…",
    "from": "G…",
    "to": "G…",
    "amount": "0.1000000",
    "asset": "XLM (native, Stellar testnet)",
    "resource": "/v1/arabic/normalize",
    "verifiedAt": "2026-12-26T19:02:47.000Z"
  }
}
```

## Live testnet proof

From `npm run demo` on **2026-12-26T19:02:34Z** (see `evidence/latest-demo.json`):

| Paid call | Amount (testnet) | Transaction hash | Ledger | Replay |
|---|---|---|---|---|
| Arabic normalize | 0.1 XLM | [`73c023cc0892514cf658df3d0b1ae6a354da0ff053babdbd21cb7365dfb78b15`](https://horizon-testnet.stellar.org/transactions/73c023cc0892514cf658df3d0b1ae6a354da0ff053babdbd21cb7365dfb78b15) | 6457623 | `409 payment_already_used` |
| MENA IBAN validate | 0.1 XLM | [`792be9c91b3ebb8e467678cf77ce98ec4ded0cdf48791676208d47ed865006b9`](https://horizon-testnet.stellar.org/transactions/792be9c91b3ebb8e467678cf77ce98ec4ded0cdf48791676208d47ed865006b9) | 6457624 | `409 payment_already_used` |

Agent and merchant public keys, memos, results, and replay checks are recorded in `evidence/latest-demo.json`. Every demo run generates fresh ephemeral keypairs, so rerunning `npm run demo` produces new testnet transactions.

## Status — what is not done yet

Honest work-in-progress (as requested by the hackathon):

**Working now**
- Paid API server with `402 → Stellar testnet payment → Horizon verification → 200 + receipt` flow.
- CLI client (`pay`) and one-command live demo (`demo`).
- Two deterministic MENA endpoints (Arabic normalization, MENA IBAN validation) with offline tests.
- Replay protection (single-use memo challenges) and underpayment/expiry checks.

**Not done yet / limitations**
- **Testnet only, native XLM only.** Mainnet settlement, USDC/EURC/USDT0 assets, and the official Stellar x402/MPP facilitator or payment-channel specs are not implemented.
- **In-memory challenge store** — restarting the server forgets open challenges; no database.
- **Two endpoints only** — the wider Sanad MENA Toolkit (Hijri conversion, phone parsing, entity extraction) is not ported yet.
- **No hosted deployment** — the server runs locally; there is no public URL.
- **No demo video** (optional for the hackathon).
- **No Soroban contract** — on-chain references are Stellar testnet transactions, not contract IDs.

## Roadmap

1. Support Stellar mainnet + USDC/EURC settlement and align with the official x402/MPP specs.
2. Persist challenges/receipts (KV or SQLite) and expose a receipt lookup endpoint.
3. Port the full Sanad MENA Toolkit (Hijri (Umm al-Qura) conversion, phone parsing, Arabic entity extraction).
4. Add budget limits and an allow-list for the CLI agent wallet.
5. Ship a hosted demo endpoint and a Docker image.

## Project layout

```
src/core.mjs        pure helpers: Arabic normalization, MENA IBAN validation, XLM/stroops math
src/server.mjs      HTTP handler: routes, 402 challenges, Horizon payment verification
src/cli.mjs         CLI: demo | serve | pay
test/core.test.mjs  offline unit tests (node:test)
evidence/latest-demo.json  output of the latest live testnet demo run
```

## ملخص بالعربية

**سند ستيلر باي (Sanad Stellar Pay)** واجهة برمجية عربية/إنجليزية للوكلاء الأذكياء على شبكة ستيلر (testnet): كل طلب مدفوع يمر بخطوة `402` ثم يدفع الوكيل مبلغ 0.1 XLM مع memo فريد، ويتحقق الخادم من المعاملة عبر Horizon ثم يعيد النتيجة مع إيصال، ويمنع إعادة استخدام الدفعة. يشمل نموذجًا أوليًا لتطبيع النص العربي والتحقق من آيبان الدول العربية. التشغيل بأمر واحد: `npm install && npm run demo`. المشروع تجريبي على testnet فقط ولا يتعامل بأموال حقيقية.

## License

MIT — see [LICENSE](LICENSE).
