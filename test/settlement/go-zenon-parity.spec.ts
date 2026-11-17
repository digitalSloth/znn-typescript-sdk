import { expect } from "chai";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Address, Hash } from "../../src/model/primitives/index.js";
import {
    SettlementKeys,
    SettlementCommitmentError,
    decodeBatchCommitment,
    decodeRuntimeConfig,
    encodeRuntimeConfig,
} from "../../src/settlement/index.js";

// These tests read go-zenon's own test vectors and prefix table from its
// source tree, so byte parity is checked against the Go definitions and
// not against copies. They skip when the tree is absent. Set
// GO_ZENON_DIR to point at a checkout.
const goDir = process.env.GO_ZENON_DIR
    ?? join(process.cwd(), "..", "go-zenon");
const embedded = join(goDir, "vm", "embedded");
const implTest = join(embedded, "implementation", "settlement_test.go");
const definitionSource = join(embedded, "definition", "settlement.go");
const present = existsSync(implTest) && existsSync(definitionSource);

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

// Evaluates a Go string expression made of "literal", strings.Repeat("x", n),
// known identifiers and `+`, with trailing comments.
const evalGoString = (expr: string, known: Record<string, string>): string => {
    const code = expr.split("\n").map((l) => l.replace(/\/\/.*$/, "")).join("\n");
    const token = /"([0-9a-fA-F]*)"|strings\.Repeat\(\s*"([0-9a-fA-F]*)"\s*,\s*(\d+)\s*\)|([A-Za-z_]\w*)/g;
    let out = "";
    let consumed = 0;
    for (const m of code.matchAll(token)) {
        if (m[1] !== undefined) out += m[1];
        else if (m[2] !== undefined) out += m[2].repeat(Number(m[3]));
        else {
            if (!(m[4] in known)) throw new Error(`unknown Go identifier ${m[4]}`);
            out += known[m[4]];
        }
        consumed++;
    }
    if (consumed === 0) throw new Error("empty Go expression");
    return out;
};

// The source of `name = <expr>` up to the first blank line.
const goConstExpr = (source: string, name: string): string => {
    const m = new RegExp(`(?:const|var)\\s+${name}\\s*=\\s*([\\s\\S]*?)\\n\\s*\\n`).exec(source);
    if (!m) throw new Error(`${name} not found in go-zenon source`);
    return m[1];
};

describe("go-zenon runtimeConfig fixture", () => {
    const fixture = JSON.parse(
        readFileSync(new URL("../fixtures/settlement-go.json", import.meta.url), "utf8")
    );
    const registerDomain = fixture.calls.find((c: { method: string }) => c.method === "RegisterDomain");

    it("carries a runtimeConfig that decodes and re-encodes to the same bytes", () => {
        const configHex = "0001" + "00002000" + "0000000005f5e100" + "00001000" + "00008000" + "00004000"
            + "0040" + "00000400" + "04" + "0020" + "00040000" + "00";
        expect(registerDomain.data).to.contain(configHex);
        const decoded = decodeRuntimeConfig(Buffer.from(configHex, "hex"));
        expect(hex(encodeRuntimeConfig(decoded))).to.equal(configHex);
    });
});

