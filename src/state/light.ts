import { Buffer } from "buffer";
import { sha3_256 } from "@noble/hashes/sha3";
import { concat } from "../utilities/bytes.js";
import { Crypto } from "../crypto/crypto.js";
import { Address, Hash } from "../model/primitives/index.js";
import type { AccountBlock } from "../model/nom/accountBlock.js";
import type { AccountHeader } from "../model/nom/accountHeader.js";
import type { MomentumHeader } from "../model/nom/momentumHeader.js";
import { SmtProofError, verifyAbsence, verifyProof } from "./smt.js";

// A port of go-zenon's light package: verification of momentum headers,
// finality, account blocks and state values for a client that trusts
// one version-3 momentum hash and no node. Every function is pure.
//
// Finality. With d distinct addresses in the committed schedule of tick
// T, the quorum is q = floor(2d/3) + 1. A momentum N of tick T is
// directly final when N and its descendants within tick T carry
// signatures from at least q distinct producers of that schedule. A
// momentum is final when it or any descendant is directly final.
// Signatures from later ticks never count toward an earlier tick.

export interface LightParams {
    chainIdentifier: number;
    genesisUnix: number;
    blockTime: number;
    nodeCount: number;
}

export type LightErrorCode =
    | "ErrScheduleSize" | "ErrScheduleHash" | "ErrScheduleTick" | "ErrHeaderHash" | "ErrVersion"
    | "ErrChainIdentifier" | "ErrSlotTimestamp" | "ErrSignature" | "ErrNotScheduled" | "ErrNotLinked"
    | "ErrScheduleDisagree" | "ErrNotFinal" | "ErrContentHash" | "ErrBlockHash" | "ErrNotInContent"
    | "ErrStateProof";

/**
 * Thrown by every check of this module; code is go-zenon's sentinel
 * name.
 */
export class LightClientError extends Error {
    constructor(readonly code: LightErrorCode, message?: string) {
        super(message ?? code);
        this.name = "LightClientError";
    }
}

export interface ScheduleInput {
    tick: number;
    producers: Address[];
}

const BUILD = Symbol("TrustedSchedule");

/**
 * A schedule checked against a trusted hash. Only verifySchedule builds
 * one.
 */
export class TrustedSchedule {
    readonly tick: number;
    readonly hash: Hash;
    private readonly list: Address[];

    constructor(token: symbol, tick: number, hash: Hash, producers: Address[]) {
        if (token !== BUILD) {
            throw new TypeError("a TrustedSchedule is built by verifySchedule only");
        }
        this.tick = tick;
        this.hash = hash;
        this.list = [...producers];
    }

    /** A copy of the producers in slot order. */
    producers(): Address[] {
        return [...this.list];
    }
}

const u64 = (value: number): Uint8Array => {
    const out = new Uint8Array(8);
    new DataView(out.buffer).setBigUint64(0, BigInt(value), false);
    return out;
};

/**
 * The tick and slot of a momentum timestamp; ErrSlotTimestamp before
 * genesis or off a slot start.
 */
export function tickSlot(p: LightParams, timestamp: number): { tick: number; slot: number } {
    if (timestamp < p.genesisUnix || (timestamp - p.genesisUnix) % p.blockTime !== 0) {
        throw new LightClientError("ErrSlotTimestamp");
    }
    const elapsed = timestamp - p.genesisUnix;
    const tickLength = p.blockTime * p.nodeCount;
    return { tick: Math.floor(elapsed / tickLength), slot: Math.floor((elapsed % tickLength) / p.blockTime) };
}

/**
 * SHA3-256(u64 BE tick ‖ the 20 raw bytes of each producer in slot
 * order).
 */
export function scheduleHash(s: ScheduleInput): Hash {
    return new Hash(Buffer.from(sha3_256(concat([u64(s.tick), ...s.producers.map((a) => a.getBytes())]))));
}

/**
 * The distinct addresses of a schedule and the quorum floor(2 *
 * distinct / 3) + 1.
 */
export function quorum(producers: Address[]): { distinct: number; quorum: number } {
    if (producers === null || producers === undefined) {
        return { distinct: 0, quorum: 1 };
    }
    const distinct = new Set(producers.map((a) => a.toString())).size;
    return { distinct, quorum: Math.floor((2 * distinct) / 3) + 1 };
}

