import { type Bot, type BotOptions, resolveOptions } from "#src/bot/bot"
import { legalMoves } from "#src/bot/legal"
import type { Move } from "#src/game/moves"
import type { Snapshot } from "#src/game/state"

// Picks a uniformly-random legal move. Useful as a sparring baseline and, in tests, as a fuzzer: if a game
// driven entirely by random legal moves ever makes `engine.apply` throw, `legalMoves` over-generated.

/** Creates a {@link Bot} that plays a random legal move each turn. `equalRankScuttle` must match the engine. */
export function createRandomBot(opts: BotOptions = {}): Bot {
    const { random, equalRankScuttle } = resolveOptions(opts)

    const decide = (view: Snapshot): Move => {
        const moves = legalMoves(view, { equalRankScuttle })
        if (moves.length === 0) throw new Error(`no legal move in phase ${view.phase}`)
        return moves[Math.floor(random() * moves.length)]
    }

    return { name: "random", decide }
}
