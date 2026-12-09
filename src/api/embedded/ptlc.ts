import { Buffer } from "buffer";
import { Api } from "../base.js";
import { Address, Hash, TokenStandard, PTLC_ADDRESS, ZNN_ZTS } from "../../model/primitives/index.js";
import { PtlcInfo, PtlcReclaimLock } from "../../model/embedded/ptlc.js";
import { AccountBlockTemplate } from "../../model/nom/accountBlock.js";
import { Ptlc as PtlcContract } from "../../embedded/index.js";
import { Crypto } from "../../crypto/crypto.js";
import { KeyPair } from "../../wallet/keyPair.js";
import { stringToBytes } from "../../utilities/bignumber.js";
import { PTLC_POINT_TYPE_BIP340, PTLC_POINT_TYPE_ED25519 } from "./constants.js";

const UNLOCK_MESSAGE_DOMAIN = "zenon-ptlc-unlock:v1";
const RECLAIM_MESSAGE_DOMAIN = "zenon-ptlc-reclaim:v1";

function checkUint(value: number, name: string): void {
    if (!Number.isSafeInteger(value) || value < 0) {
        throw new Error(`${name} must be a non-negative safe integer`);
    }
}

function checkPointType(value: number, name: string): void {
    if (!Number.isInteger(value) || value < 0 || value > 255) {
        throw new Error(`${name} must be an integer from 0 to 255`);
    }
}

export class PtlcApi extends Api {

    //
    // RPC

    async getById(id: Hash): Promise<PtlcInfo> {
        const response = await this.client.sendRequest("embedded.ptlc.getById", [
            id.toString()
        ]);
        return PtlcInfo.fromJson(response!);
    }

    async getReclaimLockById(id: Hash): Promise<PtlcReclaimLock> {
        const response = await this.client.sendRequest("embedded.ptlc.getReclaimLockById", [
            id.toString()
        ]);
        return PtlcReclaimLock.fromJson(response!);
    }

    //
    // Contract methods

    // Pass EMPTY_ADDRESS as destination to let any payable address
    // unlock. For PTLC_POINT_TYPE_ED25519 the pointLock is the 32-byte
    // Ed25519 public key, keyPair.getPublicKey().
    create(
        token: TokenStandard,
        amount: bigint,
        expirationTime: number,
        pointType: number,
        pointLock: Uint8Array,
        destination: Address
    ): AccountBlockTemplate {
        return AccountBlockTemplate.callContract(
            PTLC_ADDRESS,
            token,
            amount,
            PtlcContract.abi.encodeFunctionData("Create", [
                expirationTime,
                pointType,
                pointLock,
                destination.toString()
            ])
        );
    }

    // For PTLC_POINT_TYPE_ED25519, reclaimPointLock is the 32-byte
    // public key of the key pair later passed to signReclaim.
    //
    // Reclaim lock entries cannot be reclaimed with reclaim(): the
    // contract refuses it. Only the creator can reclaim, with
    // reclaimWithSignature, and only once the entry has expired. The
    // creator must hold a valid reclaim signature before relying on the
    // lock, or the funds cannot be reclaimed.
    createWithReclaimLock(
        token: TokenStandard,
        amount: bigint,
        expirationTime: number,
        pointType: number,
        pointLock: Uint8Array,
        destination: Address,
        reclaimPointType: number,
        reclaimPointLock: Uint8Array
    ): AccountBlockTemplate {
        return AccountBlockTemplate.callContract(
            PTLC_ADDRESS,
            token,
            amount,
            PtlcContract.abi.encodeFunctionData("CreateWithReclaimLock", [
                expirationTime,
                pointType,
                pointLock,
                destination.toString(),
                reclaimPointType,
                reclaimPointLock
            ])
        );
    }

    reclaim(id: Hash): AccountBlockTemplate {
        return AccountBlockTemplate.callContract(
            PTLC_ADDRESS,
            ZNN_ZTS,
            0n,
            PtlcContract.abi.encodeFunctionData("Reclaim", [
                id.getBytes()
            ])
        );
    }

    reclaimWithSignature(id: Hash, signature: Uint8Array): AccountBlockTemplate {
        return AccountBlockTemplate.callContract(
            PTLC_ADDRESS,
            ZNN_ZTS,
            0n,
            PtlcContract.abi.encodeFunctionData("ReclaimWithSignature", [
                id.getBytes(),
                signature
            ])
        );
    }

    unlock(id: Hash, signature: Uint8Array): AccountBlockTemplate {
        return AccountBlockTemplate.callContract(
            PTLC_ADDRESS,
            ZNN_ZTS,
            0n,
            PtlcContract.abi.encodeFunctionData("Unlock", [
                id.getBytes(),
                signature
            ])
        );
    }

