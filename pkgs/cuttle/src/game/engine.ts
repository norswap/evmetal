import { beats, type Card, isPointCard, makeDeck, pointValue, shuffle } from "#src/game/card"
import { effectOf } from "#src/game/cards"
import type { ChoiceRequest, EffectContext, TargetSpec, TargetZone } from "#src/game/effects"
import type { Move, PlayAs, PlayerIndex, PrivateResult } from "#src/game/moves"
import { otherPlayer } from "#src/game/moves"
import type { Phase, PointStackView, Snapshot } from "#src/game/state"

// The authoritative rules engine for a single Cuttle match. It holds the complete hidden state (both hands,
// both decks) and is the single source of truth: `apply` validates and mutates, `snapshot` produces a
// redacted per-player view, and private information a move produces (a drawn card) is returned only to the
// acting player. Illegal moves throw.
//
// The engine knows no card-specific rules: it dispatches every special play through the effect registry via
// the {@link EffectContext} facade below. Effects that need input after the counter window (Exhume, Gaslight,
// Foresight) or a follow-up play (Prophecy) suspend the engine on a `pending` request; the matching move
// resumes them. A stack of in-flight one-offs lets a Prophecy's forced play nest cleanly.
//
// The goal starts at 21 and drops with Sovereigns (14 / 10 / 5 / 0 for 1 / 2 / 3 / 4). A player wins the
// instant their own action leaves them at or above their goal.

/** A point card on the field together with the attachments (Thieves) stacked on it, on its owner's side. */
type PointStack = { card: Card; attachments: Card[] }

/** One player's tableau: their own draw pile, hand, point stacks, and permanents (Third Eye / Warden / Sovereign). */
type Board = { deck: Card[]; hand: Card[]; points: PointStack[]; permanents: Card[] }

/** What the engine is suspended on between moves. */
type Pending =
    | null
    | {
          kind: "reaction"
          initiator: Card
          player: PlayerIndex
          targets: Card[]
          counters: Card[]
          responder: PlayerIndex
      }
    | { kind: "choice"; req: ChoiceRequest }
    | { kind: "forcedPlay"; player: PlayerIndex; source: Card[] }

const GOAL_BY_SOVEREIGNS = [21, 14, 10, 5, 0]

/** Options for {@link CuttleEngine}: pre-ordered per-player `decks` (or `random`) plus the equal-value scuttle rule. */
export type EngineOptions = { decks?: [Card[], Card[]]; random?: () => number; equalRankScuttle?: boolean }

function sameCard(a: Card, b: Card): boolean {
    return a.id === b.id
}

export class CuttleEngine {
    private scrap: Card[] = []
    private boards: [Board, Board]
    private turn: PlayerIndex = 0
    private toAct: PlayerIndex = 0
    private phase: Phase = "turn"
    private pending: Pending = null
    /** In-flight one-off initiators, innermost last; each is scrapped when its effect fully settles. */
    private effectStack: { card: Card; player: PlayerIndex }[] = []
    private frozen: { card: Card; player: PlayerIndex; turn: number } | null = null
    private passes = 0
    private turnCount = 0
    private result: { over: boolean; winner: PlayerIndex | null } = { over: false, winner: null }
    private readonly equalRankScuttle: boolean
    /** Cards drawn during the current `apply`, returned to the caller as private results. */
    private drawnThisApply: Card[] = []

    /** Deals a fresh game from each player's own deck: player 0 (moves first) draws 5, player 1 (dealer) draws 6. */
    constructor(opts: EngineOptions = {}) {
        const decks = opts.decks ?? [shuffle(makeDeck(0), opts.random), shuffle(makeDeck(1), opts.random)]
        this.boards = [
            { deck: decks[0].slice(5), hand: decks[0].slice(0, 5), points: [], permanents: [] },
            { deck: decks[1].slice(6), hand: decks[1].slice(0, 6), points: [], permanents: [] },
        ]
        this.equalRankScuttle = opts.equalRankScuttle ?? true
    }

    // === Queries =====================================================================================

