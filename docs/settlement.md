# Settlement

Settlement is an embedded contract on the Zenon Network of Momentum that anchors off-chain execution domains to the L1 ledger. The SDK covers the contract's read RPC, its transaction builders, the withdrawal helpers, and proof-verified reads of its storage.

---

## Concepts

- **Domain:** a registered execution domain with its own configuration, executors, batches and assets.
- **Executor:** a pillar-backed account registered to run a domain.
- **Batch:** a commitment an executor submits for a domain. Reads expose each batch's state. The SDK has no builder for batch submission, because executors submit batches.
- **Input:** something a user sends to a domain through Settlement: a deposit, an L2 call, a chunked input or a storage purchase.
- **Outbox and withdrawals:** a domain's withdrawals are registered from its outbox and released from a queue in order.
- **Periphery:** the prices Settlement charges for payload bytes and state storage.
- **Time challenge:** an administrator call that Settlement records first and applies after a delay.

Settlement is gated by a spork. Before it activates, every read RPC returns an empty result instead of an error, and a record that does not exist is `null`.

All APIs below are on `zenon.embedded.settlement`. The builder methods return an `AccountBlockTemplate`. Pass it to `zenon.send(block, keyPair)` to broadcast it.

---

## Reading state

```typescript
import { Zenon } from 'znn-typescript-sdk';

const zenon = Zenon.getInstance();
await zenon.initialize('wss://node.zenonhub.io:35998');

try {
    const domain = await zenon.embedded.settlement.getDomainInfo(3); // null when absent
    const batches = await zenon.embedded.settlement.getBatches(3, 0, 10); // newest first
} finally {
    zenon.clearConnection();
}
```

| Method | Returns |
|---|---|
| `getDomainInfo(domainId)` | `SettlementDomainInfo \| null` |
| `getAllDomains(pageIndex, pageSize)` | `SettlementDomainInfoList` |
| `getBatch(domainId, batchId)` | `SettlementBatch \| null` |
| `getBatches(domainId, pageIndex, pageSize)` | `SettlementBatchList`, newest first |
| `getChunkedInputRecord(domainId, caller, payloadHash)` | `SettlementChunkedInputRecord \| null` |
| `getChunkedInputRecordsByCaller(domainId, caller, pageIndex, pageSize)` | `SettlementChunkedInputRecordList` |
| `getAssetInfo(domainId, assetId)` | `SettlementAssetInfo \| null` |
| `getReleaseQueue(domainId, pageIndex, pageSize)` | `SettlementReleaseQueue` |
| `isOutboxProcessed(outboxId)` | `boolean` |
| `getExecutorSet()` | `SettlementExecutorList` |
| `getFeeInfo()` | `SettlementFeeInfo` |
| `getPauseState()` | `SettlementPauseInfo` |
| `getPeripheryConfig()` | `SettlementPeripheryConfig \| null`, `null` before the first `setPeripheryConfig` |
| `getTimeChallengesInfo()` | `SettlementTimeChallengeList` |

Paged methods default to the RPC maximum page size.

`SettlementPauseInfo` lists each scope with the height its last pause ends: `submitEndHeight` and `relayEndHeight`, and per domain a `status`. `SettlementTimeChallenge` carries `dueHeight`, the first frontier height at which the apply passes, and `expiresAtHeight` with `isExpired`: after that height a call on the scope starts a new challenge. `SettlementAssetInfo` carries `cumulativeCredited` beside `cumulativeDeposited`.

---

## Sending transactions

### User methods

```typescript
import { ZNN_ZTS } from 'znn-typescript-sdk';

// Deposit tokens to a contract in a domain.
const deposit = zenon.embedded.settlement.deposit(domainId, targetContract, plasmaLimit, ZNN_ZTS, amount);

// Call a contract in a domain, optionally attaching tokens.
const call = zenon.embedded.settlement.callL2(domainId, targetContract, plasmaLimit, payload);

await zenon.send(deposit, keyPair);
```

| Method | Purpose |
|---|---|
| `deposit(domainId, targetContract, plasmaLimit, token, amount)` | Deposit tokens into a domain. |
| `callL2(domainId, targetContract, plasmaLimit, payload, token?, amount?)` | Call a contract in a domain. |
| `chunkedInputStart`, `chunkedInputChunk`, `chunkedInputFinalize` | Send a large payload to a contract in chunks (see below). |
| `buyStorage(domainId, contractId, bytes, fee)` | Buy contract state storage. `fee` is `bytes * znnPerByteOfState`. |

The builders validate their inputs against the checks Settlement runs at send before building the block. The limits that depend on a domain's `runtimeConfig` (`max_call_payload`, `max_input_gas`, `max_chunked_payload`) are checked by Settlement at the receive, not by the builders.

### Permissionless methods

