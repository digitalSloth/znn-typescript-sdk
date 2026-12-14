# Merkle State Root

Momentums can commit to the chain's key-value state with a Merkle root. The SDK fetches state proofs from a node and verifies them against that root, so a client checks each proof against the root the momentum hash commits to, and takes nothing else on the node's word but which momentum is the chain's.

---

## How it works

From the activation of `StateRootSpork`, every momentum has version 3 and carries a `stateRoot`. The root is the root of a sparse Merkle tree (SMT) over the chain's state. Before the spork, the field is empty and no proofs exist.

- **Tree:** 256 levels deep. A key sits at the position `SHA3-256(key)`.
- **Leaf:** `SHA3-256(0x00 || path || u32 len(value) || SHA3-256(value))`, where `path` is the 32-byte position and the length is big-endian. A zero-length value is a present leaf.
- **Node:** `SHA3-256(0x01 || level || left || right)`. `level` is the first bit on which the paths below the node differ. A node has no empty child, and a tree with no leaf has the zero root.
- **Proof:** the walk from the root towards a position: the levels of the nodes it passes and the sibling at each. The SDK verifies inclusion (a value sits at the position) and absence (nothing sits there).

---

## Reading the root and a proof

```typescript
import { Zenon } from 'znn-typescript-sdk';

const zenon = Zenon.getInstance();
await zenon.initialize('wss://node.zenonhub.io:35998');

try {
    const momentum = (await zenon.ledger.getMomentumsByHeight(height, 1)).list[0];
    console.log(momentum.stateRoot?.toString()); // zero hash before the spork; null if omitted

    const root = await zenon.ledger.getStateRoot(height);
    const proof = await zenon.ledger.getProof(height, key); // key: Uint8Array
} finally {
    zenon.clearConnection();
}
```

| Method | Returns | Notes |
|---|---|---|
| `zenon.ledger.getStateRoot(height)` | `Hash` | The height must hold a version 3 momentum the node still retains. |
| `zenon.ledger.getProof(height, key)` | `StateProof` | `key` is the raw state-tree key. The SDK sends it base64-encoded. |
| `Momentum.stateRoot` | `Hash \| null` | The zero hash before the spork; `null` only when the node omits the field. |

`StateProof` has three fields:

- `value`: the stored bytes, or `null` when the key is absent.
- `proof`: the serialized SMT proof.
- `root`: the root the node says the proof reconstructs to.

---

## Verifying a proof

Import the verifier from the `state` namespace.

```typescript
import { state } from 'znn-typescript-sdk';

const ok = proof.value === null
    ? state.verifyAbsence(root, key, proof.proof)
    : state.verifyProof(root, key, proof.value, proof.proof);
```

Always check against the `stateRoot` from the momentum header, never against `proof.root` alone. A node can serve a proof that is valid for a root it made up. Compare `proof.root` to the header's `stateRoot` first.

| Export | Purpose |
|---|---|
| `verifyProof(root, key, value, proof)` | `true` when `value` sits at the raw `key` under `root`. The position is `SHA3-256(key)`. |
| `verifyAbsence(root, key, proof)` | `true` when nothing sits at the raw `key` under `root`. |
| `pathOfKey(key)` | The tree position of a raw key, as a `Hash`. |
| `verifyProofByPath(root, path, value, proof)` | As `verifyProof`, with the 32-byte position given directly. |
| `verifyAbsenceByPath(root, path, proof)` | As `verifyAbsence`, with the position given directly. |
| `decodeSmtProof(bytes)` | Parses a proof and rejects every structural violation. |
| `leafHash(path, value)` | The leaf hash above. |
| `balanceKey(address, tokenStandard)` | The state-tree key of an account's token balance: `0x03 \|\| address \|\| 0x03 \|\| zts`. |
| `SmtProofError` | Thrown for a proof that does not decode, and for a root or path that is not 32 bytes. |

The verifiers return `false` for a wrong value, a wrong root, a proof for another position, or a proof of the wrong kind. They throw `SmtProofError` when the proof does not decode or the root or path is not 32 bytes.

### Proof format

All integers are big-endian. A proof carries neither the key nor the value.

| Field | Size |
|---|---|
| kind: 0 absent from an empty tree, 1 present, 2 absent with another leaf at the end of the walk | 1 byte |
| level bitmap: bit `i` (most significant bit of byte 0 first) is set when the walk passes a node of level `i` | 32 bytes |
| siblings, deepest level first | 32 bytes each, one per set bit |
| kind 2 only: the other leaf's path, value length and `SHA3-256(value)` | 32 + 4 + 32 bytes |

A proof has exactly one valid encoding. The decoder rejects an unknown kind, a length that does not match the bitmap, a zero sibling and a kind 0 proof with a level set. The longest proof that verifies is 8 261 bytes (kind 2, 255 levels). The decoder accepts up to 8 293 bytes (kind 2, 256 levels).

