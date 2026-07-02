import type { Card, CardKind } from "#src/game/card"
import type { EffectDef } from "#src/game/effects"

// The behavioural registry: one {@link EffectDef} per card kind that has a non-point play. This is the only
// place card-specific rules live — the engine dispatches through it. Point-only cards (Champion) map to null.

const ONE_OFF_NO_TARGET = { kind: "none" } as const

export const EFFECTS: Record<CardKind, EffectDef | null> = {
    // A — scrap every point card on the table, both sides'.
    rebellion: {
        mode: "oneOff",
        target: ONE_OFF_NO_TARGET,
        resolve: ctx => ctx.scrapAllPointCards(),
    },

    // 2 — reactively counters a one-off (canCounter), or proactively scraps a permanent/attachment.
    dispel: {
        mode: "oneOff",
        target: { kind: "cards", count: { min: 1, max: 1 }, zone: "permanents", warded: true },
        canCounter: true,
        resolve: ctx => ctx.scrapPermanent(ctx.targets[0]),
    },

    // 3 — take one card of your choice from the scrap pile (chosen after the counter window).
    exhume: {
        mode: "oneOff",
        target: ONE_OFF_NO_TARGET,
        resolve: ctx => {
            if (ctx.scrapSize() === 0) return
            ctx.requestChoice({
                chooser: ctx.player,
                source: { kind: "scrap" },
                count: { min: 1, max: 1 },
                onChosen: sel => ctx.takeFromScrap(ctx.player, sel[0]),
            })
        },
    },

    // 4 — the opponent discards two cards of their choice (or all they hold, if fewer).
    gaslight: {
        mode: "oneOff",
        target: ONE_OFF_NO_TARGET,
        resolve: ctx => {
            const n = Math.min(2, ctx.handSize(ctx.opponent))
            if (n === 0) return
            ctx.requestChoice({
                chooser: ctx.opponent,
                source: { kind: "hand", owner: ctx.opponent },
                count: { min: n, max: n },
                onChosen: sel => {
                    for (const c of sel) ctx.scrapFromHand(ctx.opponent, c)
                },
            })
        },
    },

    // 5 — discard one card, then draw three (skip the discard if the hand is already empty).
    foresight: {
        mode: "oneOff",
        target: ONE_OFF_NO_TARGET,
        resolve: ctx => {
            if (ctx.handSize(ctx.player) === 0) {
                ctx.draw(ctx.player, 3)
                return
            }
            ctx.requestChoice({
                chooser: ctx.player,
                source: { kind: "hand", owner: ctx.player },
                count: { min: 1, max: 1 },
                onChosen: sel => {
                    ctx.scrapFromHand(ctx.player, sel[0])
                    ctx.draw(ctx.player, 3)
                },
            })
        },
    },

    // 6 — scrap every permanent and attachment on the table, both sides'.
    cataclysm: {
        mode: "oneOff",
        target: ONE_OFF_NO_TARGET,
        resolve: ctx => ctx.scrapAllPermanents(),
    },

    // 7 — reveal the top two cards; play one immediately, the other stays on top of the deck.
    prophecy: {
        mode: "oneOff",
        target: ONE_OFF_NO_TARGET,
        resolve: ctx => {
            const revealed = ctx.revealTop(2)
            if (revealed.length === 0 || !ctx.anyPlayable(revealed)) return
            ctx.forcedPlay(revealed)
        },
    },

    // 8 — permanent: while it stands, you see the opponent's hand.
    thirdEye: { mode: "permanent", target: ONE_OFF_NO_TARGET },

    // 9 — return one opponent field card to its owner's hand; it can't be played next turn.
    exile: {
        mode: "oneOff",
        target: { kind: "cards", count: { min: 1, max: 1 }, zone: "field", warded: true },
        resolve: ctx => ctx.bounce(ctx.targets[0]),
    },

    // 10 — point card only.
    champion: null,

    // J — attachment: steal control of an opponent point card.
    thief: { mode: "attachment", target: { kind: "cards", count: { min: 1, max: 1 }, zone: "points", warded: true } },

    // Q — permanent: wards your other cards from the opponent's targeting.
    warden: { mode: "permanent", target: ONE_OFF_NO_TARGET },

    // K — permanent: lowers your goal.
    sovereign: { mode: "permanent", target: ONE_OFF_NO_TARGET },
}

/** The effect definition for a card, or null for a point-only card (Champion). */
export function effectOf(card: Card): EffectDef | null {
    return EFFECTS[card.kind]
}