| Method | Purpose |
|---|---|
| `releaseWithdrawals(domainId)` | Release queued withdrawals for a domain. |
| `relayMessage(domainId, batchId, message, inclusionProof)` | Relay an outbox message with its inclusion proof. |
| `update()` | Pillar producer addresses call this to trigger Settlement's internal processing. Users do not need to call it, and calling it does no harm. |
| `collectReward()` | A pillar collects its accrued rewards from the storage fees. |

### Administrator methods

The contract restricts these calls. Several are time-challenged.

`registerDomain`, `setDomainConfig`, `setAssetConfig`, `setApprovedDAModes`, `pause`, `registerExecutor` and `setPeripheryConfig`. A pillar's producer address sends `registerExecutor(executorAddress)`.

```typescript
import { settlement } from 'znn-typescript-sdk';

const block = zenon.embedded.settlement.registerDomain({
    domainId: 3,
    domainClass: settlement.DomainClass.EXECUTION,
    runtimeKind: settlement.RuntimeKind.WASM,
    genesisStateRoot,
    runtimeConfig,
    inputSource: settlement.InputSource.L1_NATIVE,
    execProfile: settlement.ExecProfile.ZK_VALIDITY,
    foreignProfile: settlement.ForeignProfile.NONE,
    profileConfig,
    chainBinding,
    proposerPolicy: settlement.ProposerPolicy.SINGLE,
    finalityModel: settlement.FinalityModel.PROOF_VERIFIED,
    status: settlement.DomainStatus.ACTIVE,
    withdrawalDelay: 100800n,
    runtimeUpgradeDelay: 201600n,
});
```

#### Time challenges

A time-challenged call is recorded with a hash of its parameters under a key such as `SetDomainConfig/3`. Reproduce both client-side to find or verify a pending call:

```typescript
const params = { domainId: 3, withdrawalDelay: 100800n, runtimeUpgradeDelay: 201600n };

settlement.settlementChallengeKey('SetDomainConfig', params); // "SetDomainConfig/3"
settlement.settlementParamsHash('SetDomainConfig', params);
```

The supported methods are `RegisterDomain`, `SetDomainConfig`, `SetAssetConfig`, `SetApprovedDAModes` and `SetPeripheryConfig`.

---

## Sending a chunked input

A payload too large for one send goes in three steps: one start, one send per chunk, and one finalize that carries the payload fee. `settlement.planChunkedInput` does the chunking and pricing.

```typescript
const prices = await zenon.embedded.settlement.getPeripheryConfig(); // znnPerByteOfPayload
const plan = settlement.planChunkedInput(payload, prices!, availablePlasma);

const api = zenon.embedded.settlement;
await zenon.send(
    api.chunkedInputStart(domainId, targetContract, plasmaLimit, plan.payloadHash, plan.totalSize, plan.chunkCount),
    keyPair
);
for (const chunk of plan.chunks) {
    await zenon.send(
        api.chunkedInputChunk(domainId, plan.payloadHash, chunk.index, chunk.chunkHash, chunk.data),
        keyPair
    );
}
await zenon.send(api.chunkedInputFinalize(domainId, plan.payloadHash, plan.fee), keyPair);
```

`ChunkedInputPlan` also reports:

