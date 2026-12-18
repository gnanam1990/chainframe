# Burn The Chat entry: Chainframe

> Draft only. Nothing here has been posted. The repo link is a placeholder until the repo exists.

**Name:** Chainframe

**Track:** Renderer

**One line:** Chainframe streams OpenUI Lang onto a local chain one block per transaction, and a
16 KB Solidity contract draws the whole UI as SVG in `tokenURI`.

**Repo:** `https://github.com/gnanam1990/chainframe` (placeholder)

**Teammates:** _(placeholder: add names and handles, or "solo")_

## What it is

OpenUI Lang usually ends in a React tree. Chainframe sends it somewhere stranger: into a smart
contract that is its own renderer.

- **Parsing stays honest.** `@openuidev/lang-core` parses and evaluates the program off-chain. Each
  finished block is compiled into a few dozen bytes (one-byte opcodes, length-prefixed strings).
  The contract checks those bytes and draws them. It never sees OpenUI Lang, and the README says
  so.
- **Streams like a chain should.** A block goes on chain only when it and everything it references
  have arrived, in order. A statement redefined later gets an `AMENDED` block at the end, because a
  chain cannot be edited.
- **Draws on chain.** Cards, text, tags, metrics, tables, progress bars, bar charts and buttons are
  laid out and escaped by the contract. `tokenURI` returns the SVG. Buttons are drawn and never
  run, and nothing on chain moves value.
- **Bounded.** The contract enforces render budgets, so the worst frame it accepts still draws in
  one view call (at most 22.6M gas).
- **Proven against the spec.** Level 1: 59/59. Level 2: 12/12 (on the host). Every valid fixture
  also compiles to the same bytes streamed or not (58/58) and is accepted and drawn by the
  contract on anvil (58/58).

## Install and run

```sh
git clone https://github.com/gnanam1990/chainframe
cd chainframe
corepack enable
pnpm install
pnpm build         # contract size, under the 24,576-byte limit
pnpm demo          # local anvil, replay mode, no key; open http://127.0.0.1:5174
pnpm conformance   # 59/59 L1, 12/12 L2, 58/58 encoded, 58/58 on-chain
```

Needs Node 22+, pnpm and Foundry. Local anvil only: no testnet, no real funds, no keys in the code.

## Honest limits

Parsing is off-chain. Forms, inputs and selects show as host-only boxes, and Level 2 interactions
run on the host, not on chain. Live Thesys mode is built but was not run (no paid inference). Text
wrapping is approximate. The contract is not audited and has never been deployed outside anvil.

## Video script (about 1 minute)

| Time | On screen | Voice-over |
| --- | --- | --- |
| 0:00-0:07 | Title card: "Chainframe: OpenUI drawn by a smart contract" | "This is Chainframe. The UI you're about to see is drawn by a Solidity contract." |
| 0:07-0:18 | Terminal: `pnpm demo`; anvil starts, the contract deploys, the replay program loads | "A model writes OpenUI Lang. Chainframe parses it with OpenUI's own lang-core, off-chain, and compiles each finished block into a few dozen bytes." |
| 0:18-0:33 | Browser at 127.0.0.1:5174: the frame grows card by card while `+ block ... gas` lines scroll | "Every block is one transaction on a local chain with one-second blocks. The page just polls the contract, and the frame grows as blocks land." |
| 0:33-0:43 | The sealed frame: heading, tags, metrics row, bar chart, progress bar, inert button | "The contract lays it out, escapes it and returns SVG from tokenURI. The button is drawn, never run. Nothing here moves value." |
| 0:43-0:52 | `README.md` gas table, then `pnpm build` showing 16,962 bytes | "It fits in 16 KB, and render budgets keep the worst frame it accepts under 23 million gas." |
| 0:52-1:00 | Terminal: `pnpm conformance` showing 59/59, 12/12, 58/58, 58/58 | "It passes every Level 1 and Level 2 fixture, and every program lands on chain the same, streamed or not. MIT licensed." |

Recording notes: use only the made-up demo data. Show only the local anvil, no wallets or real
accounts, and no names, tickets or screens from other projects.
