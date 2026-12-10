import { expect } from "chai";
import { dirname, resolve } from "path";
import { fileURLToPath } from "url";
import { findCycle } from "./importGraph.js";

// Bundlers that split code into chunks can place the modules of an
// import cycle in different chunks, which breaks execution order.
describe("Import graph", () => {
    const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../src");

    it("has no value-import cycles in src", () => {
        const cycle = findCycle(resolve(srcRoot, "index.ts"))
            ?.map((file) => file.slice(srcRoot.length + 1));
        expect(cycle, cycle?.join(" -> ")).to.equal(undefined);
    });
});