- `sendCount`: `chunkCount + 2`.
- `powPlasmaCap`: the proof-of-work cap the plan assumes, `settlement.MAX_POW_PLASMA` (94 500). It is a practical cap, not a protocol limit: Dynamic Plasma admits far more, at a difficulty a user's machine cannot reach in time.
- `needsFusedPlasma`: `true` when any send needs more plasma than `powPlasmaCap`.
- `qsrPerChunkInFlight` and `chunksInFlight`: how much QSR to fuse, and how many of the largest chunk sends the available plasma covers at once.
- Every plasma figure of the plan (`startPlasma`, `finalizePlasma`, `maxChunkPlasma` and each chunk's `plasma`) is base plasma at the floor price. `qsrPerChunkInFlight` and `chunksInFlight` are computed at the floor price too. Dynamic Plasma scales it up by the momentum's work or fusion price, so a block above the floor price needs proportionally more.

Limits: `MaxChunkData` is 15 KiB. A chunked input expires after `ChunkedInputExpiryWindow` (2880) momentums. The plan does not check the domain's `max_chunked_payload`; Settlement checks it at the start's receive.

---

## Proof-verified storage reads

`SettlementStorage` reads Settlement's contract storage through `ledger.getProof` and verifies each proof against the `StateRoot` of a header taken from `ledger.getMomentumHeaders`, whose hash is recomputed (see [State Root](./state-root.md)). The height must hold a version 3 momentum the node still retains, and the node must serve `ledger.getMomentumHeaders`.

```typescript
const storage = new settlement.SettlementStorage(zenon.ledger);

const read = await storage.read(height, settlement.SettlementKeys.domainInputCounter(3));
// { height, momentumHash, root, present, value, verified }

const domain = await storage.readVariable(height, settlement.SettlementKeys.domainRecord(3), 'domainRecord');
const processed = await storage.isOutboxProcessed(height, outboxId);
const batch = await storage.readBatch(3, 0n); // at the latest header, or pass a height
// { height, momentumHash, verified, preStateRoot, postStateRoot, receiptRoot, outboxRoot, daHash, finalizeAtHeight, isFinalized }, or null when absent
const challenge = await storage.readSettlementChallenge(height, 'SetDomainConfig/3');
// { scope, paramsHash, startHeight, delay }, or null when none is stored
```

- `SettlementKeys` builds the storage key of every Settlement entry. `stateTreeKey(key)` turns a storage key into the state-tree key: `0x03 || SettlementContract || 0x04 || key`.
- `new SettlementStorage(zenon.ledger, lightClient)` reads through a `state.LightClient`: every result then carries `verified: true`, and a header that is not proven final from the client's checkpoint throws `SettlementProofError`. See [State Root](./state-root.md) for the rule and its limits.
- `verified` is `false` with the default header source: the root is the one in the momentum the node names, with the hash recomputed and no producer check. `isFinalized` is `height >= finalizeAtHeight`, computed at the height read, never taken from the node.
- Reads are point lookups. A proof cannot enumerate a prefix.
- A failed check throws `SettlementProofError` with the name of the check: no header at the height, a header below version 3 or whose hash does not match its fields, no `StateRoot` on the header, a proof root that differs from the header, or a proof that does not verify.

---

## Helpers and constants

The `settlement` namespace also exports the helpers go-zenon defines for the contract.

| Group | Exports |
|---|---|
| Asset ids | `assetIdFromZts`, `ztsFromAssetId`, `SettlementAssetIdError` |
| Withdrawals | `outboxId`, `decodeOutboxWithdrawal`, `outboxProofRoot`, `SettlementWithdrawalError`, `OutboxWithdrawalSize` |
| Runtime config | `encodeRuntimeConfig`, `decodeRuntimeConfig`, `SettlementRuntimeConfigError`, `RuntimeConfigSize` |
| Batch commitments | `decodeBatchCommitment`, `SettlementCommitmentError` |
| Constants | the protocol limits (including `MaxMerkleProofDepth`) and the enumerations: `DomainClass`, `RuntimeKind`, `InputSource`, `ExecProfile`, `ForeignProfile`, `ProposerPolicy`, `FinalityModel`, `DomainStatus`, `BatchState`, `ExecutorStatus`, `PauseScope`, `UpgradePolicy`, `DAMode` |

Enumeration values are the numbers that go on the wire. Only the values the contract accepts are listed, and it refuses any other number.

The canonical L2 codec, the L2 derivations (`chain_id`, caller, `ContractID`, storage keys), receipt and event decoders and input encoding are defined by the executor, not by go-zenon. They live in the `zeno-sdk` package.

### Withdrawals

`relayMessage` takes an encoded outbox message and a Merkle proof. A client checks both before it spends a send.

```typescript
const id = settlement.outboxId(domainId, batchId, inputIndex, outboxIndex);
const withdrawal = settlement.decodeOutboxWithdrawal(message); // throws SettlementWithdrawalError
const root = settlement.outboxProofRoot(message, proof);       // compare with the batch outboxRoot
```

`decodeOutboxWithdrawal` accepts only the 133-byte kind 1 message Settlement registers: an empty payload, a canonical asset id, a non-zero amount and a recipient that is not an embedded contract. `outboxProofRoot` rejects a proof deeper than `MaxMerkleProofDepth`, a wrong length or a side other than 0 or 1.

### Runtime config and batch commitments

`encodeRuntimeConfig(config)` returns the 40-byte version-1 `runtimeConfig` that `registerDomain` takes, and throws `RangeError` for a field outside its width. `decodeRuntimeConfig(bytes)` reads one back and throws `SettlementRuntimeConfigError` for any length but 40 or any version but 1; it checks no field bound.

`decodeBatchCommitment(bytes)` reads a protocol version 2 batch commitment as `submitBatch` carries it. It applies go-zenon's checks and throws `SettlementCommitmentError` for a wrong version, a malformed asset flow summary, a non-empty `proofData` or trailing bytes.

---

## Testing against go-zenon

The specs run against fixtures generated by go-zenon tests, not hand-written ones:

- `test/fixtures/settlement-go.json`: ABI-encoded calldata, challenge hashes and plasma constants.
- `test/fixtures/settlement-state-go.json`: stored variables with state proofs, the state root and one storage key per `SettlementKeys` builder.
- `test/fixtures/settlement-rpc-go.json`: RPC results.
- `test/fixtures/settlement-withdrawal-go.json`: outbox ids, withdrawal messages and proofs.

`test/fixtures/serialization-conformance-v1.json` is a copy of zeno-executor's serialization suite, pinned by SHA-256. Its `BatchCommitment` vectors run through `decodeBatchCommitment`; the DAMode and `submittedAtHeight` rejections are skipped, because Settlement enforces them outside the decoder.
