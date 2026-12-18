# Notices

Chainframe is MIT licensed (see `LICENSE`). It builds on the work below.

## OpenUI spec and conformance fixtures (MIT)

`vendor/openui-spec/` is a byte-for-byte copy of `spec/` from
[thesysdev/openui](https://github.com/thesysdev/openui) (commit in `vendor/openui-spec/SOURCE.md`),
Copyright (c) 2011-2024 Thesys Inc., MIT licensed (`vendor/openui-spec/LICENSE`).

## @openuidev/lang-core (MIT)

The parser, evaluator and renderer runtime, used as an npm dependency. `src/session.ts` and
`src/interact.ts` follow its headless test driver and interaction runner.

## Inkback (MIT, same author)

`src/session.ts`, `src/statements.ts`, `src/interact.ts` and `src/conformance/{fixtures,programs,interactions}.ts`
are copied or adapted from [Inkback](https://github.com/gnanam1990/inkback), Copyright (c) 2026 gnanam1990, MIT.

## OpenZeppelin Contracts (MIT)

`_base64` in `contracts/src/Chainframe.sol` uses the same table-lookup approach as OpenZeppelin's
`Base64` library, Copyright (c) 2016-2025 Zeppelin Group Ltd, MIT licensed.

## Not used

The MIT Rust crate `openui-lang` 0.1.1 was not ported: Chainframe parses off-chain with lang-core
itself, and the contract only walks pre-compiled bytes.

## Runtime dependencies

`viem` (MIT) talks to the local chain; `zod` (MIT) defines component props. Foundry (MIT/Apache-2.0)
builds and tests the contract and provides `anvil`; it is a tool, not a dependency.
