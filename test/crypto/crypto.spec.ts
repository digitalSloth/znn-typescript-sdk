import { expect } from "chai";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Crypto } from "../../src/crypto/crypto.js";

const runFile = promisify(execFile);
const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

// Verdicts recorded from Go 1.24.1 crypto/ed25519.Verify; see the README
// next to the fixture. Expected values never come from this SDK.
const GO_VECTORS = JSON.parse(
    readFileSync(new URL("../fixtures/ed25519-go1.24.1/vectors.json", import.meta.url), "utf8")
);
const MAINNET = JSON.parse(
    readFileSync(new URL("../fixtures/mainnet-account-blocks.json", import.meta.url), "utf8")
);

const hex = (value: string) => Buffer.from(value, "hex");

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

        describe("parity with Go crypto/ed25519 (go1.24.1)", () => {
            it("should load the pinned fixture intact", () => {
                expect(GO_VECTORS.goVersion).to.equal("go1.24.1");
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