/** Checks that s holds nodeCount producers and hashes to want. */
export function verifySchedule(p: LightParams, s: ScheduleInput, want: Hash): TrustedSchedule {
    if (s === null || s === undefined || !Array.isArray(s.producers) || s.producers.length !== p.nodeCount) {
        throw new LightClientError("ErrScheduleSize");
    }
    if (!scheduleHash(s).getBytes().equals(want.getBytes())) {
        throw new LightClientError("ErrScheduleHash");
    }
    return new TrustedSchedule(BUILD, s.tick, want, s.producers);
}

function checkHeaderFields(p: LightParams, h: MomentumHeader): { tick: number; slot: number } {
    if (h.version < 3) throw new LightClientError("ErrVersion");
    if (h.chainIdentifier !== p.chainIdentifier) throw new LightClientError("ErrChainIdentifier");
    return tickSlot(p, h.timestamp);
}

/**
 * Checks that h is a valid header of the tick s covers: version, chain
 * identifier, slot timestamp, tick, hash, signature and the slot's
 * scheduled producer.
 */
export function verifyHeader(p: LightParams, s: TrustedSchedule, h: MomentumHeader): void {
    if (s === null || s === undefined) throw new LightClientError("ErrScheduleTick");
    if (h === null || h === undefined) throw new LightClientError("ErrHeaderHash");
    const { tick, slot } = checkHeaderFields(p, h);
    if (tick !== s.tick) throw new LightClientError("ErrScheduleTick");
    if (!h.computeHash().getBytes().equals(h.hash.getBytes())) throw new LightClientError("ErrHeaderHash");
    if (h.publicKey.length !== 32 || !Crypto.verify(h.signature, h.hash.getBytes(), h.publicKey)) {
        throw new LightClientError("ErrSignature");
    }
    const producer = s.producers()[slot];
    if (!producer || !Address.fromPublicKey(h.publicKey).getBytes().equals(producer.getBytes())) {
        throw new LightClientError("ErrNotScheduled");
    }
}

/**
 * Checks a header against a trusted momentum hash and returns the tick
 * after the header's and the schedule hash the header commits to for
 * it. The hash is trusted, so the signature is not checked.
 */
export function checkpoint(p: LightParams, trusted: Hash, h: MomentumHeader): { nextTick: number; next: Hash } {
    if (h === null || h === undefined) throw new LightClientError("ErrHeaderHash");
    const { tick } = checkHeaderFields(p, h);
    if (!h.hash.getBytes().equals(trusted.getBytes()) || !h.computeHash().getBytes().equals(trusted.getBytes())) {
        throw new LightClientError("ErrHeaderHash");
    }
    return { nextTick: tick + 1, next: h.nextScheduleHash };
}

/**
 * Checks that run[0] is final under the trusted schedules, keyed by
 * tick, and returns the index of the first directly final header. The
 * run must be linked. Checking stops at the first header whose tick has
 * no schedule: later headers are neither checked nor counted.
 */
export function verifyFinal(p: LightParams, schedules: Map<number, TrustedSchedule>, run: MomentumHeader[]): number {
    if (!run || run.length === 0) throw new LightClientError("ErrNotFinal");
    for (const [tick, s] of schedules) {
        if (s === null || s === undefined || s.tick !== tick) throw new LightClientError("ErrScheduleTick");
    }

    const ticks: number[] = [];
    // The next-schedule hash each checked tick states.
    const stamps = new Map<number, Hash>();
    for (let i = 0; i < run.length; i++) {
        const h = run[i];
        if (h === null || h === undefined) throw new LightClientError("ErrNotLinked");
        const { tick } = tickSlot(p, h.timestamp);
        const s = schedules.get(tick);
        if (!s) break;
        if (i > 0) {
            const prev = run[i - 1];
            if (
                !h.previousHash.getBytes().equals(prev.hash.getBytes()) ||
                h.height !== prev.height + 1 ||
                h.timestamp <= prev.timestamp
            ) {
                throw new LightClientError("ErrNotLinked");
            }
        }
        verifyHeader(p, s, h);
        const stamp = stamps.get(tick);
        if (stamp && !stamp.getBytes().equals(h.nextScheduleHash.getBytes())) {
            throw new LightClientError("ErrScheduleDisagree");
        }
        stamps.set(tick, h.nextScheduleHash);
        const next = schedules.get(tick + 1);
        if (next && !next.hash.getBytes().equals(h.nextScheduleHash.getBytes())) {
            throw new LightClientError("ErrScheduleDisagree");
        }
        ticks.push(tick);
    }

    const quorums = new Map<number, number>();
    for (let i = 0; i < ticks.length; i++) {
        const tick = ticks[i];
        let q = quorums.get(tick);
        if (q === undefined) {
            q = quorum(schedules.get(tick)!.producers()).quorum;
            quorums.set(tick, q);
        }
        const signers = new Set<string>();
        for (let j = i; j < ticks.length && ticks[j] === tick; j++) {
            signers.add(Address.fromPublicKey(run[j].publicKey).toString());
            if (signers.size >= q) return i;
        }
    }
    throw new LightClientError("ErrNotFinal");
}

