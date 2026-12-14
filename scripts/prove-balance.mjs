// Standalone example: asks a node for a momentum header and a Merkle
// proof of an account's token balance, then verifies the proof against
// the header's StateRoot. The header's hash is recomputed from its
// fields, so the StateRoot is the one the node's momentum names. The
// script checks no producer signature and does not prove the momentum
// final: the node is trusted for which momentum is the chain's.
//
// Usage (builds dist first):
//   npm run prove-balance -- --address z1q... [--token zts1...] [--height N] [--url http://127.0.0.1:35997]
//
// --height 0 (default) uses the frontier momentum. --token defaults to ZNN.
import { parseArgs } from "node:util";
import {
    Address,
    TokenStandard,
    ZNN_ZTS,
    Zenon,
    state,
} from "../dist/index.js";

const fail = (message) => {
    console.error(`error: ${message}`);
    process.exit(1);
};

const { values } = parseArgs({
    options: {
        url: { type: "string", default: "http://127.0.0.1:35997" },
        address: { type: "string" },
        token: { type: "string", default: ZNN_ZTS.toString() },
        height: { type: "string", default: "0" },
    },
});

if (!values.address) fail("missing --address");
const height = Number(values.height);
if (!Number.isInteger(height) || height < 0) fail("bad --height");

const address = Address.parse(values.address);
const token = TokenStandard.parse(values.token);

const zenon = Zenon.getInstance();
await zenon.initialize(values.url);
try {
    // 1. Fetch the header of the momentum whose StateRoot the proof
    //    must reconstruct to.
    const frontier = height === 0 ? (await zenon.ledger.getFrontierMomentum()).height : height;
    const m = (await zenon.ledger.getMomentumHeaders(frontier, 1)).list[0];
    if (!m || m.height !== frontier) fail(`no momentum at height ${frontier}`);
    console.log(`momentum     height=${m.height} hash=${m.hash}`);
    if (m.version < 3 || m.stateRoot.getBytes().every((b) => b === 0)) {
        fail(`StateRoot is zero at height ${m.height}: the state-root spork is not active here`);
    }
    const stateRoot = m.stateRoot;
    console.log(`state root   ${stateRoot}`);

    // 2. The StateRoot is covered by the momentum hash: recompute it
    //    from the header's fields.
    //    A full light client would also prove the momentum final.
    if (!m.computeHash().getBytes().equals(m.hash.getBytes())) {
        fail("momentum hash does not match its header fields");
    }
    console.log("hash         recomputed from the header fields");

    // 3. Ask the node for the proof at this height.
    const key = state.balanceKey(address, token);
    const proof = await zenon.ledger.getProof(m.height, key);

    // 4. The proof must reconstruct to the header's StateRoot, not
    //    whatever the node claims.
    if (!proof.root.getBytes().equals(stateRoot.getBytes())) {
        fail(`served proof root ${proof.root} != StateRoot ${stateRoot}`);
    }

    // 5. Verify against the StateRoot without trusting the node.
    let balance = 0n;
    if (proof.value === null) {
        if (!state.verifyAbsence(stateRoot, key, proof.proof)) fail("absence proof failed");
        console.log("proof        absence proven against the StateRoot of the node's momentum (not proven final)");
    } else {
        if (!state.verifyProof(stateRoot, key, proof.value, proof.proof)) fail("inclusion proof failed");
        balance = BigInt(`0x${proof.value.toString("hex") || "0"}`);
        console.log("proof        inclusion proven against the StateRoot of the node's momentum (not proven final)");
    }

    console.log(`\n${address} holds ${balance} of ${token} at height ${m.height} (proven against the StateRoot ${stateRoot} of the node's momentum, not proven final)`);
    console.log("(amount is in the token's smallest unit: ZNN and QSR have 8 decimals)");
} finally {
    zenon.clearConnection();
}
