import { sha3_256 } from "@noble/hashes/sha3";
import { arrayify, BytesLike, concat } from "../utilities/bytes.js";
import { Hash } from "../model/primitives/hash.js";

/** The DomainRecord fields the derived stfSpecHash covers. */
export interface StfSpecFields {
    runtimeKind: number;
    genesisStateRoot: Hash;
    runtimeConfig: BytesLike;
    domainClass: number;
    inputSource: number;
    execProfile: number;
    foreignProfile: number;
    profileConfig: BytesLike;
    chainBinding: BytesLike;
}

export interface SettlementChallengeParams {
    RegisterDomain: StfSpecFields & {
        domainId: number;
        minExecutors: number;
        withdrawalDelay: bigint;
        runtimeUpgradeDelay: bigint;
    };
    SetDomainConfig: {
        domainId: number;
        withdrawalDelay: bigint;
        runtimeUpgradeDelay: bigint;
    };
    SetAssetConfig: {
        domainId: number;
        assetId: Hash;
        maxBatchWithdrawal: bigint;
    };
    SetApprovedDAModes: {
        domainId: number;
        modes: BytesLike;
    };
    InitiateEscapeHatch: {
        domainId: number;
    };
    SetPeripheryConfig: {
        znnPerByteOfPayload: bigint;
        znnPerByteOfState: bigint;
        fallbackDelay: bigint;
    };
}

export type SettlementChallengeMethod = keyof SettlementChallengeParams;

function u8(value: number): Uint8Array {
    return Uint8Array.of(value);
}

function u32(value: number): Uint8Array {
    const out = new Uint8Array(4);
    new DataView(out.buffer).setUint32(0, value, false);
    return out;
}

function u64(value: bigint): Uint8Array {
    const out = new Uint8Array(8);
    new DataView(out.buffer).setBigUint64(0, value, false);
    return out;
}

// 32-byte big-endian, matching go-zenon `common.BigIntToBytes`.
function u256(value: bigint): Uint8Array {
    const out = new Uint8Array(32);
    const view = new DataView(out.buffer);
    for (let i = 0; i < 4; i++) {
        view.setBigUint64(24 - i * 8, (value >> BigInt(64 * i)) & 0xffffffffffffffffn, false);
    }
    return out;
}

/**
 * The stfSpecHash Settlement derives for a domain, mirroring go-zenon
 * DomainRecord.ComputeStfSpecHash.
 */
export function computeStfSpecHash(fields: StfSpecFields): Hash {
    const runtimeConfig = arrayify(fields.runtimeConfig);
    const profileConfig = arrayify(fields.profileConfig);
    const chainBinding = arrayify(fields.chainBinding);
    const preimage = concat([
        u8(fields.runtimeKind),
        fields.genesisStateRoot.getBytes(),
        u32(runtimeConfig.length),
        runtimeConfig,
        u8(fields.domainClass),
        u8(fields.inputSource),
        u8(fields.execProfile),
        u8(fields.foreignProfile),
        u32(profileConfig.length),
        profileConfig,
        u32(chainBinding.length),
        chainBinding,
    ]);
    return new Hash(Buffer.from(sha3_256(preimage)));
}

/**
 * The `paramsHash` Settlement records for a time-challenged administrator
 * call, mirroring the per-method hash in go-zenon
 * `vm/embedded/implementation/settlement.go`.
 */
export function settlementParamsHash<M extends SettlementChallengeMethod>(
    method: M,
    params: SettlementChallengeParams[M]
): Hash {
    const parts = paramsPreimage(method, params as SettlementChallengeParams[SettlementChallengeMethod]);
    return new Hash(Buffer.from(sha3_256(concat(parts))));
}

function paramsPreimage(
    method: SettlementChallengeMethod,
    params: SettlementChallengeParams[SettlementChallengeMethod]
): Uint8Array[] {
    switch (method) {
        case "RegisterDomain": {
            const p = params as SettlementChallengeParams["RegisterDomain"];
            return [
                u32(p.domainId),
                computeStfSpecHash(p).getBytes(),
                u8(p.minExecutors),
                u64(p.withdrawalDelay),
                u64(p.runtimeUpgradeDelay),
            ];
        }
        case "SetDomainConfig": {
            const p = params as SettlementChallengeParams["SetDomainConfig"];
            return [u32(p.domainId), u64(p.withdrawalDelay), u64(p.runtimeUpgradeDelay)];
        }
        case "SetAssetConfig": {
            const p = params as SettlementChallengeParams["SetAssetConfig"];
            return [u32(p.domainId), p.assetId.getBytes(), u256(p.maxBatchWithdrawal)];
        }
        case "SetApprovedDAModes": {
            const p = params as SettlementChallengeParams["SetApprovedDAModes"];
            return [u32(p.domainId), arrayify(p.modes)];
        }
        case "InitiateEscapeHatch": {
            const p = params as SettlementChallengeParams["InitiateEscapeHatch"];
            return [u32(p.domainId)];
        }
        case "SetPeripheryConfig": {
            const p = params as SettlementChallengeParams["SetPeripheryConfig"];
            return [u256(p.znnPerByteOfPayload), u256(p.znnPerByteOfState), u64(p.fallbackDelay)];
        }
    }
}

/**
 * The time-challenge storage key Settlement scopes a pending call under,
 * for example `SetDomainConfig/3`.
 */
export function settlementChallengeKey<M extends SettlementChallengeMethod>(
    method: M,
    params: SettlementChallengeParams[M]
): string {
    switch (method) {
        case "RegisterDomain":
        case "SetDomainConfig":
        case "SetApprovedDAModes": {
            const p = params as { domainId: number };
            return `${method}/${p.domainId}`;
        }
        case "SetAssetConfig": {
            const p = params as SettlementChallengeParams["SetAssetConfig"];
            return `${method}/${p.domainId}/${p.assetId.toString()}`;
        }
        case "InitiateEscapeHatch":
        case "SetPeripheryConfig":
            return method;
    }
}