describe("go-zenon parity (read from the go-zenon source tree)", function () {
    before(function () {
        if (!present) this.skip();
    });

    describe("commitment v2 vector", () => {
        const source = () => readFileSync(implTest, "utf8");
        const goHex = (name: string, known: Record<string, string> = {}) =>
            evalGoString(goConstExpr(source(), name), known);

        it("decodes go-zenon's conformanceCommitmentV2Hex to its documented values", () => {
            const flow = goHex("conformanceAssetFlowHex");
            const vector = Buffer.from(goHex("conformanceCommitmentV2Hex", { conformanceAssetFlowHex: flow }), "hex");
            expect(vector).to.have.length(455);
            const c = decodeBatchCommitment(vector);
            expect(c.batchId).to.equal(100n);
            expect(c.submittedAtHeight).to.equal(12345n);
            expect(c.feeTotal).to.equal(300n);
            expect(c.assetFlowSummary).to.have.length(2);
            expect(hex(c.executorId.getBytes())).to.equal("eeee" + "00".repeat(18));
        });

        it("rejects go-zenon's Phase 1 commitment vector", () => {
            const phase1 = Buffer.from(goHex("phase1CommitmentHex"), "hex");
            expect(() => decodeBatchCommitment(phase1)).to.throw(SettlementCommitmentError);
        });
    });

    describe("storage prefix table", () => {
        const table = (): Map<string, number> => {
            const rows = new Map<string, number>();
            const re = /^\s*(\w+)\s*=\s*\[\]byte\{0x([0-9A-Fa-f]{2})\}/gm;
            for (const m of readFileSync(definitionSource, "utf8").matchAll(re)) {
                rows.set(m[1], parseInt(m[2], 16));
            }
            return rows;
        };
        const h = Hash.parse("aa".repeat(32));
        const a = Address.fromCore(Buffer.concat([Buffer.of(0), Buffer.alloc(19, 0x72)]));
        const first = (k: Uint8Array) => k[0];
        const sdk: Record<string, number> = {
            domainRecordPrefix: first(SettlementKeys.domainRecord(1)),
            batchEntryPrefix: first(SettlementKeys.batchEntry(1, 1n)),
            inputSequenceCursorPrefix: first(SettlementKeys.inputSequenceCursor(1)),
            receivedInputCounterKey: first(SettlementKeys.receivedInputCounter()),
            rotationChangedHeightKey: first(SettlementKeys.rotationChangedHeight()),
            cumulativeDepositTotalPrefix: first(SettlementKeys.cumulativeDepositTotal(1, h)),
            conservationCountersPrefix: first(SettlementKeys.conservationCounters(1, h)),
            releaseQueueEntryPrefix: first(SettlementKeys.releaseQueueEntry(1, 1n)),
            releaseQueueMetaPrefix: first(SettlementKeys.releaseQueueMeta(1)),
            chunkedInputRecordPrefix: first(SettlementKeys.chunkedInputRecord(1, a, h)),
            processedOutboxPrefix: first(SettlementKeys.processedOutbox(h)),
            executorSetMemberPrefix: first(SettlementKeys.executorSetMember("p")),
            peripheryConfigKey: first(SettlementKeys.peripheryConfig()),
            assetRegistryPrefix: first(SettlementKeys.assetRegistry(1, h)),
            messageStatePrefix: first(SettlementKeys.messageState(h)),
            validityKeyRegistryPrefix: first(SettlementKeys.validityKeyRegistry(h)),
            globalPauseStateKey: first(SettlementKeys.globalPauseState()),
            domainPauseStatePrefix: first(SettlementKeys.domainPauseState(1)),
            escapeHatchPrefix: first(SettlementKeys.escapeHatch(1)),
            domainConfigPrefix: first(SettlementKeys.domainConfig(1)),
            assetConfigPrefix: first(SettlementKeys.assetConfig(1, h)),
            approvedDAModeSetPrefix: first(SettlementKeys.approvedDAModeSet(1)),
            domainCounterKey: first(SettlementKeys.domainCounter()),
            pendingFeePrefix: first(SettlementKeys.pendingFee(1n, "p")),
            feeEpochPrefix: first(SettlementKeys.feeEpoch(1n)),
            feeCountersKey: first(SettlementKeys.feeCounters()),
            chunkedInputChunkPrefix: first(SettlementKeys.chunkedInputChunk(1, a, h, 1n, 1)),
            chunkedInputStartQueueEntryPrefix: first(SettlementKeys.chunkedInputStartQueueEntry(1n)),
            chunkedInputStartQueueMetaKey: first(SettlementKeys.chunkedInputStartQueueMeta()),
            domainInputCounterPrefix: first(SettlementKeys.domainInputCounter(1)),
            domainInputOrdinalPrefix: first(SettlementKeys.domainInputOrdinal(1, 1n)),
            releaseRateLimitPrefix: first(SettlementKeys.releaseRateLimit(1)),
            batchWithdrawalTotalPrefix: first(SettlementKeys.batchWithdrawalTotal(1, 1n, h)),
            inputChainHeadPrefix: first(SettlementKeys.inputChainHead(1)),
        };

        it("gives every go-zenon prefix the same byte in SettlementKeys", () => {
            expect(table().size).to.equal(Object.keys(sdk).length);
            for (const [name, prefix] of table()) {
                expect(sdk[name], name).to.equal(prefix);
            }
        });

        it("has no SettlementKeys entry outside go-zenon's prefix table", () => {
            const goNames = new Set(table().keys());
            for (const name of Object.keys(sdk)) {
                expect(goNames.has(name), name).to.equal(true);
            }
        });
    });
});