    /** The current goal for `player`: 21, dropping to 14 / 10 / 5 / 0 as they control 1 / 2 / 3 / 4 Sovereigns. */
    goalOf(player: PlayerIndex): number {
        const kings = this.boards[player].permanents.filter(c => c.kind === "sovereign").length
        return GOAL_BY_SOVEREIGNS[Math.min(kings, 4)]
    }

    /** The player who currently controls `stack` (owned by `owner`): flips to the opponent for each attachment. */
    private controllerOf(owner: PlayerIndex, stack: PointStack): PlayerIndex {
        return stack.attachments.length % 2 === 0 ? owner : otherPlayer(owner)
    }

    /** The total points `player` currently controls, across their own and any stolen point stacks. */
    pointsOf(player: PlayerIndex): number {
        let total = 0
        for (const owner of [0, 1] as PlayerIndex[])
            for (const stack of this.boards[owner].points)
                if (this.controllerOf(owner, stack) === player) total += pointValue(stack.card)
        return total
    }

    /** Whether `player`'s cards other than `exclude` are warded from the opponent's targeting. */
    private hasProtectingWarden(player: PlayerIndex, exclude: Card | null): boolean {
        return this.boards[player].permanents.some(
            c => c.kind === "warden" && (exclude === null || !sameCard(c, exclude)),
        )
    }

    // === Move application ============================================================================

    /**
     * Validates and applies `move` on behalf of `player`, returning any private results for that player (the
     * cards they drew). Throws if it is not `player`'s turn to act or the move is illegal in the current phase.
     */
    apply(player: PlayerIndex, move: Move): PrivateResult[] {
        if (this.result.over) throw new Error("the game is over")
        if (player !== this.toAct) throw new Error(`not player ${player}'s turn to act`)
        this.drawnThisApply = []

        switch (this.phase) {
            case "turn":
                this.applyTurnMove(player, move)
                break
            case "reaction":
                this.applyReaction(player, move)
                break
            case "choice":
                this.applyChoose(player, move)
                break
            case "forcedPlay":
                this.applyForcedPlay(player, move)
                break
            default:
                throw new Error(`no moves accepted in phase ${this.phase}`)
        }
        return this.drawnThisApply.map(card => ({ type: "drew", card }))
    }

    private applyTurnMove(player: PlayerIndex, move: Move): void {
        switch (move.kind) {
            case "draw": {
                if (this.boards[player].deck.length === 0) throw new Error("cannot draw: your deck is empty")
                if (this.boards[player].hand.length >= 8) throw new Error("cannot draw: hand is full (8 cards)")
                this.drawCards(player, 1)
                this.passes = 0
                this.endTurn()
                return
            }
            case "pass": {
                if (this.boards[player].deck.length > 0) throw new Error("cannot pass while your deck has cards")
                this.passes++
                if (this.passes >= 3) this.endGame(null)
                else this.endTurn()
                return
            }
            case "play":
                this.executePlay(player, this.takeFromHand(player, move.card), move.as, move.targets)
                return
            default:
                throw new Error(`illegal move '${move.kind}' during your turn`)
        }
    }

    /** Commits `card` as points, a scuttle, or its special effect. `card` has already left its source zone. */
    private executePlay(player: PlayerIndex, card: Card, as: PlayAs, targetIds: string[] | undefined): void {
        this.passes = 0
        const opp = otherPlayer(player)
        switch (as) {
            case "points": {
                if (!isPointCard(card)) throw new Error(`${card.name} is not a point card`)
                this.boards[player].points.push({ card, attachments: [] })
                this.winCheckThen(player)
                return
            }
            case "scuttle": {
                if (!isPointCard(card)) throw new Error(`${card.name} cannot scuttle: not a point card`)
                const targetId = targetIds?.[0]
                if (!targetId) throw new Error("a scuttle must name a target point card")
                const found = this.findControlledStack(opp, targetId)
                if (!found) throw new Error(`scuttle target ${targetId} is not a point card the opponent controls`)
                if (!beats(card, found.stack.card, this.equalRankScuttle))
                    throw new Error(`${card.name} does not beat ${found.stack.card.name}`)
                this.scrapStack(found.owner, found.stack)
                this.scrap.push(card)
                this.settle()
                return
            }
            case "effect": {
                const def = effectOf(card)
                if (!def) throw new Error(`${card.name} has no special play`)
                const targets = this.resolveTargets(player, def.target, targetIds)
                if (def.mode === "permanent") {
                    this.boards[player].permanents.push(card)
                    this.winCheckThen(player)
                } else if (def.mode === "attachment") {
                    const found = this.findControlledStack(opp, targets[0].id)
                    if (!found) throw new Error("attachment target is not a point card the opponent controls")
                    found.stack.attachments.push(card)
                    this.winCheckThen(player)
                } else {
                    this.beginOneOff(player, card, targets)
                }
                return
            }
            default:
                throw new Error(`unknown play kind '${as}'`)
        }
    }

