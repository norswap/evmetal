import { type Bot, type BotOptions, resolveOptions } from "#src/bot/bot"
import { GOAL_BY_SOVEREIGNS, legalMoves, playableHand } from "#src/bot/legal"
import { cardDesirability, WEIGHTS } from "#src/bot/weights"
import { type Card, pointValue } from "#src/game/card"
import { effectOf } from "#src/game/cards"
import type { Move, PlayMove } from "#src/game/moves"
import type { PendingView, Snapshot } from "#src/game/state"

// A "solid casual" bot: it scores every legal move with static, no-lookahead heuristics (see weights.ts) and
// plays the best, breaking ties with its RNG. It has no memory and reads only the fair {@link Snapshot}. The
// design goal is a believable opponent that punishes obvious mistakes, not an optimal player.
//
// STRENGTH: the whole `decide` could be swapped for a search behind the unchanged `Bot` interface — the move
// scorer here would become the leaf evaluation of a one-ply expectimax or an ISMCTS over sampled hands/decks.

/** Creates a heuristic {@link Bot}. `equalRankScuttle` must match the engine; `random` seeds tie-breaks. */
export function createHeuristicBot(opts: BotOptions = {}): Bot {
    const { random, equalRankScuttle } = resolveOptions(opts)

    const decide = (view: Snapshot): Move => {
        switch (view.phase) {
            case "turn":
            case "forcedPlay":
                return bestScoredMove(view, equalRankScuttle, random)
            case "reaction":
                return decideReaction(view)
            case "choice":
                return decideChoice(view)
            default:
                throw new Error(`heuristic bot has no move for phase ${view.phase}`)
        }
    }

    return { name: "heuristic", decide }
}

/** Picks the highest-scoring of the moves available in a play-a-card phase, random among ties. */
function bestScoredMove(view: Snapshot, equalRankScuttle: boolean, random: () => number): Move {
    const moves = legalMoves(view, { equalRankScuttle })
    if (moves.length === 0) throw new Error(`no legal move in phase ${view.phase}`)
    return argmaxBy(moves, move => scoreMove(view, move), random)
}

function scoreMove(view: Snapshot, move: Move): number {
    switch (move.kind) {
        case "draw":
            return WEIGHTS.drawBase + WEIGHTS.drawPerEmptySlot * (8 - view.yourHand.length)
        case "pass":
            return WEIGHTS.pass
        case "play":
            return scorePlay(view, move)
        default:
            return 0
    }
}

function scorePlay(view: Snapshot, move: PlayMove): number {
    const card = cardInHandOrRevealed(view, move.card)
    if (!card) return Number.NEGATIVE_INFINITY
    if (winsImmediately(view, move, card)) return WEIGHTS.win
    switch (move.as) {
        case "points": {
            const value = pointValue(card)
            const exposed = view.pointsOpp >= view.pointsYou && view.oppHandCount > 0
            const risk = exposed ? WEIGHTS.scuttleRiskPerValue * value : 0
            return WEIGHTS.pointPerValue * value - risk
        }
        case "scuttle": {
            const target = findOpponentCard(view, move.targets?.[0])
            const denied = target ? pointValue(target) : 0
            return WEIGHTS.scuttleDeniedPerValue * denied - WEIGHTS.scuttleSpentPerValue * pointValue(card)
        }
        case "effect":
            return scoreEffect(view, card, move)
        default:
            return 0
    }
}

function scoreEffect(view: Snapshot, card: Card, move: PlayMove): number {
    const target = findOpponentCard(view, move.targets?.[0])
    switch (card.kind) {
        case "sovereign":
            return WEIGHTS.sovereign + view.pointsYou
        case "thief":
            return WEIGHTS.thiefPerValue * (target ? pointValue(target) : 0)
        case "exile":
            return WEIGHTS.exilePerValue * (target ? pointValue(target) : 0) + (target?.kind === "sovereign" ? 25 : 4)
        case "dispel":
            return WEIGHTS.dispelPermanent + (target?.kind === "sovereign" ? 25 : target?.kind === "thirdEye" ? 10 : 0)
        case "rebellion":
            return (view.pointsOpp - view.pointsYou) * WEIGHTS.rebellionPerDeficit
        case "cataclysm":
            return (view.oppPermanents.length - view.yourPermanents.length) * WEIGHTS.cataclysmPerThreat
        case "gaslight":
            return WEIGHTS.gaslight * (view.oppHandCount >= 2 ? 1 : 0.4)
        case "foresight":
            return WEIGHTS.foresight * (view.yourDeckCount > 0 ? 1 : 0.2)
        case "exhume":
            return view.scrap.length > 0 ? WEIGHTS.exhume : -5
        case "prophecy":
            return view.yourDeckCount > 0 ? WEIGHTS.prophecy : -5
        case "thirdEye":
            return view.oppHand === null ? WEIGHTS.thirdEye : -5
        case "warden":
            return WEIGHTS.warden + (view.yourPoints.length > 0 ? 4 : 0)
        default:
            return 0
    }
}