---

## Binding the root to a momentum

`ledger.getMomentumHeaders(height, count)` serves each momentum's header, with the producer's key and signature: every input of the momentum hash, with `data` and `content` replaced by their hashes. `MomentumHeader.computeHash()` recomputes the hash as go-zenon does: `SHA3-256` over the version, chain identifier, previous hash, height, timestamp, data hash, content hash and changes hash (each integer 8 bytes big-endian), then, from version 2, the two plasma prices, then, from version 3, the `stateRoot` and `nextScheduleHash`.

`NodeHeaderSource` is the default header source of `SettlementStorage`. It refuses a header that is missing, below version 3 or does not hash to its own `hash`, and it reports `verified: false`. The root is then the one in the momentum the node names, with the hash recomputed and no producer check. A node that serves a self-consistent invented header passes.

Every `SettlementStorage` result carries `momentumHash` and `verified`. `verified` is `true` only when the header source proved the momentum final from a trusted checkpoint.

A node without `ledger.getMomentumHeaders` fails every read with its RPC error. There is no fallback to `ledger.getMomentumsByHeight`.

---

## Finality from a trusted checkpoint

`LightClient` proves a momentum final from one trusted version-3 momentum hash, asking any node for headers and schedules. It implements the same `MomentumHeaderSource` as the node source, with `verified: true`.

```typescript
const client = new state.LightClient(zenon.ledger, state.LIGHT_NETWORKS.mainnet.params, checkpointHash);
const storage = new settlement.SettlementStorage(zenon.ledger, client);
```

`LightClient.forNetwork(ledger, 'mainnet', checkpointHash)` takes the network's parameters. `LIGHT_NETWORKS.mainnet.checkpoint` is `null` until a release fills it, so the caller passes a checkpoint from their own node. `forNetwork` throws `RangeError` without one.

**The rule.** Each election tick has a schedule of one producer per slot. With `d` distinct producers the quorum is `q = floor(2d/3) + 1`. A momentum is directly final when it and its descendants in its own tick carry signatures from at least `q` distinct scheduled producers. It is final when it or a descendant is directly final. Signatures from a later tick never count toward an earlier tick.

**The chain of trust.** The checkpoint hash commits to the schedule hash of the next tick. A schedule that hashes to the trusted hash is trusted, and the headers of its tick, signed by its producers, commit to the schedule hash of the tick after. The client moves forward one tick at a time. State only moves forward, and calls run one at a time: concurrent callers share one advance.

**Limits.**
- A header of the checkpoint's own tick, other than the checkpoint, cannot be proven: no momentum commits to that tick's schedule (`ErrScheduleTick`).
- A tick in which fewer than `q` distinct scheduled producers sign stops the chain of trust (`ErrNotFinal`). The caller restarts from a newer checkpoint.
- A node that answers `ledger.getProducerSchedule` with `null`, or with an RPC error, fails `headerAt` for a tick that needs it. `latest()` returns the last proven anchor.
- Catch-up from an old checkpoint costs one schedule and one 60-header request per tick: 288 ticks a day at mainnet timing.
- The safety of the rule depends on the producers. Fork choice does not enforce it, and signing two momenta costs a producer nothing.

The checks are pure functions, exported beside the client: `verifySchedule`, `verifyHeader`, `checkpoint`, `verifyFinal`, `verifyAccountBlock`, and `verifyState`. They throw `LightClientError` with go-zenon's sentinel name as `code`. `verifyHeader` checks the producer's signature with `Crypto.verify`, which applies Go's `crypto/ed25519` rules, which accept some keys and reject some signatures that other implementations treat the other way.

---

## Example: prove a balance

`scripts/prove-balance.mjs` is a standalone proof-verification example. For the final check, use `LightClient`. It fetches a momentum header, recomputes the momentum hash from the header's fields, requests the balance proof, and verifies it against the header's `StateRoot`.

```bash
npm run prove-balance -- --address z1q... [--token zts1...] [--height N] [--url http://127.0.0.1:35997]
```

- `--height 0` (the default) uses the frontier momentum.
- `--token` defaults to ZNN.
- The script builds `dist` first, because it imports from there.
- The amount is in the token's smallest unit. ZNN and QSR have 8 decimals.

The script exits with an error when the spork is not active, the recomputed hash differs from the header's hash, the served proof root differs from the header's `StateRoot`, or the proof fails. It checks no producer signature and does not prove the momentum final: a node that serves a self-consistent invented header passes. A production light client needs both.

---

## Test vectors

`test/fixtures/smt-v2-test-vectors.json` is the smt-v2 conformance suite copied from go-zenon (`common/trie/testdata`). `test/state/smt.spec.ts` checks the file's SHA-256, then runs every vector: leaf hashes, node hashes and roots against a test-local implementation of the tree, the decoded fields of each proof, verification with a wrong value and a wrong root as negative cases, and every rejected proof.
