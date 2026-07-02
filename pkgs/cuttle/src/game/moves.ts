import type { Card, CardId } from "#src/game/card"

// The move vocabulary exchanged between the two players. It is deliberately small and card-agnostic: adding
// a new card introduces no new move kind. Every {@link Move} is "public" — safe to forward to the opponent
// verbatim. Secret information (a drawn card, a Prophecy's reveal) never rides in a Move; it reaches the
// acting player as a {@link PrivateResult} and via their own redacted snapshot.

/** Identifies a player. `0` is the player dealt 5 cards who moves first; `1` is the dealer (dealt 6). */
export type PlayerIndex = 0 | 1

/** Returns the other player's index. */
export function otherPlayer(player: PlayerIndex): PlayerIndex {
    return player === 0 ? 1 : 0
}

/** The ways a card can be played. `"effect"` covers one-offs, permanents and attachments alike. */
export type PlayAs = "points" | "scuttle" | "effect"

/**
 * A deliberate action. Automatic bookkeeping (dealing, the card a draw yields, advancing the turn) is not a
 * move. `play` covers every way of committing a card — including the forced play a Prophecy grants, where
 * the card must be one it revealed; `respond`/`decline` answer a one-off's counter window; `choose`
 * satisfies a follow-up choice (Exhume/Gaslight/Foresight).
 */
export type Move = DrawMove | PassMove | PlayMove | RespondMove | DeclineMove | ChooseMove

/** Draw the top card of the deck into hand. Illegal when the deck is empty or the hand already holds 8. */
export type DrawMove = { kind: "draw" }

/** Yield the turn without acting. Only legal when the deck is empty; three in a row ends the game in a draw. */
export type PassMove = { kind: "pass" }

/**
 * Commit a card from hand. `as: "points"` plays it for points; `as: "scuttle"` scraps `targets[0]` (an
 * opponent point card it beats); `as: "effect"` triggers its special play (one-off / permanent / attachment),
 * with `targets` supplying any cards that play requires.
 */
export type PlayMove = { kind: "play"; card: CardId; as: PlayAs; targets?: CardId[] }

/** Counter the pending one-off by playing a counter-capable card (a Dispel) during its window. */
export type RespondMove = { kind: "respond"; card: CardId }

/** Decline to counter the pending one-off, letting the counter chain resolve. */
export type DeclineMove = { kind: "decline" }

/** Supply the cards for an open follow-up choice (Exhume takes, Gaslight/Foresight discards). */
export type ChooseMove = { kind: "choose"; selection: CardId[] }

/** Private information handed only to the acting player, never broadcast to the opponent. */
export type PrivateResult = { type: "drew"; card: Card }
