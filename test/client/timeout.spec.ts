import { expect } from "chai";
import { requestTimeoutDelay } from "../../src/client/timeout.js";

describe("requestTimeoutDelay", () => {
    const cases: Array<[string, number, number]> = [
        ["keeps 0, which means no limit", 0, 0],
        ["keeps whole milliseconds", 1500, 1500],
        ["rounds a fraction up, so that 0.4 does not become no limit", 0.4, 1],
        ["keeps the longest delay a timer can hold", 2 ** 31 - 1, 2 ** 31 - 1],
        ["turns a longer delay into no limit", 2 ** 31, 0],
        ["turns Infinity into no limit", Infinity, 0]
    ];

    for (const [name, requestTimeout, delay] of cases) {
        it(name, () => {
            expect(requestTimeoutDelay(requestTimeout)).to.equal(delay);
        });
    }
});
