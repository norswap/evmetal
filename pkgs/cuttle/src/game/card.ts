// The card model for this Cuttle variant. There are no suits: a card's identity is its *kind* (one of the
// thirteen named cards below). Each player brings their own deck of several copies of each kind, so every
// card carries a unique instance {@link CardId} tagged with its owning deck. A card's `value` is both its
// point worth and its scuttle power; the face cards (Thief, Warden, Sovereign) have no value and are never
// point cards.

/** The thirteen card kinds. Each replaces a former rank; the deck contains {@link COPIES_PER_KIND} of each. */
export type CardKind =
    | "rebellion" // 1 — one-off: scrap all point cards
    | "dispel" // 2 — one-off: counter a one-off, or scrap a permanent
    | "exhume" // 3 — one-off: take a card from the scrap pile
    | "gaslight" // 4 — one-off: opponent discards two
    | "foresight" // 5 — one-off: discard one, draw three
    | "cataclysm" // 6 — one-off: scrap all permanents
    | "prophecy" // 7 — one-off: reveal the top two cards, play one
    | "thirdEye" // 8 — permanent: see the opponent's hand
    | "exile" // 9 — one-off: return a field card to hand, frozen next turn
    | "champion" // 10 — point card only
    | "thief" // J — attachment: steal control of a point card
    | "warden" // Q — permanent: ward your other cards from targeting
    | "sovereign" // K — permanent: lower your goal

/** A unique id for a physical card instance, e.g. `"champion#2"` (the third Champion dealt). */
export type CardId = string

/** A single physical card. `kind` gives its behaviour (via the effect registry); `id` is its instance. */
export type Card = {
    readonly id: CardId
    readonly kind: CardKind
    readonly name: string
    /** Point worth and scuttle power; `null` for the face cards, which are never point cards. */
    readonly value: number | null
}

/** How many copies of each kind are in one player's deck (mirrors the four-of-each-rank of a 52-card deck). */
export const COPIES_PER_KIND = 4

const KIND_DATA: Record<CardKind, { name: string; value: number | null }> = {
    rebellion: { name: "Rebellion", value: 1 },
    dispel: { name: "Dispel", value: 2 },
    exhume: { name: "Exhume", value: 3 },
    gaslight: { name: "Gaslight", value: 4 },
    foresight: { name: "Foresight", value: 5 },
    cataclysm: { name: "Cataclysm", value: 6 },
    prophecy: { name: "Prophecy", value: 7 },
    thirdEye: { name: "Third Eye", value: 8 },
    exile: { name: "Exile", value: 9 },
    champion: { name: "Champion", value: 10 },
    thief: { name: "Thief", value: null },
    warden: { name: "Warden", value: null },
    sovereign: { name: "Sovereign", value: null },
}

/** All card kinds, in a stable order. */
export const KINDS = Object.keys(KIND_DATA) as CardKind[]

/** The display name of a kind, e.g. `"Rebellion"`. */
export function kindName(kind: CardKind): string {
    return KIND_DATA[kind].name
}

/**
 * Builds a card instance of `kind` with the given copy number, assigning its `id`. Pass `owner` (a deck
 * index) to tag the id so instances stay unique across the two players' decks, e.g. `"champion#0@p1"`.
 */
export function makeCard(kind: CardKind, copy: number, owner?: number): Card {
    const { name, value } = KIND_DATA[kind]
    const id = owner === undefined ? `${kind}#${copy}` : `${kind}#${copy}@p${owner}`
    return { id, kind, name, value }
}

/** A card can be played as a point card (or scuttle) exactly when it has a `value`. */
export function isPointCard(card: Card): boolean {
    return card.value !== null
}

/** The points a card is worth as a point card (0 for the face cards). */
export function pointValue(card: Card): number {
    return card.value ?? 0
}

/**
 * Whether `attacker` may scuttle `target`. A strictly greater value always wins; equal values win only
 * when `equalRankScuttle` is set. Meaningful only between two point cards.
 */
export function beats(attacker: Card, target: Card, equalRankScuttle: boolean): boolean {
    if (attacker.value === null || target.value === null) return false
    if (attacker.value > target.value) return true
    return equalRankScuttle && attacker.value === target.value
}

/**
 * Returns a fresh, ordered deck of {@link COPIES_PER_KIND} copies of every kind (index 0 is the top). Pass
 * `owner` (a deck index) to tag the instance ids, keeping them unique across the two players' decks.
 */
export function makeDeck(owner?: number): Card[] {
    const deck: Card[] = []
    for (let copy = 0; copy < COPIES_PER_KIND; copy++) for (const kind of KINDS) deck.push(makeCard(kind, copy, owner))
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