// The minimal big-endian bytes of the absolute value, left-padded to 32
// and never truncated, as go-zenon common.BigIntToBytes.
function amountBytes(amount: bigint): Uint8Array {
    let hex = (amount < 0n ? -amount : amount).toString(16);
    if (hex.length % 2 === 1) hex = `0${hex}`;
    const raw = amount === 0n ? Buffer.alloc(0) : Buffer.from(hex, "hex");
    return Buffer.concat([Buffer.alloc(Math.max(0, 32 - raw.length)), raw]);
}

const nonceBytes = (nonce: string): Uint8Array => {
    const hex = nonce.length % 2 === 1 ? `0${nonce}` : nonce;
    const raw = Buffer.from(hex, "hex");
    return Buffer.concat([Buffer.alloc(Math.max(0, 8 - raw.length)), raw]);
};

function accountBlockHash(b: AccountBlock): Hash {
    const descendants = sha3_256(concat(b.descendantBlocks.map((d) => d.hash.getBytes())));
    const parts: Uint8Array[] = [
        u64(b.version),
        u64(b.chainIdentifier),
        u64(b.blockType),
        b.previousHash.getBytes(),
        u64(b.height),
        b.momentumAcknowledged.hash.getBytes(),
        u64(b.momentumAcknowledged.height),
        b.address.getBytes(),
        b.toAddress.getBytes(),
        amountBytes(BigInt(b.amount.toString())),
        b.tokenStandard.getBytes(),
        b.fromBlockHash.getBytes(),
        descendants,
        sha3_256(b.data),
        u64(b.fusedPlasma),
        u64(b.difficulty),
        nonceBytes(b.nonce),
    ];
    return new Hash(Buffer.from(sha3_256(concat(parts))));
}

// Checks every descendant first, then the block: its hash and a
// non-negative amount, since the hash covers the absolute value only.
function checkBlock(b: AccountBlock | null | undefined): void {
    if (b === null || b === undefined) throw new LightClientError("ErrBlockHash");
    for (const d of b.descendantBlocks) {
        checkBlock(d);
    }
    if (!accountBlockHash(b).getBytes().equals(b.hash.getBytes())) throw new LightClientError("ErrBlockHash");
    if (BigInt(b.amount.toString()) < 0n) throw new LightClientError("ErrBlockHash");
}

/**
 * Checks that content is the list h commits to, and that block, with
 * its descendants, is intact and listed in it. h is trusted as given.
 */
export function verifyAccountBlock(
    h: MomentumHeader,
    content: (AccountHeader | null)[],
    block: AccountBlock | null
): void {
    if (h === null || h === undefined) throw new LightClientError("ErrHeaderHash");
    const list = content ?? [];
    for (const e of list) {
        if (e === null || e === undefined) throw new LightClientError("ErrContentHash");
    }
    const bytes = concat(list.map((e) => concat([e!.address.getBytes(), u64(e!.height), e!.hash.getBytes()])));
    if (!Buffer.from(sha3_256(bytes)).equals(h.contentHash.getBytes())) {
        throw new LightClientError("ErrContentHash");
    }
    checkBlock(block);
    const listed = list.some(
        (e) =>
            e!.address.getBytes().equals(block!.address.getBytes()) &&
            e!.hash.getBytes().equals(block!.hash.getBytes()) &&
            e!.height === block!.height
    );
    if (!listed) throw new LightClientError("ErrNotInContent");
}

/**
 * Checks a state proof against h's StateRoot: that key holds value, or
 * that key is absent when value is null. h is trusted as given.
 */
export function verifyState(h: MomentumHeader, key: Uint8Array, value: Uint8Array | null, proof: Uint8Array): void {
    if (h === null || h === undefined) throw new LightClientError("ErrHeaderHash");
    if (h.version < 3) throw new LightClientError("ErrVersion");
    let ok: boolean;
    try {
        ok =
            value === null || value === undefined
                ? verifyAbsence(h.stateRoot, key, proof)
                : verifyProof(h.stateRoot, key, value, proof);
    } catch (e) {
        if (e instanceof SmtProofError) throw new LightClientError("ErrStateProof");
        throw e;
    }
    if (!ok) throw new LightClientError("ErrStateProof");
}
