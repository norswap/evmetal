import type { Bot } from "#src/bot/bot"
import type { CuttleGame } from "#src/game/game"
import type { CuttleState, Snapshot } from "#src/game/state"
import type { Unsubscribe } from "#src/game/transport"

// Wires a {@link Bot} to a live `CuttleGame`: whenever it becomes the bot's turn to act, the bot decides and
// the move is submitted after a short "thinking" delay. Deferring through a timer both looks human and, when
// two bots share one process, breaks the synchronous move→notify→move chain that would otherwise recurse.

/** Options for {@link attachBot}. */
export type AttachOptions = {
    /** Milliseconds to wait before each move (default 600). Set to 0 for as-fast-as-the-event-loop play. */
    thinkMs?: number
}

/**
 * Makes `bot` play `game`'s seat. Returns a detach function that stops it (any queued move is cancelled).
 * The bot acts on its opening turn, after each opponent move, and again after its own move when the turn
 * stays with it (e.g. a one-off it played resolves into a choice it must make).
 */
export function attachBot(game: CuttleGame, bot: Bot, opts: AttachOptions = {}): Unsubscribe {
    const thinkMs = opts.thinkMs ?? 600
    let detached = false
    let timer: ReturnType<typeof setTimeout> | null = null

    const ourTurn = () => !game.state.gameOver.get() && game.state.toAct.get() === game.player

    const schedule = () => {
        if (detached || timer !== null || !ourTurn()) return
        timer = setTimeout(step, thinkMs)
    }

    const step = () => {
        timer = null
        if (detached || !ourTurn()) return
        game.submitMove(bot.decide(readSnapshot(game.state)))
        schedule()
    }

    const off = game.onOpponentMove(schedule)
    schedule()

    return () => {
        detached = true
        off()
        if (timer !== null) clearTimeout(timer)
    }
}

/** Reconstructs a plain {@link Snapshot} from a reactive {@link CuttleState}, as a bot's `decide` expects. */
export function readSnapshot(state: CuttleState): Snapshot {
    return {
        you: state.you,
        turn: state.turn.get(),
        phase: state.phase.get(),
        toAct: state.toAct.get(),
        goalYou: state.goalYou.get(),
        goalOpp: state.goalOpp.get(),
        pointsYou: state.pointsYou.get(),
        pointsOpp: state.pointsOpp.get(),
        yourHand: state.yourHand.get(),
        oppHand: state.oppHand.get(),
        oppHandCount: state.oppHandCount.get(),
        yourPoints: state.yourPoints.get(),
        oppPoints: state.oppPoints.get(),
        yourPermanents: state.yourPermanents.get(),
        oppPermanents: state.oppPermanents.get(),
        scrap: state.scrap.get(),
        yourDeckCount: state.yourDeckCount.get(),
        oppDeckCount: state.oppDeckCount.get(),
        pending: state.pending.get(),
        frozenCard: state.frozenCard.get(),
        gameOver: state.gameOver.get(),
        winner: state.winner.get(),
    }
}
