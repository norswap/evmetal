import { CuttleEngine, type EngineOptions } from "#src/game/engine"
import type { Move, PlayerIndex, PrivateResult } from "#src/game/moves"
import { otherPlayer } from "#src/game/moves"
import type { Snapshot } from "#src/game/state"

// The seam between a `CuttleGame` and the authoritative engine. In real play the engine lives on a server
// and a Transport is a network client; here `LocalMatch` implements it in-process, which is where the
// "sending a move to the other player" is stubbed.

/** A message pushed to a player when the *other* player's move changes the game. */
export type Update = { move: Move; snapshot: Snapshot }

/** Unsubscribes a previously registered handler. */
export type Unsubscribe = () => void

/** What a `CuttleGame` needs from its connection to the authoritative game. */
export type Transport = {
    readonly player: PlayerIndex
    /** The player's current redacted view (used to seed the reactive state). */
    snapshot(): Snapshot
    /** Submit the local player's move; returns the resulting view plus any private results for them. */
    send(move: Move): { snapshot: Snapshot; results: PrivateResult[] }
    /** Register a handler fired when the opponent's move updates this player's view. */
    subscribe(handler: (update: Update) => void): Unsubscribe
}

/**
 * A fully in-process two-player match: one authoritative {@link CuttleEngine} with a {@link Transport} for
 * each side. When one side submits a move, the engine applies it and the opponent's transport is notified
 * synchronously — this direct call stands in for the network. Wrap {@link transports} in a `CuttleGame`
 * per side (see `createLocalGames`) to get the per-player clients.
 */
export class LocalMatch {
    private readonly engine: CuttleEngine
    private readonly handlers: [Set<(u: Update) => void>, Set<(u: Update) => void>] = [new Set(), new Set()]
    readonly transports: [Transport, Transport]

    constructor(opts: EngineOptions = {}) {
        this.engine = new CuttleEngine(opts)
        this.transports = [this.makeTransport(0), this.makeTransport(1)]
    }

    private makeTransport(player: PlayerIndex): Transport {
        return {
            player,
            snapshot: () => this.engine.snapshot(player),
            send: move => {
                const results = this.engine.apply(player, move)
                // Stubbed "send to the other player": deliver the public move + their redacted view.
                const opponent = otherPlayer(player)
                const update: Update = { move, snapshot: this.engine.snapshot(opponent) }
                for (const handler of this.handlers[opponent]) handler(update)
                return { snapshot: this.engine.snapshot(player), results }
            },
            subscribe: handler => {
                this.handlers[player].add(handler)
                return () => this.handlers[player].delete(handler)
            },
        }
    }
}