    // --- One-offs, counter window & continuations ----------------------------------------------------

    /** Starts a one-off: opens a counter window if the opponent can counter, otherwise resolves it. */
    private beginOneOff(player: PlayerIndex, card: Card, targets: Card[]): void {
        const responder = otherPlayer(player)
        if (this.canCounter(responder)) {
            this.pending = { kind: "reaction", initiator: card, player, targets, counters: [], responder }
            this.phase = "reaction"
            this.toAct = responder
        } else {
            this.resolveOneOff(player, card, targets)
        }
    }

    private applyReaction(player: PlayerIndex, move: Move): void {
        const pending = this.pending
        if (!pending || pending.kind !== "reaction") throw new Error("no pending one-off to counter")
        if (move.kind === "decline") {
            this.resolveReaction(pending)
            return
        }
        if (move.kind === "respond") {
            const card = this.takeFromHand(player, move.card)
            if (!effectOf(card)?.canCounter) throw new Error(`${card.name} cannot counter a one-off`)
            pending.counters.push(card)
            pending.responder = otherPlayer(player)
            if (this.canCounter(pending.responder)) this.toAct = pending.responder
            else this.resolveReaction(pending)
            return
        }
        throw new Error(`illegal move '${move.kind}' during the counter window`)
    }

    /** Whether `responder` holds a card able to counter a one-off (a Dispel). */
    private canCounter(responder: PlayerIndex): boolean {
        return this.boards[responder].hand.some(c => effectOf(c)?.canCounter)
    }

    /**
     * Resolves a counter chain: an even number of counters leaves the one-off in force, an odd number negates
     * it. Every counter is scrapped; the initiator is scrapped here if negated, otherwise once its effect ends.
     */
    private resolveReaction(pending: Extract<Pending, { kind: "reaction" }>): void {
        this.pending = null
        this.scrap.push(...pending.counters)
        if (pending.counters.length % 2 === 1) {
            this.scrap.push(pending.initiator)
            this.settle()
        } else {
            this.resolveOneOff(pending.player, pending.initiator, pending.targets)
        }
    }

    /** Runs an uncountered one-off's effect via the facade, then settles (which scraps it and ends the turn). */
    private resolveOneOff(player: PlayerIndex, card: Card, targets: Card[]): void {
        this.effectStack.push({ card, player })
        effectOf(card)?.resolve?.(this.context(player, targets))
        this.settle()
    }

    private applyChoose(_player: PlayerIndex, move: Move): void {
        const pending = this.pending
        if (!pending || pending.kind !== "choice") throw new Error("no pending choice")
        if (move.kind !== "choose") throw new Error("a choice is pending; submit a 'choose' move")
        const { req } = pending
        if (move.selection.length < req.count.min || move.selection.length > req.count.max)
            throw new Error(`must choose between ${req.count.min} and ${req.count.max} card(s)`)
        const zone = req.source.kind === "scrap" ? this.scrap : this.boards[req.source.owner].hand
        const selection = move.selection.map(id => {
            const card = zone.find(c => c.id === id)
            if (!card) throw new Error(`${id} is not available to choose`)
            return card
        })
        this.pending = null
        req.onChosen(selection)
        this.settle()
    }

