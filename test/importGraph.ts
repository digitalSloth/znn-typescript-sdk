import { readFileSync } from "fs";
import { dirname, resolve } from "path";

// Lists the relative value imports and re-exports of a source file,
// skipping `import type` and `export type`.
const valueImports = (file: string): string[] => {
    const source = readFileSync(file, "utf8");
    const pattern = /^(?:import|export)\s+(?!type\b)[^;]*?from\s+"(\.[^"]+)"/gms;
    return [...source.matchAll(pattern)]
        .map((match) => resolve(dirname(file), match[1].replace(/\.js$/, ".ts")));
};

export const reachable = (entry: string): Set<string> => {
    const seen = new Set<string>();
    const visit = (file: string) => {
        if (seen.has(file)) return;
        seen.add(file);
        valueImports(file).forEach(visit);
    };
    visit(entry);
    return seen;
};

// Returns the first value-import cycle reachable from entry, as a list
// of files that starts and ends with the same file, or undefined.
export const findCycle = (entry: string): string[] | undefined => {
    const done = new Set<string>();
    const stack: string[] = [];
    const visit = (file: string): string[] | undefined => {
        const index = stack.indexOf(file);
        if (index !== -1) return [...stack.slice(index), file];
        if (done.has(file)) return undefined;
        stack.push(file);
        for (const target of valueImports(file)) {
            const cycle = visit(target);
            if (cycle) return cycle;
        }
        stack.pop();
        done.add(file);
        return undefined;
    };
    return visit(entry);
};
