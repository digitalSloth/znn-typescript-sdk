# Multisig Accounts

Complete guide to creating and managing mutable, protocol-level X-of-N multisig accounts with the ZNN TypeScript SDK.

---

## Overview

A multisig account has its own address, but unlike a normal user address its `{signers, threshold}` policy is **mutable consensus state** — it can be rotated later (subject to a maturity delay) without changing the address.

A multisig block is signed by several independent parties, often on different machines. It uses the same external-signing flow as a single-signer block prepared with `zenon.prepareUnsigned`, in three steps:

1. **`zenon.prepareUnsigned(template, AccountBlockPayerIdentity.fromMultisigAddress(address))`** autofills the block, sets Plasma or generates PoW, and hashes it, without signing. The block carries no public key.
2. **`signBlock`** has one signer sign the block hash and returns the 64-byte signature.
3. **`attachMultisigAuth`** attaches the collected signatures and returns the block, ready to publish.

The prepared block round-trips through `toJson()` and `fromJson()`, so it can go to signers on other machines.

> **Note:** This feature depends on a protocol-level spork that ships **dormant**. Sending to the multisig contract before the spork is activated on-chain fails synchronously with a node error — see [Error Handling](#error-handling) below.

---

## Creating a Multisig Account

Multisig addresses are **derived, not chosen** — anyone who knows the creator's public key and a nonce can compute the address offline, before the account exists on-chain.

```javascript
import { Address, KeyPair } from 'znn-typescript-sdk';

const creator = wallet.getKeyPair(0); // a normal KeyPair
const nonce = 1n;

// Deterministically derive the multisig account's address
const multisigAddress = Address.fromMultisigCreation(creator.publicKey, nonce);
console.log('Multisig address:', multisigAddress.toString());

// Detect whether any address is a multisig account
console.log(Address.isMultisigAddress(multisigAddress)); // true
```

Send `CreateMultisig` from the creator's own (normal, single-keypair) account — this is a regular send, so the existing `zenon.send(...)` path is used directly:

```javascript
import { Zenon } from 'znn-typescript-sdk';

const zenon = Zenon.getInstance();
await zenon.initialize('wss://node.zenonhub.io:35998');

// N (the total number of signers) is NOT a separate parameter — it's just
// signers.length. There is no "totalSigners" argument to set.
const signerPubKeys = [creator.publicKey, otherSigner.publicKey, thirdSigner.publicKey];

const block = zenon.embedded.multisig.createMultisig(
  creator.getAddress(), // the creator's own address; must not itself be a multisig address
  nonce,
  2,               // threshold (X): how many of the signers below must sign
  signerPubKeys,   // the N signers: raw 32-byte ed25519 public keys, creator's key must be included
);
// The line above creates a 2-of-3 policy purely because signerPubKeys has 3 entries.

await zenon.send(block, creator);

zenon.clearConnection();
```

The creator's account must hold at least 1 ZNN, which is burned irreversibly on creation, plus enough plasma or fused QSR to cover the send.

The node enforces `2 <= signers.length <= 16` and `threshold <= signers.length` — the SDK does not validate this client-side, so an out-of-range value surfaces as a `MultisigInvalidPolicyException` (see [Error Handling](#error-handling)) once you send the block. `createMultisig` throws `MultisigCreatorMustBeSingleSigException` if `creator` is itself a multisig address — nested multisig creation is not supported.

---

## Reading the Active Policy

```javascript
const record = await zenon.embedded.multisig.getPolicy(multisigAddress);

if (record) {
  console.log('Active threshold:', record.active.threshold);
  console.log('Active signers:', record.active.signers.map(s => s.toString('hex')));
  console.log('Locked:', record.active.locked);

  if (record.pending) {
    console.log('Pending policy change:', record.pending);
    console.log('Matures at height:', record.pendingHeight);
  }
}
```

`active` already reflects any matured `pending` change; `pending`/`pendingHeight` describe a still-staged change that hasn't taken effect yet.

---

## Signing a Block From the Multisig Account

Every block sent **by** the multisig account itself (e.g. `ChangePolicy`, or sending funds out of the account) needs exactly `threshold` signatures instead of one. `zenon.prepareUnsigned`, `signBlock` and `attachMultisigAuth` produce them.

### Single Process (All Keys Available)

```javascript
import { AccountBlockPayerIdentity, Zenon, attachMultisigAuth, signBlock } from 'znn-typescript-sdk';

const zenon = Zenon.getInstance();
await zenon.initialize('wss://node.zenonhub.io:35998');

// 1. Build the contract call template. The multisig account pays for it.
const template = zenon.embedded.multisig.changePolicy(newThreshold, newSigners, false);
const payer = AccountBlockPayerIdentity.fromMultisigAddress(multisigAddress);

// 2. Prepare it: autofill height and previousHash, set Plasma or run PoW,
//    and compute the hash every signer signs. `template` is not modified.
const prepared = await zenon.prepareUnsigned(template, payer);

// 3. Collect exactly `threshold` signatures, in any order. The node matches
//    each one against a different signer of the active policy.
const sig1 = signBlock(prepared, signerKeyPair1);
const sig2 = signBlock(prepared, signerKeyPair2);

// 4. Attach them and publish.
const block = attachMultisigAuth(prepared, [sig1, sig2]);
await zenon.ledger.publishRawTransaction(block);

zenon.clearConnection();
```

The same flow **receives** funds into a multisig account. Start from `AccountBlockTemplate.receive(sendBlockHash)` instead of a contract-call template:

```javascript
import { AccountBlockTemplate } from 'znn-typescript-sdk';

const preparedReceive = await zenon.prepareUnsigned(AccountBlockTemplate.receive(unreceivedSendHash), payer);

const block = attachMultisigAuth(preparedReceive, [
  signBlock(preparedReceive, signerKeyPair1),
  signBlock(preparedReceive, signerKeyPair2),
]);
await zenon.ledger.publishRawTransaction(block);
```

### Cross-Machine / Multi-Device Signing

Usually each signer is on a separate machine. The prepared block serializes through the SDK's JSON round-trip, so no separate wire format is needed.

**Coordinator: prepare and hand off:**

```javascript
const prepared = await zenon.prepareUnsigned(template, payer);

// Send this JSON to each signer (file, QR code, HTTP request, etc.)
const payload = JSON.stringify(prepared.block.toJson());
```

**Each signer: check, sign and hand back:**

```javascript
import { AccountBlockTemplate, signBlock } from 'znn-typescript-sdk';

const block = AccountBlockTemplate.fromJson(JSON.parse(payload));
// Inspect block.toAddress, block.amount and block.data before signing.
const signature = signBlock(block, myKeyPair);

// Send just the signature back to the coordinator
const signaturePayload = signature.toString('base64');
```

**Coordinator: attach once `threshold` signatures are back:**

```javascript
import { attachMultisigAuth } from 'znn-typescript-sdk';

const signatures = collectedBase64Signatures.map(s => Buffer.from(s, 'base64'));

const block = attachMultisigAuth(prepared, signatures);
await zenon.ledger.publishRawTransaction(block);
```

**Important:**
- `signBlock` recomputes the hash of a block rebuilt from JSON and throws `HASH_MISMATCH` if its fields do not produce the hash it carries. A signer therefore never signs a hash other than the one of the block it inspected.
- Pass `attachMultisigAuth` exactly the active policy's `threshold` of signatures. The node rejects any other count with `MultisigThresholdMismatchException`, so for a 2-of-3 account send two signatures, not three.
- `attachMultisigAuth` checks that each signature is 64 bytes and that none repeats. It cannot check them against the signers, because the SDK does not know the policy. The node checks them when the block is published.
- `prepareUnsigned`, `signBlock` and `attachMultisigAuth` throw `ZnnAccountBlockException`, whose `code` and `stage` name the failure.

### Signature Collection Timing

Preparing and signing are separable: a prepared block can be circulated for signing over an extended period — realistically anywhere from hours up to about a week. Authorization is checked live, at momentum-inclusion time, against whichever policy is active then — not against a snapshot pinned at prepare or submit time.

If collection runs past the mempool's hygiene window, or a policy rotation invalidates the collected signatures before the block is included, the block is silently excluded from momentum production (and blocks any later blocks queued on the same account), with no node notification. A wallet must poll for confirmation (e.g. via `zenon.ledger.getAccountBlockByHash` or the account's height) and prepare the block again and re-collect signatures if it never lands.

---

## Error Handling

Embedded-contract and account-block validation errors raised by the node are mapped to typed exceptions so downstream apps can distinguish failure modes instead of parsing raw error strings:

```javascript
import {
  MultisigPolicyLockedException,
  MultisigThresholdMismatchException,
  MultisigSporkNotActivatedException,
  ZnnEmbeddedContractException,
} from 'znn-typescript-sdk';

try {
  await zenon.ledger.publishRawTransaction(block);
} catch (error) {
  if (error instanceof MultisigPolicyLockedException) {
    console.error('This account\'s policy is locked and cannot be changed.');
  } else if (error instanceof MultisigThresholdMismatchException) {
    console.error('The signature count does not match the policy threshold.');
  } else if (error instanceof MultisigSporkNotActivatedException) {
    console.error('Multisig support is not yet active on this network.');
  } else if (error instanceof ZnnEmbeddedContractException) {
    // Catch-all for any other typed embedded-contract error
    console.error(`${error.contract} error:`, error.message);
  } else {
    throw error;
  }
}
```

All typed exceptions extend `ZnnClientException`, so existing code that catches `ZnnClientException` continues to work unchanged.

---

## Next Steps

- **[Examples](./examples.md)** – Complete working examples
- **[API Overview](./api-overview.md)** – All API methods & Embedded Contract Calls
- **[Utilities](./utilities.md)** – Utilities and constants for common tasks
- **[Wallet Management](./wallet.md)** – Creating and managing wallets
- **[CLI Tool](./cli.md)** – Command-line interface