    private applyForcedPlay(player: PlayerIndex, move: Move): void {
        const pending = this.pending
        if (!pending || pending.kind !== "forcedPlay") throw new Error("no forced play pending")
        if (move.kind !== "play") throw new Error("must play one of the revealed cards")
        const card = pending.source.find(c => c.id === move.card)
        if (!card) throw new Error(`${move.card} is not one of the revealed cards`)
        const deck = this.boards[player].deck
        const deckIdx = deck.findIndex(c => sameCard(c, card))
        if (deckIdx >= 0) deck.splice(deckIdx, 1)
        this.pending = null
        this.executePlay(player, card, move.as, move.targets)
    }

    /** Advances the game after any action: waits if suspended, unwinds finished effects, else ends the turn. */
    private settle(): void {
        if (this.result.over) return
        if (this.pending) return
        if (this.effectStack.length > 0) {
            this.scrap.push(this.effectStack.pop()!.card)
            this.settle()
            return
        }
        this.endTurn()
    }

    // === Effect facade (EffectContext) ===============================================================

    private context(player: PlayerIndex, targets: Card[]): EffectContext {
        const opponent = otherPlayer(player)
        return {
            player,
            opponent,
            targets,
            scrapAllPointCards: () => this.scrapAllPointCards(),
            scrapAllPermanents: () => this.scrapAllPermanents(),
            scrapPermanent: card => this.scrapPermanentOrAttachment(card),
            bounce: card => this.bounceFieldCard(card),
            draw: (pl, count) => this.drawCards(pl, count),
            takeFromScrap: (pl, card) => this.moveScrapToHand(pl, card),
            scrapFromHand: (pl, card) => this.moveHandToScrap(pl, card),
            scrapSize: () => this.scrap.length,
            handSize: pl => this.boards[pl].hand.length,
            revealTop: count => this.boards[player].deck.slice(0, Math.min(count, this.boards[player].deck.length)),
            anyPlayable: cards => cards.some(c => this.isPlayable(player, c)),
            forcedPlay: cards => {
                this.pending = { kind: "forcedPlay", player, source: cards }
                this.phase = "forcedPlay"
                this.toAct = player
            },
            requestChoice: req => {
                this.pending = { kind: "choice", req }
                this.phase = "choice"
                this.toAct = req.chooser
            },
        }
    }

    private isPlayable(player: PlayerIndex, card: Card): boolean {
        if (isPointCard(card)) return true
        const def = effectOf(card)
        if (!def) return false
        if (def.mode !== "attachment") return true
        return this.targetCandidates(player, "points").some(c => !this.hasProtectingWarden(otherPlayer(player), c))
    }

    // === Effect helpers ==============================================================================

    private scrapAllPointCards(): void {
        for (const owner of [0, 1] as PlayerIndex[]) {
            for (const stack of this.boards[owner].points) this.scrap.push(stack.card, ...stack.attachments)
            this.boards[owner].points = []
        }
    }

    private scrapAllPermanents(): void {
        for (const owner of [0, 1] as PlayerIndex[]) {
            this.scrap.push(...this.boards[owner].permanents)
            this.boards[owner].permanents = []
            for (const stack of this.boards[owner].points) {
                this.scrap.push(...stack.attachments)
                stack.attachments = []
            }
        }
    }

    private scrapPermanentOrAttachment(target: Card): void {
        for (const owner of [0, 1] as PlayerIndex[]) {
            const pi = this.boards[owner].permanents.findIndex(c => sameCard(c, target))
            if (pi >= 0) {
                this.scrap.push(this.boards[owner].permanents.splice(pi, 1)[0])
                return
            }
            for (const stack of this.boards[owner].points) {
                const ai = stack.attachments.findIndex(c => sameCard(c, target))
                if (ai >= 0) {
                    this.scrap.push(stack.attachments.splice(ai, 1)[0])
                    return
                }
            }
        }
    }