    proxyUnlock(id: Hash, destination: Address, signature: Uint8Array): AccountBlockTemplate {
        return AccountBlockTemplate.callContract(
            PTLC_ADDRESS,
            ZNN_ZTS,
            0n,
            PtlcContract.abi.encodeFunctionData("ProxyUnlock", [
                id.getBytes(),
                destination.toString(),
                signature
            ])
        );
    }

    //
    // Messages

    // The 32 bytes a witness signature covers for unlock and
    // proxyUnlock. chainIdentifier is Zenon.getChainIdentifier().
    unlockMessage(
        chainIdentifier: number,
        pointType: number,
        id: Hash,
        destination: Address
    ): Buffer {
        checkUint(chainIdentifier, "chainIdentifier");
        checkPointType(pointType, "pointType");
        return Buffer.from(Crypto.digest(Buffer.concat([
            Buffer.from(UNLOCK_MESSAGE_DOMAIN, "utf8"),
            stringToBytes(String(chainIdentifier), 8),
            PTLC_ADDRESS.getBytes(),
            Buffer.from([pointType]),
            id.getBytes(),
            destination.getBytes()
        ])));
    }

    // The 32 bytes a witness signature covers for
    // reclaimWithSignature. The message binds the entry terms, not
    // info.id, so one signature is valid for every entry with identical
    // terms. Use a fresh reclaim key for every swap.
    reclaimMessage(
        chainIdentifier: number,
        reclaimPointType: number,
        info: PtlcInfo
    ): Buffer {
        checkUint(chainIdentifier, "chainIdentifier");
        checkPointType(reclaimPointType, "reclaimPointType");
        checkUint(info.expirationTime, "expirationTime");
        return Buffer.from(Crypto.digest(Buffer.concat([
            Buffer.from(RECLAIM_MESSAGE_DOMAIN, "utf8"),
            stringToBytes(String(chainIdentifier), 8),
            PTLC_ADDRESS.getBytes(),
            Buffer.from([reclaimPointType]),
            info.timeLocked.getBytes(),
            info.destination.getBytes(),
            info.tokenStandard.getBytes(),
            stringToBytes(info.amount.toString(), 32),
            stringToBytes(String(info.expirationTime), 8),
            Buffer.from([info.pointType]),
            info.pointLock
        ])));
    }

    //
    // Point locks

    // Point lock for PTLC_POINT_TYPE_BIP340: the 32-byte x-only public
    // key of secretKey. Also valid as a reclaim lock.
    bip340PointLock(secretKey: Uint8Array): Buffer {
        return Crypto.schnorrPublicKey(secretKey);
    }

    // Point lock for PTLC_POINT_TYPE_SECP256K1_POINT: the 33-byte
    // compressed point of scalar. The unlock witness is the scalar
    // itself, which is revealed on chain. Entries of this type need a
    // fixed destination; the contract refuses this type as a reclaim
    // lock.
    secp256k1PointLock(scalar: Uint8Array): Buffer {
        return Crypto.secp256k1CompressedPoint(scalar);
    }

    //
    // Ed25519 signing

    // Signs the unlock message for an entry whose point type is
    // PTLC_POINT_TYPE_ED25519. The entry pointLock must be
    // keyPair.getPublicKey().
    signUnlock(
        keyPair: KeyPair,
        chainIdentifier: number,
        id: Hash,
        destination: Address
    ): Buffer {
        return keyPair.sign(
            this.unlockMessage(chainIdentifier, PTLC_POINT_TYPE_ED25519, id, destination)
        );
    }

    // Signs the reclaim message with an Ed25519 reclaim lock. The
    // reclaim point lock must be keyPair.getPublicKey(). The signature
    // is valid for every entry with identical terms, so use a fresh
    // reclaim key for every swap.
    signReclaim(
        keyPair: KeyPair,
        chainIdentifier: number,
        info: PtlcInfo
    ): Buffer {
        return keyPair.sign(
            this.reclaimMessage(chainIdentifier, PTLC_POINT_TYPE_ED25519, info)
        );
    }

    //
    // BIP-340 signing

    // Signs the unlock message for an entry whose point type is
    // PTLC_POINT_TYPE_BIP340. The entry pointLock must be
    // bip340PointLock(secretKey).
    signUnlockBip340(
        secretKey: Uint8Array,
        chainIdentifier: number,
        id: Hash,
        destination: Address
    ): Buffer {
        return Crypto.schnorrSign(
            this.unlockMessage(chainIdentifier, PTLC_POINT_TYPE_BIP340, id, destination),
            secretKey
        );
    }

    // Signs the reclaim message under a BIP-340 reclaim lock. The
    // reclaim point lock must be bip340PointLock(secretKey). The
    // message binds the entry terms, not the id: use a fresh reclaim
    // key for every swap.
    signReclaimBip340(
        secretKey: Uint8Array,
        chainIdentifier: number,
        info: PtlcInfo
    ): Buffer {
        return Crypto.schnorrSign(
            this.reclaimMessage(chainIdentifier, PTLC_POINT_TYPE_BIP340, info),
            secretKey
        );
    }
}
