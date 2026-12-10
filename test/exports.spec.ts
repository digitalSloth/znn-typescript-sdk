import { expect } from "chai";
import * as sdk from "../src/index.js";
import { StatsApi } from "../src/api/stats.js";

describe("Package exports", () => {
    it("does not export ExtraData", () => {
        expect(sdk).to.not.have.property("ExtraData");
    });

    it("does not expose StatsApi.extraData", () => {
        expect(StatsApi.prototype).to.not.have.property("extraData");
    });

    it("exports the default websocket request timeout", () => {
        expect(sdk).to.have.property("DEFAULT_REQUEST_TIMEOUT", 30000);
    });

    it("exports the stats models that remain", () => {
        expect(sdk).to.have.property("SyncInfo");
        expect(sdk).to.have.property("NetworkInfo");
    });

    it("exports the account block hashing and external signing API", () => {
        for (const name of [
            "computeAccountBlockHash",
            "computeAccountBlockHashBytes",
            "AccountBlockPayerIdentity",
            "PreparedUnsignedAccountBlock",
            "verifyAccountBlockSignature",
            "attachAccountBlockSignature",
            "signBlock",
            "attachMultisigAuth",
            "ZnnAccountBlockException",
            "ZnnSDKException"
        ]) {
            expect(sdk, name).to.have.property(name);
        }
        expect(sdk.Zenon.prototype).to.have.property("prepareUnsigned");
        expect(new sdk.ZnnAccountBlockException("x", "HASH_MISMATCH", "attach")).to.be.instanceOf(sdk.ZnnSDKException);
    });

    it("keeps the account block internals out of the package root", () => {
        for (const name of [
            "prepareUnsigned",
            "getTxHash",
            "normalizeAccountBlockAmount",
            "checkAndSetFields",
            "setDifficulty",
            "cloneAccountBlockTemplate",
            "bytesEqual",
            "hasCore",
            "addressString",
            "createPreparedUnsignedAccountBlock"
        ]) {
            expect(sdk, name).to.not.have.property(name);
        }
    });
});
