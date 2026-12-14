import { expect } from "chai";
import { Settlement } from "../../src/embedded/settlement.js";

describe("Settlement ABI", () => {
    const signatures = new Map(Settlement.getFunctions().map((f) => [f.name, f.signature]));

    it("declares the chunked input, executor and periphery config methods", () => {
        expect(signatures.get("ChunkedInputStart")).to.be.a("string");
        expect(signatures.get("ChunkedInputChunk")).to.be.a("string");
        expect(signatures.get("ChunkedInputFinalize")).to.be.a("string");
        expect(signatures.get("RegisterExecutor")).to.equal("RegisterExecutor(address)");
        expect(signatures.get("SetPeripheryConfig")).to.equal("SetPeripheryConfig(uint256,uint256,uint64)");
    });

    it("declares RegisterDomain with runtimeConfig and genesisStateRoot and no stfSpecHash", () => {
        expect(signatures.get("RegisterDomain")).to.equal(
            "RegisterDomain(uint32,uint8,uint8,hash,bytes,uint8,uint8,uint8,bytes,bytes,uint8,uint8,uint8,uint64,uint64)"
        );
        const register = Settlement.abi.fragments.find((f) => f.type === "function" && (f as any).name === "RegisterDomain") as any;
        const names: string[] = register.inputs.map((i: any) => i.name);
        expect(names).to.include.members(["runtimeConfig", "genesisStateRoot"]);
        expect(names).to.not.include("stfSpecHash");
    });

    it("declares exactly the go-zenon Settlement methods", () => {
        // go-zenon vm/embedded/definition/settlement.go,
        // jsonSettlement.
        expect([...signatures.keys()].sort()).to.deep.equal([
            "BuyStorage", "CallL2", "ChunkedInputChunk", "ChunkedInputFinalize", "ChunkedInputStart",
            "CollectReward", "Deposit", "Pause", "RegisterDomain", "RegisterExecutor", "RelayMessage",
            "ReleaseWithdrawals", "SetApprovedDAModes", "SetAssetConfig", "SetDomainConfig",
            "SetPeripheryConfig", "SubmitBatch", "Update",
        ]);
    });

    it("declares no deploy, upgrade, ownership or verifying key methods", () => {
        for (const name of signatures.keys()) {
            expect(name).to.not.match(/^(DeployContract|UpgradeContract|TransferContractOwnership|RegisterVerifyingKey)/);
        }
    });
});
