import { beats, type Card, isPointCard } from "#src/game/card"
import { effectOf } from "#src/game/cards"
import type { Move, PlayMove } from "#src/game/moves"
import { otherPlayer } from "#src/game/moves"
import type { PointStackView, Snapshot } from "#src/game/state"

// Enumerates the moves the engine would accept in a given snapshot, without touching the engine. It mirrors
// the engine's validation (CuttleEngine.applyTurnMove / executePlay / resolveTargets / targetCandidates /
// hasProtectingWarden) working only from the redacted view, so it never leaks hidden information. It aims to
// never over-generate (an illegal move would make `engine.apply` throw — the self-play fuzz test guards this);
// it may under-generate rare targets (e.g. an attachment target) with no correctness cost, only lost options.

/** The goal a player has for a given number of Sovereigns they control (mirrors the engine's table). */
export const GOAL_BY_SOVEREIGNS: readonly number[] = [21, 14, 10, 5, 0]

/** How many combinations `legalMoves` will emit for a single pending choice before it truncates. */
const MAX_CHOICE_COMBOS = 64

/** Every move `view.toAct` may legally make right now, given the equal-value scuttle rule in `opts`. */
export function legalMoves(view: Snapshot, opts: { equalRankScuttle: boolean }): Move[] {
    switch (view.phase) {
        case "turn":
            return turnMoves(view, opts.equalRankScuttle)
        case "reaction":
            return reactionMoves(view)
        case "choice":
            return choiceMoves(view)
        case "forcedPlay":
            return forcedPlayMoves(view, opts.equalRankScuttle)
        default:
            return []
    }
}

function turnMoves(view: Snapshot, equalRankScuttle: boolean): Move[] {
    const moves: Move[] = []
    if (view.yourDeckCount > 0 && view.yourHand.length < 8) moves.push({ kind: "draw" })
    if (view.yourDeckCount === 0) moves.push({ kind: "pass" })
    for (const card of playableHand(view)) moves.push(...playsForCard(view, card, equalRankScuttle))
    return moves
}

function reactionMoves(view: Snapshot): Move[] {
    const moves: Move[] = [{ kind: "decline" }]
    for (const card of playableHand(view))
        if (effectOf(card)?.canCounter) moves.push({ kind: "respond", card: card.id })
    return moves
}

function choiceMoves(view: Snapshot): Move[] {
    const pending = view.pending
    if (pending?.kind !== "choice" || pending.options === null) return []
    const ids = pending.options.map(c => c.id)
    const selections: string[][] = []
    for (let size = pending.count.min; size <= pending.count.max; size++) {
        for (const combo of combinations(ids, size)) {
            selections.push(combo)
            if (selections.length >= MAX_CHOICE_COMBOS) break
        }
        if (selections.length >= MAX_CHOICE_COMBOS) break
    }
    return selections.map(selection => ({ kind: "choose", selection }))
}

function forcedPlayMoves(view: Snapshot, equalRankScuttle: boolean): Move[] {
    const pending = view.pending
    if (pending?.kind !== "forcedPlay" || pending.cards === null) return []
    return pending.cards.flatMap(card => playsForCard(view, card, equalRankScuttle))
}

/**
 * The `play` moves for committing `card` — as a point card, as a scuttle of each opponent point card it
 * beats, and as its special effect against each legal (unwarded) target. Shared by the turn phase and a
 * Prophecy's forced play, since the engine resolves both through the same `executePlay`.
 */
export function playsForCard(view: Snapshot, card: Card, equalRankScuttle: boolean): PlayMove[] {
    const moves: PlayMove[] = []
    if (isPointCard(card)) {
        moves.push({ kind: "play", card: card.id, as: "points" })
        for (const stack of view.oppPoints)
            if (beats(card, stack.card, equalRankScuttle))
                moves.push({ kind: "play", card: card.id, as: "scuttle", targets: [stack.card.id] })
    }
    const def = effectOf(card)
    if (def) {
        if (def.target.kind === "none") {
            moves.push({ kind: "play", card: card.id, as: "effect" })
        } else {
            for (const target of targetsInZone(view, def.target.zone))
                if (!warded(view, target))
                    moves.push({ kind: "play", card: card.id, as: "effect", targets: [target.id] })
        }
    }
    return moves
}

/** The player's hand minus any card an Exile froze this turn (which the engine would reject). */
export function playableHand(view: Snapshot): Card[] {
    if (!view.frozenCard) return view.yourHand
    return view.yourHand.filter(c => c.id !== view.frozenCard!.id)
}

/** The opponent-side cards a play may target in `zone`, matching the engine's `targetCandidates`. */
function targetsInZone(view: Snapshot, zone: "points" | "permanents" | "field"): Card[] {
    const points = view.oppPoints.map(s => s.card)
    if (zone === "points") return points
    const permanents = [...view.oppPermanents, ...opponentHeldAttachments(view)]
    if (zone === "permanents") return permanents
    return [...points, ...permanents]
}

/** Attachments (Thieves) currently held by the opponent, wherever they sit — the engine treats these as permanents. */
function opponentHeldAttachments(view: Snapshot): Card[] {
    const opp = otherPlayer(view.you)
    const held: Card[] = []
    for (const stack of [...view.yourPoints, ...view.oppPoints]) held.push(...attachmentsHeldBy(stack, opp))
    return held
}

function attachmentsHeldBy(stack: PointStackView, holder: 0 | 1): Card[] {
    return stack.attachments.filter((_, depth) => (depth % 2 === 0 ? otherPlayer(stack.owner) : stack.owner) === holder)
}

/** Whether the opponent has a Warden shielding `card` from targeting (a lone Warden shields everything else). */
function warded(view: Snapshot, card: Card): boolean {
    return view.oppPermanents.some(p => p.kind === "warden" && p.id !== card.id)
}

/** Every size-`k` combination of `items`, preserving order. */
function combinations<T>(items: T[], k: number): T[][] {
    if (k <= 0) return [[]]
    if (k > items.length) return []
    const out: T[][] = []
    const pick = (start: number, chosen: T[]) => {
        if (chosen.length === k) {
            out.push(chosen.slice())
            return
        }
        for (let i = start; i < items.length; i++) {
            chosen.push(items[i])
            pick(i + 1, chosen)
            chosen.pop()
        }
    }
    pick(0, [])
    return out
}