    /** Returns a bounced field card to its owner's hand and freezes it for that owner's next turn. */
    private bounceFieldCard(target: Card): void {
        for (const owner of [0, 1] as PlayerIndex[]) {
            const pi = this.boards[owner].permanents.findIndex(c => sameCard(c, target))
            if (pi >= 0) {
                this.returnToHand(owner, this.boards[owner].permanents.splice(pi, 1)[0])
                return
            }
            for (const stack of this.boards[owner].points) {
                const ai = stack.attachments.findIndex(c => sameCard(c, target))
                if (ai >= 0) {
                    // The attachment returns to its holder — the controller it grants, before it is removed.
                    const holder = this.controllerOf(owner, stack)
                    this.returnToHand(holder, stack.attachments.splice(ai, 1)[0])
                    return
                }
            }
            const stack = this.boards[owner].points.find(s => sameCard(s.card, target))
            if (stack) {
                this.scrap.push(...stack.attachments)
                this.boards[owner].points = this.boards[owner].points.filter(s => s !== stack)
                this.returnToHand(owner, stack.card)
                return
            }
        }
    }

    private returnToHand(owner: PlayerIndex, card: Card): void {
        this.boards[owner].hand.push(card)
        this.frozen = { card, player: owner, turn: this.turnCount + (this.turn === owner ? 2 : 1) }
    }

    private drawCards(player: PlayerIndex, count: number): void {
        const board = this.boards[player]
        for (let i = 0; i < count && board.deck.length > 0 && board.hand.length < 8; i++) {
            const card = board.deck.shift()!
            board.hand.push(card)
            this.drawnThisApply.push(card)
        }
    }

    private moveScrapToHand(player: PlayerIndex, card: Card): void {
        const idx = this.scrap.findIndex(c => sameCard(c, card))
        if (idx >= 0) this.boards[player].hand.push(this.scrap.splice(idx, 1)[0])
    }

    private moveHandToScrap(player: PlayerIndex, card: Card): void {
        const idx = this.boards[player].hand.findIndex(c => sameCard(c, card))
        if (idx >= 0) this.scrap.push(this.boards[player].hand.splice(idx, 1)[0])
    }

    // === Targeting ===================================================================================

    private resolveTargets(player: PlayerIndex, spec: TargetSpec, ids: string[] | undefined): Card[] {
        if (spec.kind === "none") {
            if (ids && ids.length > 0) throw new Error("this play takes no targets")
            return []
        }
        const list = ids ?? []
        if (list.length < spec.count.min || list.length > spec.count.max)
            throw new Error(`expected ${spec.count.min}-${spec.count.max} target(s)`)
        const candidates = this.targetCandidates(player, spec.zone)
        return list.map(id => {
            const card = candidates.find(c => c.id === id)
            if (!card) throw new Error(`${id} is not a valid target`)
            if (spec.warded && this.hasProtectingWarden(otherPlayer(player), card))
                throw new Error("target is protected by a Warden")
            return card
        })
    }

    /** The opponent's cards `player` may target in the given zone. */
    private targetCandidates(player: PlayerIndex, zone: TargetZone): Card[] {
        const opp = otherPlayer(player)
        const points: Card[] = []
        for (const owner of [0, 1] as PlayerIndex[])
            for (const stack of this.boards[owner].points)
                if (this.controllerOf(owner, stack) === opp) points.push(stack.card)
        if (zone === "points") return points

        const permanents: Card[] = [...this.boards[opp].permanents]
        for (const owner of [0, 1] as PlayerIndex[])
            for (const stack of this.boards[owner].points)
                stack.attachments.forEach((att, k) => {
                    // An attachment's holder is the side it grants control to at its depth.
                    if ((k % 2 === 0 ? otherPlayer(owner) : owner) === opp) permanents.push(att)
                })
        if (zone === "permanents") return permanents
        return [...points, ...permanents]
    }

    private findControlledStack(controller: PlayerIndex, id: string): { owner: PlayerIndex; stack: PointStack } | null {
        for (const owner of [0, 1] as PlayerIndex[])
            for (const stack of this.boards[owner].points)
                if (stack.card.id === id && this.controllerOf(owner, stack) === controller) return { owner, stack }
        return null
    }

    private scrapStack(owner: PlayerIndex, stack: PointStack): void {
        this.scrap.push(stack.card, ...stack.attachments)
        this.boards[owner].points = this.boards[owner].points.filter(s => s !== stack)
    }

