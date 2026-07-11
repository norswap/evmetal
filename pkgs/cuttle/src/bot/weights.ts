import { type Card, type CardKind, pointValue } from "#src/game/card"

// The heuristic bot's tunable numbers, gathered in one place. They are hand-set for a "solid casual" opponent,
// not fitted — nudging them changes strength/personality. Scores are arbitrary units compared only to each
// other within a single decision.
//
// STRENGTH: a stronger bot would replace this static, no-lookahead scoring with a search (one-ply expectimax
// or ISMCTS over sampled hidden state), turning these weights into leaf-evaluation features rather than the
// whole decision. The `Bot` interface is the seam where such a decider would drop in unchanged.

export const WEIGHTS = {
    /** A move that ends the game in the bot's favour; dwarfs everything else. */
    win: 1_000_000,

    /** Per point of value when banking a point card onto your own field. */
    pointPerValue: 10,
    /** Extra penalty per point of value for exposing a *high* point card to being scuttled while behind. */
    scuttleRiskPerValue: 3,
    /** Per point of the opponent value denied when scuttling their point card. */
    scuttleDeniedPerValue: 12,
    /** Per point of value of your own card spent to scuttle; discourages overpaying for a small denial. */
    scuttleSpentPerValue: 3,

    /** Playing a Sovereign (lowers your goal); large because it accelerates every future point toward a win. */
    sovereign: 45,
    /** Per point of value of the opponent point card a Thief steals. */
    thiefPerValue: 15,
    /** Per point of value of an opponent field card an Exile bounces. */
    exilePerValue: 4,
    /** Proactively scrapping an opponent permanent/attachment with a Dispel. */
    dispelPermanent: 14,

    /** Rebellion (scrap all points); only worth it when behind on the board — scaled by the deficit. */
    rebellionPerDeficit: 4,
    /** Cataclysm (scrap all permanents); scaled by the opponent's threatening-permanent advantage. */
    cataclysmPerThreat: 12,

    gaslight: 12,
    foresight: 11,
    exhume: 9,
    prophecy: 11,
    thirdEye: 8,
    warden: 7,

    /** Baseline for drawing, plus a bonus per empty hand slot so a thin hand refills. */
    drawBase: 6,
    drawPerEmptySlot: 2,
    /** Passing is only legal with an empty deck; make it a last resort. */
    pass: -1000,

    /** Counter a pending one-off with a Dispel only when its danger clears this bar. */
    counterThreshold: 20,
} as const

/**
 * How much the bot wants to be holding `card` — used to pick the best card to *take* (Exhume) and the worst
 * to *discard* (Foresight, Gaslight). Blends a per-kind base with the card's point value.
 */
export function cardDesirability(card: Card): number {
    return KIND_BASE[card.kind] + pointValue(card)
}

const KIND_BASE: Record<CardKind, number> = {
    sovereign: 30, // lowers the goal / can win outright
    dispel: 18, // counters one-offs and removes permanents
    thief: 15, // converts the opponent's biggest point card into yours
    exile: 11,
    prophecy: 10,
    foresight: 9,
    gaslight: 9,
    exhume: 8,
    thirdEye: 8,
    warden: 7,
    rebellion: 6,
    cataclysm: 6,
    champion: 2, // a plain point card; its worth is mostly its value
}
