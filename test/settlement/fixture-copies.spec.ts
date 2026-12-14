import { expect } from "chai";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// SHA-256 of each go-zenon fixture copied into test/fixtures, with the
// go-zenon test that wrote or recorded it and the commit it came from.
// A regenerated or re-recorded fixture needs its digest updated here.
const COPIES: Record<string, string> = {
    // rpc_ledger_test.go GetAccountBlocksByHeight(User1, 2, 1),
    // recorded at 1622f433.
    "go-account-block-rpc.json": "01560d45b2ad7effc3fd769231183970e0f819c0569e405ef40679a1a81f6100",
    // definition TestDumpSettlementSdkFixture, 1622f433.
    "settlement-go.json": "243b65729ac324aa4e67814277b3840d801d0578a832370030c858885f85b12e",
    // rpc/api/embedded TestDumpSettlementSdkRpcFixture, 1622f433.
    "settlement-rpc-go.json": "fe1ca94e97fb65eca25743e5d20e7fc5848aae6db914203cf0893733aa92a0f5",
    // definition TestDumpSettlementSdkStateFixture, 1622f433.
    "settlement-state-go.json": "4e982f49cd76d5b04046d470b578f641071a7fb844cdc094c3e8c342619bb748",
    // implementation TestDumpSettlementSdkWithdrawalFixture,
    // 1622f433.
    "settlement-withdrawal-go.json": "ddda04c39658c295f58c1bf62c4ca6ec51079c24cfb7b18ce8c375a1c6c89a95",
};

describe("settlement fixture copies", () => {
    for (const [name, digest] of Object.entries(COPIES)) {
        it(`${name} is the pinned go-zenon copy`, () => {
            const source = readFileSync(new URL(`../fixtures/${name}`, import.meta.url));
            expect(createHash("sha256").update(source).digest("hex")).to.equal(digest);
        });
    }
});