/** Whether committing `card` via `move` reaches this player's goal on the spot (the engine ends the game). */
function winsImmediately(view: Snapshot, move: PlayMove, card: Card): boolean {
    if (move.as === "points") return view.pointsYou + pointValue(card) >= view.goalYou
    if (move.as === "effect") {
        if (card.kind === "sovereign") {
            const sovereigns = view.yourPermanents.filter(c => c.kind === "sovereign").length + 1
            return view.pointsYou >= GOAL_BY_SOVEREIGNS[Math.min(sovereigns, 4)]
        }
        if (card.kind === "thief") {
            const stolen = findOpponentCard(view, move.targets?.[0])
            return stolen ? view.pointsYou + pointValue(stolen) >= view.goalYou : false
        }
    }
    return false
}

/** In a counter window, dispel the opponent's one-off only if it is dangerous enough to spend a Dispel on. */
function decideReaction(view: Snapshot): Move {
    const pending = view.pending
    if (pending?.kind !== "reaction") throw new Error("reaction phase without a pending one-off")
    const dispel = playableHand(view).find(c => effectOf(c)?.canCounter)
    if (dispel && counterDanger(view, pending) >= WEIGHTS.counterThreshold) return { kind: "respond", card: dispel.id }
    return { kind: "decline" }
}

/** How much the pending one-off (played by the opponent) hurts this player if it resolves. */
function counterDanger(view: Snapshot, pending: Extract<PendingView, { kind: "reaction" }>): number {
    const target = pending.targets[0]
    switch (pending.oneOff.kind) {
        case "rebellion":
            return view.pointsYou - view.pointsOpp
        case "cataclysm":
            return sumDesirability(view.yourPermanents) - sumDesirability(view.oppPermanents)
        case "exile":
        case "dispel":
            return target ? cardDesirability(target) : 0
        case "gaslight":
            return 15
        case "exhume":
        case "prophecy":
            return 8
        case "foresight":
            return 5
        default:
            return 0
    }
}

/** Take the most desirable cards from a scrap pick, or shed the least desirable when forced to discard. */
function decideChoice(view: Snapshot): Move {
    const pending = view.pending
    if (pending?.kind !== "choice" || pending.options === null) throw new Error("choice phase without visible options")
    const ranked = [...pending.options].sort((a, b) => cardDesirability(b) - cardDesirability(a))
    const n = pending.count.min
    const chosen = pending.source === "scrap" ? ranked.slice(0, n) : ranked.slice(ranked.length - n)
    return { kind: "choose", selection: chosen.map(c => c.id) }
}

function sumDesirability(cards: Card[]): number {
    return cards.reduce((total, card) => total + cardDesirability(card), 0)
}

function cardInHandOrRevealed(view: Snapshot, id: string): Card | undefined {
    const inHand = view.yourHand.find(c => c.id === id)
    if (inHand) return inHand
    if (view.pending?.kind === "forcedPlay" && view.pending.cards) return view.pending.cards.find(c => c.id === id)
    return undefined
}

/** Finds an opponent point card or permanent by id (used to value a target); ignores rare attachment targets. */
function findOpponentCard(view: Snapshot, id: string | undefined): Card | undefined {
    if (id === undefined) return undefined
    const stack = view.oppPoints.find(s => s.card.id === id)
    if (stack) return stack.card
    return view.oppPermanents.find(c => c.id === id)
}

function argmaxBy<T>(items: T[], score: (item: T) => number, random: () => number): T {
    let best: T[] = []
    let bestScore = Number.NEGATIVE_INFINITY
    for (const item of items) {
        const s = score(item)
        if (s > bestScore + 1e-9) {
            bestScore = s
            best = [item]
        } else if (s >= bestScore - 1e-9) {
            best.push(item)
        }
    }
    return best[Math.floor(random() * best.length)]
}
