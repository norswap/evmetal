import type { Card, CardId } from "#src/game/card"

// The move vocabulary exchanged between the two players. Every {@link Move} is "public": it carries no
// hidden information and is safe to forward verbatim to the opponent. Information that must stay secret
// (the identity of a drawn card, the two cards a Seven reveals) never travels in a Move — it is delivered
// privately to the acting player as a {@link PrivateResult}.

/** Identifies a player. `0` is the player dealt 5 cards who moves first; `1` is the dealer (dealt 6). */
export type PlayerIndex = 0 | 1

/** Returns the other player's index. */
export function otherPlayer(player: PlayerIndex): PlayerIndex {
    return player === 0 ? 1 : 0
}

/**
 * A deliberate action a player submits. Automatic bookkeeping (dealing, the card produced by a draw,
 * advancing the turn) is not a move. Some plays open a follow-up step resolved by a dedicated move:
 * a Four by {@link ResolveFourMove}, a Five by {@link ResolveFiveMove}, a Seven by {@link ResolveSevenMove}.
 */
export type Move =
    | DrawMove
    | PassMove
    | PointsMove
    | ScuttleMove
    | OneOffMove
    | PermanentMove
    | JackMove
    | CounterMove
    | DeclineCounterMove
    | ResolveThreeMove
    | ResolveFourMove
    | ResolveFiveMove
    | ResolveSevenMove

/** Draw the top card of the deck into hand. Illegal when the deck is empty or the hand already holds 8. */
export type DrawMove = { type: "draw" }

/** Yield the turn without acting. Only legal when the deck is empty; three in a row ends the game in a draw. */
export type PassMove = { type: "pass" }

/** Play a numeral card (rank 1-10) from hand onto your own side as a point card. */
export type PointsMove = { type: "points"; card: CardId }

/** Scuttle: scrap `target` (an opponent point card) with `card` from hand, which must beat it. */
export type ScuttleMove = { type: "scuttle"; card: CardId; target: CardId }

/**
 * Play a one-off effect (Ace, 2, 3, 4, 5, 6, 7 or 9). The card is scrapped after resolution.
 * `target` is required only for a 2 (an opponent permanent or Jack to scrap) and a 9 (an opponent card on
 * the field to bounce). A 3 is *not* targeted — its scrap-pile pick is made after the counter window, via
 * {@link ResolveThreeMove} — and the remaining one-offs take no target.
 */
export type OneOffMove = { type: "oneOff"; card: CardId; target?: CardId }

/** Play a permanent effect card (Glasses Eight, Queen or King) onto your own side. */
export type PermanentMove = { type: "permanent"; card: CardId }

/** Play a Jack onto `target` (an opponent point card), stealing control of it. */
export type JackMove = { type: "jack"; card: CardId; target: CardId }

/** Counter the pending one-off with a 2 from hand, during the counter window. */
export type CounterMove = { type: "counter"; card: CardId }

/** Decline to counter the pending one-off, letting the counter chain resolve. */
export type DeclineCounterMove = { type: "declineCounter" }

/** Resolve a Three: take one chosen card from the scrap pile into your hand. */
export type ResolveThreeMove = { type: "resolveThree"; card: CardId }

/** Resolve a Four: the targeted player discards exactly two of their cards (or all, if they hold fewer). */
export type ResolveFourMove = { type: "resolveFour"; cards: CardId[] }

/** Resolve a Five: discard one card (omitted only when the hand is empty), then draw three. */
export type ResolveFiveMove = { type: "resolveFive"; discard?: CardId }

/**
 * Resolve a Seven: play one of the two revealed cards immediately, in any legal way. `as` mirrors the
 * corresponding {@link Move} variants (points, scuttle, one-off, permanent, jack); the unchosen card
 * returns to the top of the deck.
 */
export type ResolveSevenMove = {
    type: "resolveSeven"
    play: PointsMove | ScuttleMove | OneOffMove | PermanentMove | JackMove
}

/** Private information handed only to the acting player, never broadcast to the opponent. */
export type PrivateResult = { type: "drew"; card: Card } | { type: "sevenReveal"; cards: Card[] }
