import { expect } from "chai";
import { schnorr } from "@noble/curves/secp256k1.js";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Crypto } from "../../src/crypto/crypto.js";

const runFile = promisify(execFile);
const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

// Verdicts recorded from Go 1.27.4 crypto/ed25519.Verify; see the README
// next to the fixture. Expected values never come from this SDK.
const GO_VECTORS = JSON.parse(
    readFileSync(new URL("../fixtures/ed25519-go1.27.4/vectors.json", import.meta.url), "utf8")
);
const MAINNET = JSON.parse(
    readFileSync(new URL("../fixtures/mainnet-account-blocks.json", import.meta.url), "utf8")
);

const hex = (value: string) => Buffer.from(value, "hex");
const scalar = (value: number) => {
    const bytes = Buffer.alloc(32);
    bytes[31] = value;
    return bytes;
};

// Inputs go-zenon rejects (ptlc_point_test.go): zero, the group order,
// and lengths other than 32 bytes.
const invalidKeys: [string, Buffer][] = [
    ["a zero scalar", Buffer.alloc(32)],
    ["a scalar equal to the group order",
        hex("fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141")],
    ["a 31-byte key", Buffer.alloc(31, 0x01)],
    ["a 33-byte key", Buffer.alloc(33, 0x01)]
];

describe("Crypto", () => {
    describe("deriveKey", () => {
        const seed = Buffer.from(Crypto.randomBytes(64)).toString("hex");

        it("should throw for a non-hardened derivation path", () => {
            expect(() => Crypto.deriveKey("m/44'/73404'/0", seed)).to.throw("Invalid derivation path");
        });

        it("should not throw for a fully hardened derivation path", () => {
            expect(() => Crypto.deriveKey("m/44'/73404'/0'", seed)).to.not.throw();
        });

        it("should throw for an empty seed", () => {
            expect(() => Crypto.deriveKey("m/0'", "")).to.throw("Invalid seed");
        });

        it("should throw for a seed shorter than 16 bytes", () => {
            expect(() => Crypto.deriveKey("m/0'", "00".repeat(15))).to.throw("Invalid seed");
        });

        it("should accept a 16-byte seed", () => {
            expect(() => Crypto.deriveKey("m/0'", "00".repeat(16))).to.not.throw();
        });
    });

    describe("sign", () => {
        // RFC 8032 section 7.1, TEST 1 and TEST 2.
        const vectors = [
            {
                name: "TEST 1 (empty message)",
                secretKey: "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60",
                publicKey: "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
                message: Buffer.alloc(0),
                signature:
                    "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b",
            },
            {
                name: "TEST 2 (one byte message)",
                secretKey: "4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb",
                publicKey: "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c",
                message: Buffer.from("72", "hex"),
                signature:
                    "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00",
            },
        ];

        for (const v of vectors) {
            it(`should derive the RFC 8032 public key for ${v.name}`, () => {
                const secretKey = Buffer.from(v.secretKey, "hex");
                expect(Crypto.getPublicKey(secretKey).toString("hex")).to.equal(v.publicKey);
            });

            it(`should produce the RFC 8032 signature for ${v.name}`, () => {
                const secretKey = Buffer.from(v.secretKey, "hex");
                expect(Crypto.sign(v.message, secretKey).toString("hex")).to.equal(v.signature);
            });
        }
    });

    describe("schnorr", () => {
        // BIP-340 test-vectors.csv rows 0-3, as recorded in btcec
        // v2.2.0 schnorr/signature_test.go (bip340TestVectors, the
        // entries after the RFC6979 one), the verifier go-zenon uses.
        const vectors = [
            {
                name: "row 0",
                secretKey: "0000000000000000000000000000000000000000000000000000000000000003",
                publicKey: "f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9",
                auxRand: "0000000000000000000000000000000000000000000000000000000000000000",
                message: "0000000000000000000000000000000000000000000000000000000000000000",
                signature:
                    "e907831f80848d1069a5371b402410364bdf1c5f8307b0084c55f1ce2dca821525f66a4a85ea8b71e482a74f382d2ce5ebeee8fdb2172f477df4900d310536c0",
            },
            {
                name: "row 1",
                secretKey: "b7e151628aed2a6abf7158809cf4f3c762e7160f38b4da56a784d9045190cfef",
                publicKey: "dff1d77f2a671c5f36183726db2341be58feae1da2deced843240f7b502ba659",
                auxRand: "0000000000000000000000000000000000000000000000000000000000000001",
                message: "243f6a8885a308d313198a2e03707344a4093822299f31d0082efa98ec4e6c89",
                signature:
                    "6896bd60eeae296db48a229ff71dfe071bde413e6d43f917dc8dcf8c78de33418906d11ac976abccb20b091292bff4ea897efcb639ea871cfa95f6de339e4b0a",
            },
            {
                name: "row 2",
                secretKey: "c90fdaa22168c234c4c6628b80dc1cd129024e088a67cc74020bbea63b14e5c9",
                publicKey: "dd308afec5777e13121fa72b9cc1b7cc0139715309b086c960e18fd969774eb8",
                auxRand: "c87aa53824b4d7ae2eb035a2b5bbbccc080e76cdc6d1692c4b0b62d798e6d906",
                message: "7e2d58d8b3bcdf1abadec7829054f90dda9805aab56c77333024b9d0a508b75c",
                signature:
                    "5831aaeed7b44bb74e5eab94ba9d4294c49bcf2a60728d8b4c200f50dd313c1bab745879a5ad954a72c45a91c3a51d3c7adea98d82f8481e0e1e03674a6f3fb7",
            },
            {
                name: "row 3",
                secretKey: "0b432b2677937381aef05bb02a66ecd012773062cf3fa2549e44f58ed2401710",
                publicKey: "25d1dff95105f5253c4022f628a996ad3a0d95fbf21d468a1b33f8c160d8f517",
                auxRand: "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
                message: "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
                signature:
                    "7eb0509757e246f19449885651611cb965ecc1a187dd51b64fda1edc9637d5ec97582b9cb13db3933705b32ba982af5af25fd78881ebb32771fc5922efc66ea3",
            },
        ];

        for (const v of vectors) {
            it(`derives the x-only public key for ${v.name}`, () => {
                expect(Crypto.schnorrPublicKey(hex(v.secretKey)).toString("hex")).to.equal(v.publicKey);
            });

            it(`signs ${v.name} to the recorded signature`, () => {
                const signature = Crypto.schnorrSign(hex(v.message), hex(v.secretKey), hex(v.auxRand));
                expect(signature.toString("hex")).to.equal(v.signature);
            });
        }

        it("signs with random aux data to a verifying 64-byte signature", () => {
            const secretKey = hex(vectors[2].secretKey);
            const message = hex(vectors[2].message);
            const signature = Crypto.schnorrSign(message, secretKey);

            expect(signature.length).to.equal(64);
            expect(schnorr.verify(signature, message, Crypto.schnorrPublicKey(secretKey))).to.equal(true);
        });

        it("does not verify under another message", () => {
            const secretKey = hex(vectors[2].secretKey);
            const signature = Crypto.schnorrSign(hex(vectors[2].message), secretKey);

            expect(schnorr.verify(signature, hex(vectors[3].message), Crypto.schnorrPublicKey(secretKey)))
                .to.equal(false);
        });

        for (const [name, key] of invalidKeys) {
            it(`rejects ${name} for schnorrPublicKey and schnorrSign`, () => {
                expect(() => Crypto.schnorrPublicKey(key)).to.throw();
                expect(() => Crypto.schnorrSign(Buffer.alloc(32), key)).to.throw();
            });
        }
    });

    describe("secp256k1CompressedPoint", () => {
        it("returns the generator for scalar 1", () => {
            expect(Crypto.secp256k1CompressedPoint(scalar(1)).toString("hex"))
                .to.equal("0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798");
        });

        it("returns 3G for scalar 3", () => {
            expect(Crypto.secp256k1CompressedPoint(scalar(3)).toString("hex"))
                .to.equal("02f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9");
        });

        for (const k of [1, 3]) {
            it(`has the x-only public key of scalar ${k} as its x coordinate`, () => {
                expect(Crypto.secp256k1CompressedPoint(scalar(k)).subarray(1).toString("hex"))
                    .to.equal(Crypto.schnorrPublicKey(scalar(k)).toString("hex"));
            });
        }

        for (const [name, key] of invalidKeys) {
            it(`rejects ${name}`, () => {
                expect(() => Crypto.secp256k1CompressedPoint(key)).to.throw();
            });
        }
    });

    describe("sha3_256", () => {
        it("should return the FIPS SHA3-256 digest, not Keccak-256", () => {
            expect(Crypto.sha3_256(new Uint8Array(0)))
                .to.equal("0xa7ffc6f8bf1ed76651c14756a061d662f580ff4de43b49fa82d80a4b80f8434a");
        });

        it("should return the FIPS SHA3-256 digest of abc", () => {
            expect(Crypto.sha3_256(Buffer.from("abc")))
                .to.equal("0x3a985da74fe225b2045c172d6bd390bd855f086e3e9d525b46bfe24511431532");
        });

        it("should not expose keccak256", () => {
            expect(Crypto).to.not.have.property("keccak256");
        });
    });

    describe("verify", () => {
        const privateKey = Crypto.deriveKey("m/44'/73404'/0'", "00".repeat(32));
        const publicKey = Crypto.getPublicKey(privateKey);
        const message = Buffer.from("zenon account block hash");
        const signature = Crypto.sign(message, privateKey);

        it("should accept a signature produced by Crypto.sign", () => {
            expect(Crypto.verify(signature, message, publicKey)).to.equal(true);
        });

        it("should reject a tampered message", () => {
            expect(Crypto.verify(signature, Buffer.from("zenon account block hasH"), publicKey)).to.equal(false);
        });

        it("should reject the wrong public key", () => {
            const otherKey = Crypto.getPublicKey(Crypto.deriveKey("m/44'/73404'/1'", "00".repeat(32)));
            expect(Crypto.verify(signature, message, otherKey)).to.equal(false);
        });

        it("should return false rather than throw for malformed lengths", () => {
            expect(Crypto.verify(signature.subarray(0, 63), message, publicKey)).to.equal(false);
            expect(Crypto.verify(signature, message, publicKey.subarray(0, 31))).to.equal(false);
            expect(Crypto.verify(new Uint8Array(0), message, new Uint8Array(0))).to.equal(false);
        });

        it("should return false rather than throw for inputs that are not byte arrays", () => {
            const notBytes = [null, undefined, new Array(64).fill(0), "00".repeat(64)] as unknown as Uint8Array[];
            for (const value of notBytes) {
                expect(Crypto.verify(value, message, publicKey)).to.equal(false);
                expect(Crypto.verify(signature, value, publicKey)).to.equal(false);
                expect(Crypto.verify(signature, message, value)).to.equal(false);
            }
        });

        it("should return false for a public key that is not a curve point", () => {
            const offCurve = Buffer.alloc(32);
            offCurve[0] = 2; // y = 2 has no matching x on edwards25519
            expect(Crypto.verify(signature, message, offCurve)).to.equal(false);
        });

        it("should verify the signatures of mainnet account blocks over their hash", () => {
            for (const block of MAINNET.blocks) {
                const sig = Buffer.from(block.signature, "base64");
                const key = Buffer.from(block.publicKey, "base64");
                expect(Crypto.verify(sig, hex(block.hash), key), block.hash).to.equal(true);
            }
        });

        it("should work as the first Crypto call in a fresh process", async () => {
            const script = [
                "import { Crypto } from './src/crypto/crypto.ts';",
                `const sig = Buffer.from('${signature.toString("hex")}', 'hex');`,
                `const key = Buffer.from('${publicKey.toString("hex")}', 'hex');`,
                `process.stdout.write(String(Crypto.verify(sig, Buffer.from('${message.toString("hex")}', 'hex'), key)));`
            ].join("\n");
            const { stdout } = await runFile(
                process.execPath,
                ["--import", "tsx", "--input-type=module", "-e", script],
                { cwd: REPO_ROOT }
            );
            expect(stdout.trim()).to.equal("true");
        });

        describe("parity with Go crypto/ed25519 (go1.27.4)", () => {
            it("should load the pinned fixture intact", () => {
                expect(GO_VECTORS.goVersion).to.equal("go1.27.4");
                expect(GO_VECTORS.ed25519vectors).to.have.length(768);
                expect(GO_VECTORS.ed25519vectors.filter((v: { goVerify: boolean }) => v.goVerify)).to.have.length(198);
                expect(GO_VECTORS.signInput).to.have.length(128);
            });

            it("should match Go on every ed25519vectors edge case", () => {
                const mismatches = GO_VECTORS.ed25519vectors
                    .filter((v: { publicKey: string; signature: string; message: string; goVerify: boolean }) =>
                        Crypto.verify(hex(v.signature), Buffer.from(v.message, "utf8"), hex(v.publicKey)) !== v.goVerify)
                    .map((v: { id: number; flags: string[] }) => `${v.id} [${v.flags.join(",")}]`);
                expect(mismatches).to.deep.equal([]);
            });

            it("should match Go on every sign.input vector", () => {
                const mismatches = GO_VECTORS.signInput
                    .filter((v: { publicKey: string; signature: string; messageHex: string; goVerify: boolean }) =>
                        Crypto.verify(hex(v.signature), hex(v.messageHex), hex(v.publicKey)) !== v.goVerify)
                    .map((v: { id: string }) => v.id);
                expect(mismatches).to.deep.equal([]);
            });

            it("should reject the S >= L malleability case as Go does", () => {
                const v = GO_VECTORS.malleability;
                expect(v.goVerify).to.equal(false);
                expect(Crypto.verify(hex(v.signature), hex(v.messageHex), hex(v.publicKey))).to.equal(false);
            });
        });
    });
});
