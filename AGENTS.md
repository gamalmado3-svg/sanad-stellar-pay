# AGENTS.md — running Sanad Stellar Pay

Quick instructions for AI agents and judges who clone this repo.

## One command demo (live Stellar testnet)

```bash
npm install
npm run demo
```

This funds two ephemeral testnet accounts via Friendbot, starts the API on a random local port, makes two paid calls, verifies replay protection, and writes `evidence/latest-demo.json`.

## Offline tests

```bash
npm test
```

7 tests, no network, no secrets.

## Run server and client separately

```bash
# Server (merchant public key only)
SANAD_PAY_TO=G... PORT=4020 npm run serve

# Client (agent testnet secret seed; never commit or print it)
STELLAR_AGENT_SECRET=S... node src/cli.mjs pay "http://127.0.0.1:4020/v1/mena/iban-validate?iban=SA0380000000608010167519"
```

## Rules

- Do **not** commit `.env`, secret seeds, or any private key. `demo` never writes secrets to disk.
- This repo targets **Stellar testnet** only. Do not point it at mainnet funds.
- Paid endpoints cost 0.1 testnet XLM per call; free endpoints are `GET /health` and `GET /`.
- Flow: `402` + `PAYMENT-REQUIRED` header → pay on Stellar testnet with the challenge memo → retry with `X-PAYMENT: base64({payload:{txHash}})`.
