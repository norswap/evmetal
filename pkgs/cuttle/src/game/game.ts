import type { Move, PlayerIndex, PrivateResult } from "#src/game/moves"
import { CuttleState } from "#src/game/state"
import type { Transport, Unsubscribe } from "#src/game/transport"
import { LocalMatch } from "#src/game/transport"

/** Fired when the opponent's move arrives, after {@link CuttleGame.state} has been refreshed. */
export type OpponentMoveListener = (move: Move) => void

/**
 * The player-facing game interface. Each instance is one player's client: it holds a bundle of reactive fields ({@link
 * state}) tracking that player's view, submits the local player's moves, and lets you listen for the (non-local)
 * opponent's moves. It carries no rules of its own — the authoritative engine, reached through the {@link Transport},
 * validates and resolves everything.
 */
export class CuttleGame {
    /** Reactive view of the game from this player's perspective. Subscribe to individual fields. */
    readonly state: CuttleState
    readonly player: PlayerIndex
    private readonly listeners = new Set<OpponentMoveListener>()

    constructor(private readonly transport: Transport) {
        this.player = transport.player
        this.state = new CuttleState(transport.snapshot())
        transport.subscribe(({ move, snapshot }) => {
            this.state.update(snapshot)
            for (const listener of this.listeners) listener(move)
        })
    }

    /**
     * Submits the local player's move: the engine validates and applies it, this player's reactive
     * {@link state} is refreshed, and the move is sent to the opponent. Returns any private results for
     * this player (a drawn card, the two cards a Seven revealed) — the same information is also reflected
     * in {@link state}. Throws if the move is illegal or it is not this player's turn to act.
     */
    submitMove(move: Move): PrivateResult[] {
        const { snapshot, results } = this.transport.send(move)
        this.state.update(snapshot)
        return results
    }

    /** Registers a listener for the opponent's moves; returns a function that removes it. */
    onOpponentMove(listener: OpponentMoveListener): Unsubscribe {
        this.listeners.add(listener)
        return () => this.listeners.delete(listener)
    }
}

/**
 * Creates a self-contained two-player match backed by one authoritative engine, returning a
 * {@link CuttleGame} for each player. Networking is stubbed: a move submitted on one game is delivered to
 * the other in-process. Pass a fixed `deck` (or `random`) for deterministic games.
 */
export function createLocalGames(opts: ConstructorParameters<typeof LocalMatch>[0] = {}): [CuttleGame, CuttleGame] {
    const match = new LocalMatch(opts)
    return [new CuttleGame(match.transports[0]), new CuttleGame(match.transports[1])]
}
