import type { LedgerApi } from "../api/ledger.js";
import type { MomentumHeader } from "../model/nom/momentumHeader.js";
import type { Hash } from "../model/primitives/index.js";
import { BoundHeader, MomentumHeaderError, MomentumHeaderSource } from "./headers.js";
import {
    LightClientError,
    LightParams,
    TrustedSchedule,
    checkpoint,
    tickSlot,
    verifyFinal,
    verifySchedule,
} from "./light.js";

export interface LightNetwork {
    params: LightParams;
    /**
     * A recent version-3 momentum hash, or null until a release holds
     * one.
     */
    checkpoint: Hash | null;
}

export const LIGHT_NETWORKS: { readonly mainnet: LightNetwork } = {
    mainnet: {
        params: { chainIdentifier: 1, genesisUnix: 1637755200, blockTime: 10, nodeCount: 30 },
        checkpoint: null,
    },
};

/**
 * Proves momenta final from one trusted version-3 momentum hash, asking
 * any node for headers and schedules. The chain of trust advances one
 * election tick at a time: the anchor header commits to the schedule of
 * the next tick, and that tick's headers, signed by that schedule's
 * producers, commit to the one after.
 */
export class LightClient implements MomentumHeaderSource {
    private readonly schedules = new Map<number, TrustedSchedule>();
    private checkpointHeader: MomentumHeader | null = null;
    // The newest header whose nextScheduleHash is trusted.
    private anchor!: MomentumHeader;
    private nextTick = 0;
    // The trusted hash of nextTick's schedule.
    private pending: Hash | null = null;
    // init, trust and cross read and write anchor, pending, nextTick
    // and schedules across awaits; one task at a time keeps them
    // consistent.
    private queue: Promise<unknown> = Promise.resolve();

    constructor(
        private readonly ledger: LedgerApi,
        private readonly params: LightParams,
        private readonly checkpointHash: Hash
    ) {}

    /**
     * Uses the network's configured checkpoint unless one is given;
     * throws RangeError when neither exists.
     */
    static forNetwork(ledger: LedgerApi, network: keyof typeof LIGHT_NETWORKS, checkpointHash?: Hash): LightClient {
        const config = LIGHT_NETWORKS[network];
        const hash = checkpointHash ?? config.checkpoint;
        if (!hash) {
            throw new RangeError(`no checkpoint is configured for ${network}; pass one from your own node`);
        }
        return new LightClient(ledger, config.params, hash);
    }

    headerAt(height: number): Promise<BoundHeader> {
        return this.serialize(() => this.headerAtTask(height));
    }

    latest(): Promise<BoundHeader> {
        return this.serialize(() => this.latestTask());
    }

    private serialize<T>(task: () => Promise<T>): Promise<T> {
        const result = this.queue.then(task);
        this.queue = result.catch(() => undefined);
        return result;
    }

    private tickOf(h: MomentumHeader): number {
        return tickSlot(this.params, h.timestamp).tick;
    }

    private get window(): number {
        return 2 * this.params.nodeCount;
    }

    private async init(): Promise<MomentumHeader> {
        if (this.checkpointHeader) {
            return this.checkpointHeader;
        }
        const momentum = await this.ledger.getMomentumByHash(this.checkpointHash);
        if (!momentum) {
            throw new MomentumHeaderError("the node does not know the checkpoint momentum");
        }
        // An empty list passes undefined, which checkpoint refuses.
        const header = (await this.ledger.getMomentumHeaders(momentum.height, 1)).list[0];
        const { nextTick, next } = checkpoint(this.params, this.checkpointHash, header);
        this.checkpointHeader = header;
        this.anchor = header;
        this.nextTick = nextTick;
        this.pending = next;
        return header;
    }

    // Returns whether schedules holds tick after the call. tick is
    // nextTick.
    private async trust(tick: number): Promise<boolean> {
        if (this.schedules.has(tick)) {
            return true;
        }
        const served = await this.ledger.getProducerSchedule(this.anchor.hash);
        if (!served) {
            return false;
        }
        const trusted = verifySchedule(this.params, served, this.pending!);
        if (trusted.tick !== tick) {
            throw new LightClientError("ErrScheduleTick");
        }
        this.schedules.set(tick, trusted);
        return true;
    }

    // Moves the anchor to the first directly final header of tick. tick
    // is nextTick.
    private async cross(tick: number): Promise<void> {
        const served = (await this.ledger.getMomentumHeaders(this.anchor.height + 1, this.window)).list;
        const run: MomentumHeader[] = [];
        for (const h of served) {
            const t = this.tickOf(h);
            if (t < tick) continue;
            if (t > tick) break;
            run.push(h);
        }
        if (run.length === 0) {
            throw new LightClientError("ErrNotFinal");
        }
        const index = verifyFinal(this.params, new Map([[tick, this.schedules.get(tick)!]]), run);
        this.anchor = run[index];
        this.pending = run[index].nextScheduleHash;
        this.nextTick = tick + 1;
    }

    private async trustRequired(tick: number): Promise<void> {
        if (!(await this.trust(tick))) {
            throw new MomentumHeaderError(`no schedule served for tick ${tick}`);
        }
    }

    private async headerAtTask(height: number): Promise<BoundHeader> {
        const start = await this.init();
        if (height === start.height) {
            return { header: start, verified: true };
        }
        const run = (await this.ledger.getMomentumHeaders(height, this.window)).list;
        if (run.length === 0 || run[0].height !== height) {
            throw new LightClientError("ErrNotLinked");
        }
        const tick = this.tickOf(run[0]);
        if (tick <= this.tickOf(start)) {
            throw new LightClientError("ErrScheduleTick");
        }
        while (this.nextTick <= tick) {
            await this.trustRequired(this.nextTick);
            await this.cross(this.nextTick);
        }
        // The schedule of the next tick is optional: without it the
        // check stops at that tick's headers and can only refuse
        // finality.
        const after = new Map<number, TrustedSchedule>([[tick, this.schedules.get(tick)!]]);
        if (this.nextTick === tick + 1) {
            try {
                await this.trust(tick + 1);
            } catch {
                // left untrusted
            }
        }
        const next = this.schedules.get(tick + 1);
        if (next) {
            after.set(tick + 1, next);
        }
        verifyFinal(this.params, after, run);
        return { header: run[0], verified: true };
    }

    private async latestTask(): Promise<BoundHeader> {
        await this.init();
        const frontier = tickSlot(this.params, (await this.ledger.getFrontierMomentum()).timestamp).tick;
        while (this.nextTick <= frontier) {
            try {
                if (!(await this.trust(this.nextTick))) break;
            } catch {
                break;
            }
            try {
                await this.cross(this.nextTick);
            } catch (e) {
                if (e instanceof LightClientError && e.code === "ErrNotFinal") break;
                throw e;
            }
        }
        return { header: this.anchor, verified: true };
    }
}
