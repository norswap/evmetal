import type { Card } from "#src/game/card"
import type { PlayerIndex } from "#src/game/moves"

// The card-effect framework. A card's behaviour is described entirely by data (an {@link EffectDef}) plus a
// `resolve` function that drives the game through a small, stable facade ({@link EffectContext}). The engine
// knows nothing card-specific: it validates targets from the {@link TargetSpec}, opens counter windows, and
// runs any {@link ChoiceRequest}s a resolve issues. Adding a card means adding a def, not touching the engine.

/** A zone on the opponent's side that a play-time target may come from (always relative to the actor). */
export type TargetZone =
    | "points" // point cards the opponent controls
    | "permanents" // the opponent's permanents and attachments
    | "field" // anything the opponent has on the field (points, permanents, attachments)

/** What a card targets when played. Targets are chosen up front and validated by the engine. */
export type TargetSpec =
    | { kind: "none" }
    | { kind: "cards"; count: { min: number; max: number }; zone: TargetZone; warded: boolean }

/** The zone a post-resolution {@link ChoiceRequest} draws from. */
export type ChoiceSource = { kind: "scrap" } | { kind: "hand"; owner: PlayerIndex }

/**
 * A choice a resolving effect asks a player to make *after* the counter window (e.g. Exhume picking from
 * the scrap, Gaslight's victim discarding). The engine parks until the chooser submits it, then runs `then`.
 */
export type ChoiceRequest = {
    chooser: PlayerIndex
    source: ChoiceSource
    count: { min: number; max: number }
    onChosen: (selection: Card[]) => void
}

/** How a card's non-point play behaves. */
export type EffectMode =
    | "oneOff" // resolves once and is scrapped
    | "permanent" // stays on the board (its influence is computed from board state)
    | "attachment" // attaches onto a target point card (e.g. a Thief)

/** The full behavioural definition of a card's special play. */
export type EffectDef = {
    mode: EffectMode
    target: TargetSpec
    /** Whether this card may be played reactively to counter a pending one-off (only Dispel). */
    canCounter?: boolean
    /** The one-off's effect. Omitted for permanents/attachments, which the engine places structurally. */
    resolve?: (ctx: EffectContext) => void
}

/**
 * The stable facade a `resolve` uses to act on the game. Everything an effect can do lives here, so the set
 * of engine internals a card can touch is small and explicit.
 */
export type EffectContext = {
    readonly player: PlayerIndex
    readonly opponent: PlayerIndex
    /** The already-validated play-time targets for this effect. */
    readonly targets: Card[]
    scrapAllPointCards(): void
    scrapAllPermanents(): void
    /** Scrap one targeted permanent or attachment. */
    scrapPermanent(card: Card): void
    /** Return one targeted field card to its owner's hand, frozen for their next turn. */
    bounce(card: Card): void
    draw(player: PlayerIndex, count: number): void
    takeFromScrap(player: PlayerIndex, card: Card): void
    scrapFromHand(player: PlayerIndex, card: Card): void
    scrapSize(): number
    handSize(player: PlayerIndex): number
    /** Peek at the top `count` deck cards without removing them. */
    revealTop(count: number): Card[]
    /** Whether the player could legally play at least one of `cards` right now. */
    anyPlayable(cards: Card[]): boolean
    /** Require the player to immediately play one of `cards`; the rest stay on top of the deck. */
    forcedPlay(cards: Card[]): void
    requestChoice(req: ChoiceRequest): void
}
