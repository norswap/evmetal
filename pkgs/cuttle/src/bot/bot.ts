import type { Move } from "#src/game/moves"
import type { Snapshot } from "#src/game/state"

// The bot module is a self-contained, strictly-fair opponent: every bot decides purely from the redacted
// {@link Snapshot} a real player would see, so it can never peek at hidden state. A bot is just a `decide`
// function; `attachBot` (see driver.ts) wires one to a live `CuttleGame`, but the engine and its views are
// left untouched — the only new capability the bots need, enumerating legal moves, lives here (legal.ts).

/** A player controlled by code. `decide` picks one legal move from what this player can currently see. */
export interface Bot {
    readonly name: string
    /**
     * Chooses a move given only `view`, the deciding player's redacted snapshot. The returned move is legal
     * in `view`'s current phase (`view.toAct` is this bot). Deterministic when the bot is given a seeded RNG.
     */
    decide(view: Snapshot): Move
}

/** Knobs shared by the bundled bots. */
export type BotOptions = {
    /** RNG for tie-breaks / random choices, so games are reproducible. Defaults to `Math.random`. */
    random?: () => number
    /**
     * The engine's equal-value scuttle rule; must match the `CuttleEngine` the bot plays against (both
     * default to `true`) so the bot's scuttle enumeration agrees with what the engine will accept.
     */
    equalRankScuttle?: boolean
    /** Driver-only: milliseconds the {@link attachBot} driver waits before each move, to feel human. */
    thinkMs?: number
}

/** A {@link BotOptions} with every field filled in from its default. */
export type ResolvedBotOptions = Required<BotOptions>

/** Fills in defaults for the optional {@link BotOptions} fields. */
export function resolveOptions(opts: BotOptions = {}): ResolvedBotOptions {
    return {
        random: opts.random ?? Math.random,
        equalRankScuttle: opts.equalRankScuttle ?? true,
        thinkMs: opts.thinkMs ?? 600,
    }
}
