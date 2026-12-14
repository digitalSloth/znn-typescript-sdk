import type { LedgerApi } from "../api/ledger.js";
import type { MomentumHeader } from "../model/nom/momentumHeader.js";

/**
 * Thrown when a header is missing, below version 3 or does not hash to
 * its own hash.
 */
export class MomentumHeaderError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "MomentumHeaderError";
    }
}

export interface BoundHeader {
    header: MomentumHeader;
    /**
     * True only when the momentum was proven final from a trusted
     * checkpoint.
     */
    verified: boolean;
}

export interface MomentumHeaderSource {
    /** The header at height, its hash recomputed. */
    headerAt(height: number): Promise<BoundHeader>;
    /** The newest header the source binds. */
    latest(): Promise<BoundHeader>;
}

/**
 * Takes headers from the configured node and checks each against its
 * own hash. verified is always false: a node that serves a
 * self-consistent invented header passes.
 */
export class NodeHeaderSource implements MomentumHeaderSource {
    constructor(private readonly ledger: LedgerApi) {}

    async headerAt(height: number): Promise<BoundHeader> {
        const header = (await this.ledger.getMomentumHeaders(height, 1)).list[0];
        if (!header || header.height !== height) {
            throw new MomentumHeaderError(`no momentum header at height ${height}`);
        }
        if (header.version < 3) {
            throw new MomentumHeaderError(`momentum ${height} is version ${header.version} and carries no StateRoot`);
        }
        if (!header.computeHash().getBytes().equals(header.hash.getBytes())) {
            throw new MomentumHeaderError(`header ${height} does not hash to its hash`);
        }
        return { header, verified: false };
    }

    async latest(): Promise<BoundHeader> {
        return this.headerAt((await this.ledger.getFrontierMomentum()).height);
    }
}
