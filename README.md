# Chainframe

**An OpenUI Lang renderer whose output is drawn by a Solidity contract.** A model streams OpenUI
Lang. Chainframe compiles each finished block into a few dozen bytes and appends it to a frame on a
local anvil chain, one transaction per block. The contract checks every block and draws the whole
frame as SVG in `tokenURI`, with no off-chain renderer. Open the viewer and the card grows block by
block as transactions land.

| Drawn by the contract (`svg()` output, unedited) | The demo viewer, polling the chain |
| --- | --- |
| ![The demo frame as the contract draws it](docs/images/frame.svg) | ![The viewer page while the frame streams](docs/images/viewer.jpg) |

All names and numbers in the demo are made up.

## What runs where

| Step | Where | What |
| --- | --- | --- |
| Parse and evaluate OpenUI Lang | Host (Node), `@openuidev/lang-core` | OpenUI's own parser, evaluator and renderer runtime, so the language is exactly OpenUI's |
| Stream gate | Host, `src/framer.ts` | A block goes on chain only when its statement and everything it references have arrived, and only after every block above it |
| Compile to cf/1 bytes | Host, `src/bytecode.ts` | One-byte opcodes, length-prefixed UTF-8 strings, numbers already formatted |
| Validate | **Contract**, `append()` | Magic, version, opcodes, lengths, depth and limits; strict UTF-8 with no control characters; frame budgets; malformed blocks revert |
| Lay out and draw SVG | **Contract**, `svg()` / `tokenURI()` | Word wrap, rows, cards, tags, tables, bars, progress and escaping; base64 JSON metadata |

Parsing happens off-chain on purpose. A full OpenUI parser would not fit under the 24,576-byte
contract limit (EIP-170), and the contract never needs to see OpenUI Lang. The contract is 16,962
bytes.

## Install

