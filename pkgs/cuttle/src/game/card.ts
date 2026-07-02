// The playing-card model for Cuttle: a standard 52-card deck with the rank/suit helpers the rules need
// (point values, scuttle comparison) and a compact string id used to reference cards across the wire.

/** The four suits, listed from lowest to highest for scuttle tie-breaking. */
export const SUITS = ["clubs", "diamonds", "hearts", "spades"] as const

export type Suit = (typeof SUITS)[number]

/**
 * A card's rank as a number: Ace is 1, numerals are their face value, Jack 11, Queen 12, King 13.
 * This doubles as the point value for point cards (ranks 1-10).
 */
export type Rank = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13

/** A single playing card. Identity is fully determined by `rank` + `suit`. */
export type Card = {
    readonly rank: Rank
    readonly suit: Suit
}

/** A stable, human-readable id for a card, e.g. `"7H"`, `"10S"`, `"AC"`, `"KD"`. */
export type CardId = string

const RANK_LETTERS: Record<number, string> = { 1: "A", 11: "J", 12: "Q", 13: "K" }
const SUIT_LETTERS: Record<Suit, string> = { clubs: "C", diamonds: "D", hearts: "H", spades: "S" }
const LETTER_SUITS: Record<string, Suit> = { C: "clubs", D: "diamonds", H: "hearts", S: "spades" }

/** Returns the compact id of a card, e.g. `cardId({rank: 7, suit: "hearts"})` is `"7H"`. */
export function cardId(card: Card): CardId {
    const rank = RANK_LETTERS[card.rank] ?? String(card.rank)
    return rank + SUIT_LETTERS[card.suit]
}

/** Parses a {@link CardId} back into a {@link Card}, throwing on a malformed id. */
export function parseCardId(id: CardId): Card {
    const suit = LETTER_SUITS[id.slice(-1)]
    if (!suit) throw new Error(`invalid card id (bad suit): ${id}`)
    const rankPart = id.slice(0, -1)
    const rank =
        rankPart === "A" ? 1 : rankPart === "J" ? 11 : rankPart === "Q" ? 12 : rankPart === "K" ? 13 : Number(rankPart)
    if (!Number.isInteger(rank) || rank < 1 || rank > 13) throw new Error(`invalid card id (bad rank): ${id}`)
    return { rank: rank as Rank, suit }
}

/** A card is a "point card" (playable for points or as a scuttle) exactly when its rank is 1-10. */
export function isPointCard(card: Card): boolean {
    return card.rank <= 10
}

/** The number of points a card is worth when controlled as a point card (0 for royals). */
export function pointValue(card: Card): number {
    return isPointCard(card) ? card.rank : 0
}

/**
 * Whether `attacker` may scuttle `target`: a strictly higher rank wins, and on equal ranks the higher
 * suit wins (clubs < diamonds < hearts < spades). Only meaningful between two point cards.
 */
export function beats(attacker: Card, target: Card): boolean {
    if (attacker.rank !== target.rank) return attacker.rank > target.rank
    return SUITS.indexOf(attacker.suit) > SUITS.indexOf(target.suit)
}

/** Returns a fresh, ordered 52-card deck (index 0 is the top of the deck). */
export function makeDeck(): Card[] {
    const deck: Card[] = []
    for (const suit of SUITS) for (let rank = 1 as number; rank <= 13; rank++) deck.push({ rank: rank as Rank, suit })
    return deck
}

/**
 * Returns a shuffled copy of `deck` using a Fisher-Yates shuffle driven by `random` (defaults to
 * `Math.random`). Inject a seeded generator for deterministic games/tests.
 */
export function shuffle(deck: readonly Card[], random: () => number = Math.random): Card[] {
    const out = deck.slice()
    for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1))
        ;[out[i], out[j]] = [out[j], out[i]]
    }
    return out
}