    /** Removes and returns the hand card with the given id, enforcing the freeze from an Exile. */
    private takeFromHand(player: PlayerIndex, id: string): Card {
        const hand = this.boards[player].hand
        const idx = hand.findIndex(c => c.id === id)
        if (idx < 0) throw new Error(`${id} is not in your hand`)
        const card = hand[idx]
        if (
            this.frozen &&
            this.frozen.player === player &&
            this.turnCount === this.frozen.turn &&
            sameCard(card, this.frozen.card)
        )
            throw new Error(`${card.name} was bounced by an Exile and cannot be played this turn`)
        hand.splice(idx, 1)
        return card
    }

    // === Turn / game lifecycle =======================================================================

    /** Ends a play that could win the game: checks the mover's goal, then settles the turn. */
    private winCheckThen(player: PlayerIndex): void {
        if (this.pointsOf(player) >= this.goalOf(player)) this.endGame(player)
        else this.settle()
    }

    private endTurn(): void {
        if (this.result.over) return
        this.pending = null
        this.effectStack = []
        this.turn = otherPlayer(this.turn)
        this.toAct = this.turn
        this.phase = "turn"
        this.turnCount++
        if (this.frozen && this.frozen.turn < this.turnCount) this.frozen = null
    }

    private endGame(winner: PlayerIndex | null): void {
        this.result = { over: true, winner }
        this.phase = "gameover"
    }

    // === Snapshot ====================================================================================

    /** Produces a redacted view of the game for `player`, exposing only information they may legally see. */
    snapshot(player: PlayerIndex): Snapshot {
        const opp = otherPlayer(player)
        const yourPoints: PointStackView[] = []
        const oppPoints: PointStackView[] = []
        for (const owner of [0, 1] as PlayerIndex[])
            for (const stack of this.boards[owner].points) {
                const controller = this.controllerOf(owner, stack)
                const view: PointStackView = {
                    card: stack.card,
                    attachments: stack.attachments.slice(),
                    owner,
                    controller,
                }
                ;(controller === player ? yourPoints : oppPoints).push(view)
            }

        const hasThirdEye = this.boards[player].permanents.some(c => c.kind === "thirdEye")
        const frozenCard =
            this.frozen && this.frozen.player === player && this.frozen.turn >= this.turnCount ? this.frozen.card : null

        return {
            you: player,
            turn: this.turn,
            phase: this.phase,
            toAct: this.toAct,
            goalYou: this.goalOf(player),
            goalOpp: this.goalOf(opp),
            pointsYou: this.pointsOf(player),
            pointsOpp: this.pointsOf(opp),
            yourHand: this.boards[player].hand.slice(),
            oppHand: hasThirdEye ? this.boards[opp].hand.slice() : null,
            oppHandCount: this.boards[opp].hand.length,
            yourPoints,
            oppPoints,
            yourPermanents: this.boards[player].permanents.slice(),
            oppPermanents: this.boards[opp].permanents.slice(),
            scrap: this.scrap.slice(),
            yourDeckCount: this.boards[player].deck.length,
            oppDeckCount: this.boards[opp].deck.length,
            pending: this.pendingView(player),
            frozenCard,
            gameOver: this.result.over,
            winner: this.result.winner,
        }
    }

    private pendingView(player: PlayerIndex): Snapshot["pending"] {
        const p = this.pending
        if (!p) return null
        if (p.kind === "reaction")
            return {
                kind: "reaction",
                oneOff: p.initiator,
                counters: p.counters.slice(),
                player: p.player,
                targets: p.targets.slice(),
            }
        if (p.kind === "forcedPlay")
            return { kind: "forcedPlay", player: p.player, cards: p.player === player ? p.source.slice() : null }
        const { req } = p
        const visible =
            req.source.kind === "scrap"
                ? this.scrap.slice()
                : req.source.owner === player
                  ? this.boards[player].hand.slice()
                  : null
        return { kind: "choice", chooser: req.chooser, source: req.source.kind, count: req.count, options: visible }
    }
}