You need Node 22+, pnpm 11+ and [Foundry](https://book.getfoundry.sh/getting-started/installation)
(`forge` and `anvil`; Chainframe was built with 1.5.1).

```sh
# Foundry, if you do not have it (macOS/Linux; on Windows see the Foundry book)
curl -L https://foundry.paradigm.xyz | bash && foundryup

git clone https://github.com/gnanam1990/chainframe
cd chainframe
corepack enable
pnpm install
pnpm build          # compiles the contract (prints its size) and type-checks
```

`@openuidev/lang-core` has no build step to run: `pnpm-workspace.yaml` sets
`allowBuilds: { "@openuidev/lang-core": false }`. In CI, set `DO_NOT_TRACK=1` and
`OPENUI_TELEMETRY_DISABLED=1`.

## Try it

```sh
pnpm demo
```

The demo needs no key and no network. It:

1. starts a fresh anvil on `127.0.0.1` with 1-second blocks and deploys `Chainframe`,
2. takes the recorded program `examples/release.oui` (replay mode) and checks it with the guard,
3. mints frame #1 and streams the program 24 characters at a time; each block that becomes ready
   is one `append` transaction,
4. serves `http://127.0.0.1:5174`, a page that polls the contract and shows `svg()` as an image,
   and
5. seals the frame and writes `out/demo/frame.svg`, `tokenURI.txt`, `program.oui` and
   `report.json` (bytes and gas per block, and the gas to draw).

Each `append` of the demo's five blocks (27 to 76 bytes) costs 67,832 to 170,597 gas. Drawing the
sealed frame through `tokenURI` costs 660,711 gas.

Other commands:

```sh
pnpm demo --no-serve                      # no viewer, no block time; just write out/demo/
pnpm chainframe render examples/release.oui --out out/render   # any program -> frame.svg
pnpm chainframe encode examples/release.oui                    # the cf/1 bytes of each block
pnpm chainframe prompt                    # the system prompt for the Chainframe components
```

### Live model (optional)

Replay is the default. To ask a live model through Thesys's OpenAI-compatible API instead:

```sh
GENERATION_MODE=live THESYS_API_KEY=... MODEL_NAME=... pnpm demo
```

The prompt comes from `library.prompt()` and bans `@ToAssistant`, `@OpenUrl` and every other
action. The model gets the facts and the question (inside `<untrusted>` tags) and only picks the
components, their order and short labels. Before anything goes on chain, the guard in
`src/generate.ts` rejects:

- unknown components, any action, and `Query` or `Mutation`;
- programs over 12,000 characters, 40 components or depth 6;
- **any number that is not in the facts**, written as a value or inside a label (0 and 100 are
  allowed as scale ends).

A program that fails the guard, or a failed call, becomes a code-built frame marked `fallback`
with the reason.

## Conformance

```sh
pnpm conformance
```

```
Chainframe conformance: OpenUI 1.0 fixtures
fixtures: vendor/openui-spec/fixtures/1.0

Level 1 (program cases)                      59/59  pass
Level 2 (interaction cases, on the host)     12/12  pass
Encoded (cf/1, stream = batch, decoder ok)   58/58  pass
On-chain (anvil: accepted and drawn as SVG)  58/58  pass
```

The fixtures are a byte-for-byte copy of `thesysdev/openui` `spec/fixtures/1.0` (the commit is in
`vendor/openui-spec/SOURCE.md`). `--report file.json` writes a JSON report, and
`docs/conformance-report.json` is the latest one. `--no-chain` skips anvil.

- **Level 1** parses and evaluates each program with lang-core and compares the result with
  `expected.json`.
- **Level 2** mounts each interaction case in a host session (lang-core's renderer runtime) and
  replays the clicks, typing and tool results. The chain itself is a static picture: interaction
  happens on the host, never on chain.
- **Encoded** compiles every program case to cf/1 blocks twice: streamed (with the fixture's own
  chunks when it has them) and in one batch. Both must give the same blocks, and the reference
  decoder, which makes the same checks as the contract, must accept each one.
- **On-chain** appends every case's blocks to a fresh frame on anvil. The contract must accept each
  block and return a well-formed SVG that draws each short string of the case.

## Components and how the contract draws them

The Chainframe library (`src/library.ts`) uses the fixture library's names and signatures where
they overlap, so fixture programs compile to the same opcodes.

| Component | cf/1 | On chain |
| --- | --- | --- |
| `Stack(children, direction?)` | `01` | Top to bottom; `"row"` splits the width into equal columns |
| `Card(title, children?)` | `02` | Rounded frame with a bold title |
| `Text(text, variant?)` | `03` | Wrapped at spaces; `"heading"` is large and bold |
| `Tag(text, color?)` | `04` | A pill: gray, green or red |
| `Metric(label, value)` | `05` | Small label over a large value |
| `Button(label, variant?)` | `06` | A drawn button. **It never runs anything** |
| `Table([Col(label, data)])` | `07` | Bold header row, a rule, then the cells (up to 8 columns and 32 rows) |
| `ProgressBar(label, value, max?)` | `08` | `label NN%` and a bar |
| `BarChart(title, labels, values)` | `09` | Horizontal bars scaled to the largest value (up to 16) |
| `Divider()` | `0A` | A rule |
| `Form` (fixture library) | `0B` | A dashed card marked host only |
| `Input`, `Select` and any other component | `0C` | A dashed box that names the component and says it is not drawn on chain |

Blocks are append-only. If a statement already on chain is redefined later in the stream,
Chainframe appends an `AMENDED` (or `REMOVED`) block at the end, drawn with a red banner, instead of
pretending the chain changed.

## Safety

- **Local chain only.** `src/chain.ts` refuses any RPC that is not `127.0.0.1` or `localhost`, and
  any chain id other than 31337. It holds no private key: anvil's own unlocked dev accounts sign.
  There is no deploy script for any testnet or mainnet.
- **Nothing moves value.** The contract has no payable function, no transfers and no approvals.
  `Button` is drawn, never run. Only a frame's owner can append to it or seal it.
- **Escaping on chain.** The contract escapes `& < > " '` in every string and refuses control
  characters and invalid UTF-8, so a block cannot inject markup into the SVG. The viewer shows the SVG through an `<img>`,
  so even a hostile SVG could not run script.
- **Code computes the numbers.** In live mode every number must come from the facts.

## Gas and size

| Measurement | Value |
| --- | --- |
| Contract size | 16,962 bytes (EIP-170 limit 24,576) |
| `append` per demo block (27 to 76 bytes) | 67,832 to 170,597 gas |
| `tokenURI` of the 5-block demo frame | 660,711 gas |
| `tokenURI` of a full frame of 64 dashboard cards (heading, line, tag, metric, progress) | 13.9M gas (forge test) |
| `tokenURI` of the worst frames the budgets allow (forge test) | 16.1M (long paragraphs), 20.3M (short texts), 22.6M (1,024 dividers) |

A frame has render budgets the contract enforces on `append`: at most 64 blocks, 1,024 nodes and
24,576 bytes. Without them, one frame of long paragraphs measured 117M gas to draw, more than
hosted RPCs allow for an `eth_call`. The streamer knows the same budgets. When the next block
would not fit, it sends a last "frame full" block instead and stops, so the chain never refuses a
block halfway through a stream.

## Honest limits

- **Parsing is off-chain.** The contract draws pre-compiled bytes. It does not parse OpenUI Lang.
- **Only a subset is drawn.** Forms, inputs and selects show as host-only boxes. Queries,
  mutations and actions never reach the chain. The 82 components of OpenUI's React library are not
  mapped.
- **Local anvil only.** Never deployed to a testnet or mainnet, and not audited.
- **Not an ERC-721.** Frames have an owner and an ERC-721-style `tokenURI`, but no transfers or
  approvals.
- **Layout is approximate.** Wrapping counts bytes and assumes a monospace font about 7.2 px per
  character at 12 px. Non-ASCII text wraps early, and fonts other than monospace may overflow.
- **Live mode is not tested against Thesys** (no paid inference was used). Its request shape,
  guard and fallback are tested with a fake `fetch`.
- **Level 2 runs on the host.** A static SVG has no clicks.
- A frame holds at most 64 blocks, 1,024 nodes and 24 KB; a block at most 8 KB. Strings are cut at
  512 bytes. A row too narrow for its children draws them one under another instead.

## Development

```sh
pnpm lint        # biome + forge fmt --check
pnpm typecheck
pnpm test        # forge (16 contract tests), then vitest (40 tests; starts local anvils)
pnpm test:sol    # contract tests only, verbose
pnpm conformance
```

## Credits and licences

Chainframe is MIT licensed (see `LICENSE`). Third-party notices are in `NOTICE.md`: the OpenUI
spec, fixtures and `@openuidev/lang-core` (Thesys, MIT), code adapted from Inkback (MIT, same
author), and the Base64 approach from OpenZeppelin (MIT). The MIT Rust crate `openui-lang` was not
needed, because parsing stays in lang-core.
