import { beats, type Card, cardId, isPointCard, makeDeck, pointValue, shuffle } from "#src/game/card"
import type { Move, PlayerIndex, PrivateResult } from "#src/game/moves"
import { otherPlayer } from "#src/game/moves"
import type { Phase, PointStackView, Snapshot } from "#src/game/state"

// The authoritative rules engine for a single Cuttle match. It holds the complete hidden state (both
// hands, deck order) and is the single source of truth: `apply` validates and mutates, `snapshot`
// produces a redacted per-player view, and any private information a move produces (a drawn card, a
// Seven's reveal) is returned only to the acting player. Illegal moves throw — nothing is silently ignored.
//
// The goal starts at 21 and drops with Kings (14 / 10 / 5 / 0 for 1 / 2 / 3 / 4 Kings). A player wins the
// instant their own action leaves them at or above their goal.

/** A point card on the field together with the Jacks stacked on it. Lives on its original owner's side. */
type PointStack = { card: Card; jacks: Card[] }

/** One player's tableau: their hand, their point stacks, and their permanent effect cards (8 / Q / K). */
type Board = { hand: Card[]; points: PointStack[]; permanents: Card[] }

/** The one-off effect currently on the stack during a counter window. */
type Pending = {
    oneOff: Card
    counters: Card[]
    player: PlayerIndex
    responder: PlayerIndex
    target: Card | null
}

const GOAL_BY_KINGS = [21, 14, 10, 5, 0]

/** Options for {@link CuttleEngine}: supply a pre-ordered `deck` for determinism, or a `random` source. */
export type EngineOptions = { deck?: Card[]; random?: () => number }

function sameCard(a: Card, b: Card): boolean {
    return a.rank === b.rank && a.suit === b.suit
}

export class CuttleEngine {
    private deck: Card[]
    private scrap: Card[] = []
    private boards: [Board, Board]
    private turn: PlayerIndex = 0
    private toAct: PlayerIndex = 0
    private phase: Phase = "turn"
    private pending: Pending | null = null
    private seven: { player: PlayerIndex; cards: Card[] } | null = null
    private threeCard: Card | null = null
    private frozen: { card: Card; player: PlayerIndex; turn: number } | null = null
    private passes = 0
    private turnCount = 0
    private result: { over: boolean; winner: PlayerIndex | null } = { over: false, winner: null }

    /** Deals a fresh game: player 0 (moves first) gets 5 cards, player 1 (dealer) gets 6, rest form the deck. */
    constructor(opts: EngineOptions = {}) {
        const deck = opts.deck ?? shuffle(makeDeck(), opts.random)
        this.boards = [
            { hand: deck.slice(0, 5), points: [], permanents: [] },
            { hand: deck.slice(5, 11), points: [], permanents: [] },
        ]
        this.deck = deck.slice(11)
    }

    // === Queries =====================================================================================

    /** The current goal for `player`: 21, dropping to 14 / 10 / 5 / 0 as they control 1 / 2 / 3 / 4 Kings. */
    goalOf(player: PlayerIndex): number {
        const kings = this.boards[player].permanents.filter(c => c.rank === 13).length
        return GOAL_BY_KINGS[Math.min(kings, 4)]
    }

    /** The player who currently controls `stack` (owned by `owner`): flips to the opponent for each Jack. */
    private controllerOf(owner: PlayerIndex, stack: PointStack): PlayerIndex {
        return stack.jacks.length % 2 === 0 ? owner : otherPlayer(owner)
    }

    /** The total points `player` currently controls, across their own and any stolen point stacks. */
    pointsOf(player: PlayerIndex): number {
        let total = 0
        for (const owner of [0, 1] as PlayerIndex[])
            for (const stack of this.boards[owner].points)
                if (this.controllerOf(owner, stack) === player) total += pointValue(stack.card)
        return total
    }

    /** Whether `player`'s cards other than `exclude` are shielded from the opponent's 2s, 9s and Jacks. */
    private hasProtectingQueen(player: PlayerIndex, exclude: Card | null): boolean {
        return this.boards[player].permanents.some(c => c.rank === 12 && (exclude === null || !sameCard(c, exclude)))
    }

    // === Move application ============================================================================

    /**
     * Validates and applies `move` on behalf of `player`, returning any private results for that player
     * (the card they drew, the cards a Seven revealed). Throws if it is not `player`'s turn to act or the
     * move is illegal in the current phase.
     */
    apply(player: PlayerIndex, move: Move): PrivateResult[] {
        if (this.result.over) throw new Error("the game is over")
        if (player !== this.toAct) throw new Error(`not player ${player}'s turn to act`)

        switch (this.phase) {
            case "turn":
                return this.applyTurnMove(player, move)
            case "counter":
                return this.applyCounterMove(player, move)
            case "resolveThree":
                return this.applyResolveThree(player, move)
            case "resolveFour":
                return this.applyResolveFour(player, move)
            case "resolveFive":
                return this.applyResolveFive(player, move)
            case "resolveSeven":
                return this.applySevenMove(player, move)
            default:
                throw new Error(`no moves accepted in phase ${this.phase}`)
        }
    }

    private applyTurnMove(player: PlayerIndex, move: Move): PrivateResult[] {
        switch (move.type) {
            case "draw": {
                if (this.deck.length === 0) throw new Error("cannot draw: the deck is empty")
                if (this.boards[player].hand.length >= 8) throw new Error("cannot draw: hand is full (8 cards)")
                const card = this.deck.shift()!
                this.boards[player].hand.push(card)
                this.passes = 0
                this.endTurn()
                return [{ type: "drew", card }]
            }
            case "pass": {
                if (this.deck.length > 0) throw new Error("cannot pass while the deck has cards")
                this.passes++
                if (this.passes >= 3) this.endGame(null)
                else this.endTurn()
                return []
            }
            case "points":
                return this.playForPoints(player, this.takeFromHand(player, move.card))
            case "scuttle":
                return this.playScuttle(player, this.takeFromHand(player, move.card), move.target)
            case "permanent":
                return this.playPermanent(player, this.takeFromHand(player, move.card))
            case "jack":
                return this.playJack(player, this.takeFromHand(player, move.card), move.target)
            case "oneOff":
                return this.playOneOff(player, this.takeFromHand(player, move.card), move.target)
            default:
                throw new Error(`illegal move '${move.type}' during your turn`)
        }
    }

    // --- Main-turn plays (also reused by the Seven resolution) ---------------------------------------

    private playForPoints(player: PlayerIndex, card: Card): PrivateResult[] {
        if (!isPointCard(card)) throw new Error(`${cardId(card)} is not a point card`)
        this.passes = 0
        this.boards[player].points.push({ card, jacks: [] })
        this.finishPlay(player)
        return []
    }

    private playScuttle(player: PlayerIndex, card: Card, targetId: string): PrivateResult[] {
        if (!isPointCard(card)) throw new Error(`${cardId(card)} cannot scuttle: not a point card`)
        const opp = otherPlayer(player)
        const found = this.findControlledStack(opp, targetId)
        if (!found) throw new Error(`scuttle target ${targetId} is not a point card the opponent controls`)
        if (!beats(card, found.stack.card)) throw new Error(`${cardId(card)} does not beat ${cardId(found.stack.card)}`)
        this.scrapStack(found.owner, found.stack)
        this.scrap.push(card)
        this.passes = 0
        this.endTurn()
        return []
    }

    private playPermanent(player: PlayerIndex, card: Card): PrivateResult[] {
        if (card.rank !== 8 && card.rank !== 12 && card.rank !== 13)
            throw new Error(`${cardId(card)} is not a permanent (only 8, Q, K may be played this way)`)
        this.passes = 0
        this.boards[player].permanents.push(card)
        this.finishPlay(player)
        return []
    }

    private playJack(player: PlayerIndex, card: Card, targetId: string): PrivateResult[] {
        if (card.rank !== 11) throw new Error(`${cardId(card)} is not a Jack`)
        const opp = otherPlayer(player)
        const found = this.findControlledStack(opp, targetId)
        if (!found) throw new Error(`Jack target ${targetId} is not a point card the opponent controls`)
        if (this.hasProtectingQueen(opp, found.stack.card))
            throw new Error("target is protected by the opponent's Queen")
        found.stack.jacks.push(card)
        this.passes = 0
        this.finishPlay(player)
        return []
    }

    /**
     * Plays a one-off. Non-counterable resolution happens immediately when the opponent holds no 2;
     * otherwise a counter window opens (phase `"counter"`).
     */
    private playOneOff(player: PlayerIndex, card: Card, targetId: string | undefined): PrivateResult[] {
        const target = this.validateOneOff(player, card, targetId)
        this.passes = 0
        const responder = otherPlayer(player)
        this.pending = { oneOff: card, counters: [], player, responder, target }
        if (this.opponentCanCounter(responder)) {
            this.phase = "counter"
            this.toAct = responder
            return []
        }
        return this.resolvePending()
    }

    /** Checks a one-off is a legal effect and, where required, that its target exists and is reachable. */
    private validateOneOff(player: PlayerIndex, card: Card, targetId: string | undefined): Card | null {
        const opp = otherPlayer(player)
        switch (card.rank) {
            case 1:
            case 3: // the 3's scrap pick is chosen later, after the counter window (see applyResolveThree)
            case 4:
            case 5:
            case 6:
            case 7:
                return null
            case 2: {
                if (!targetId) throw new Error("a 2 played as a one-off must target a permanent or Jack")
                const target = this.findPermanentOrJack(opp, targetId)
                if (!target) throw new Error(`${targetId} is not an opponent permanent or Jack`)
                if (this.hasProtectingQueen(opp, target)) throw new Error("target is protected by the opponent's Queen")
                return target
            }
            case 9: {
                if (!targetId) throw new Error("a 9 must target an opponent card on the field")
                const target = this.findFieldCard(opp, targetId)
                if (!target) throw new Error(`${targetId} is not an opponent card on the field`)
                if (this.hasProtectingQueen(opp, target)) throw new Error("target is protected by the opponent's Queen")
                return target
            }
            default:
                throw new Error(`${cardId(card)} has no one-off effect`)
        }
    }

    // --- Counter window ------------------------------------------------------------------------------

    private applyCounterMove(player: PlayerIndex, move: Move): PrivateResult[] {
        const pending = this.pending
        if (!pending) throw new Error("no pending one-off to counter")
        if (move.type === "declineCounter") return this.resolvePending()
        if (move.type === "counter") {
            const card = this.takeFromHand(player, move.card)
            if (card.rank !== 2) throw new Error(`${cardId(card)} is not a 2 and cannot counter`)
            pending.counters.push(card)
            pending.responder = otherPlayer(player)
            if (this.opponentCanCounter(pending.responder)) {
                this.toAct = pending.responder
                return []
            }
            return this.resolvePending()
        }
        throw new Error(`illegal move '${move.type}' during the counter window`)
    }

    /** Whether `responder` holds a 2 (the only way to add to the counter chain). */
    private opponentCanCounter(responder: PlayerIndex): boolean {
        return this.boards[responder].hand.some(c => c.rank === 2)
    }

    /**
     * Resolves the pending counter chain: an even number of 2s leaves the one-off in force (its effect
     * fires), an odd number negates it. Every card in the chain is scrapped either way.
     */
    private resolvePending(): PrivateResult[] {
        const pending = this.pending
        if (!pending) throw new Error("no pending one-off")
        this.pending = null
        const negated = pending.counters.length % 2 === 1
        this.scrap.push(...pending.counters)
        if (negated) {
            this.scrap.push(pending.oneOff)
            this.endTurn()
            return []
        }
        // A resolving 3 is scrapped only after its scrap pick, so the pick can never select the 3 itself.
        if (pending.oneOff.rank !== 3) this.scrap.push(pending.oneOff)
        return this.applyOneOffEffect(pending.player, pending.oneOff, pending.target)
    }

    /** Fires an uncountered one-off's effect. May open a follow-up phase (3, 4, 5, 7) instead of ending the turn. */
    private applyOneOffEffect(player: PlayerIndex, card: Card, target: Card | null): PrivateResult[] {
        const opp = otherPlayer(player)
        switch (card.rank) {
            case 1: {
                for (const owner of [0, 1] as PlayerIndex[]) {
                    for (const stack of this.boards[owner].points) this.scrap.push(stack.card, ...stack.jacks)
                    this.boards[owner].points = []
                }
                this.endTurn()
                return []
            }
            case 2: {
                if (target) this.removePermanentOrJack(opp, target)
                this.endTurn()
                return []
            }
            case 3: {
                if (this.scrap.length === 0) {
                    this.scrap.push(card)
                    this.endTurn()
                    return []
                }
                this.threeCard = card
                this.phase = "resolveThree"
                this.toAct = player
                return []
            }
            case 4: {
                if (this.boards[opp].hand.length === 0) this.endTurn()
                else {
                    this.phase = "resolveFour"
                    this.toAct = opp
                }
                return []
            }
            case 5: {
                this.phase = "resolveFive"
                this.toAct = player
                return []
            }
            case 6: {
                for (const owner of [0, 1] as PlayerIndex[]) {
                    this.boards[owner].permanents = []
                    for (const stack of this.boards[owner].points) {
                        this.scrap.push(...stack.jacks)
                        stack.jacks = []
                    }
                }
                this.endTurn()
                return []
            }
            case 7: {
                const revealed = this.deck.slice(0, Math.min(2, this.deck.length))
                if (revealed.length === 0 || !this.hasAnySevenPlay(player, revealed)) {
                    this.endTurn()
                    return []
                }
                this.seven = { player, cards: revealed }
                this.phase = "resolveSeven"
                this.toAct = player
                return [{ type: "sevenReveal", cards: revealed.slice() }]
            }
            case 9: {
                if (target) this.bounceFieldCard(opp, target)
                this.endTurn()
                return []
            }
            default:
                throw new Error(`${cardId(card)} has no one-off effect`)
        }
    }

    // --- Three / Four / Five / Seven follow-ups ------------------------------------------------------

    private applyResolveThree(player: PlayerIndex, move: Move): PrivateResult[] {
        if (move.type !== "resolveThree") throw new Error("must resolve the Three by taking a scrap card")
        const idx = this.scrap.findIndex(c => cardId(c) === move.card)
        if (idx < 0) throw new Error(`${move.card} is not in the scrap pile`)
        this.boards[player].hand.push(this.scrap.splice(idx, 1)[0])
        if (this.threeCard) this.scrap.push(this.threeCard)
        this.threeCard = null
        this.endTurn()
        return []
    }

    private applyResolveFour(player: PlayerIndex, move: Move): PrivateResult[] {
        if (move.type !== "resolveFour") throw new Error("must resolve the Four by discarding")
        const hand = this.boards[player].hand
        const expected = Math.min(2, hand.length)
        if (move.cards.length !== expected) throw new Error(`must discard exactly ${expected} card(s)`)
        for (const id of move.cards) this.scrap.push(this.takeFromHand(player, id))
        this.endTurn()
        return []
    }

    private applyResolveFive(player: PlayerIndex, move: Move): PrivateResult[] {
        if (move.type !== "resolveFive") throw new Error("must resolve the Five")
        const hand = this.boards[player].hand
        if (hand.length > 0) {
            if (!move.discard) throw new Error("must discard one card for the Five")
            this.scrap.push(this.takeFromHand(player, move.discard))
        } else if (move.discard) {
            throw new Error("cannot discard for the Five with an empty hand")
        }
        const drawn: Card[] = []
        for (let i = 0; i < 3 && this.deck.length > 0 && this.boards[player].hand.length < 8; i++) {
            const card = this.deck.shift()!
            this.boards[player].hand.push(card)
            drawn.push(card)
        }
        this.endTurn()
        return drawn.map(card => ({ type: "drew", card }))
    }

    private applySevenMove(player: PlayerIndex, move: Move): PrivateResult[] {
        if (move.type !== "resolveSeven") throw new Error("must resolve the Seven by playing a revealed card")
        const seven = this.seven
        if (!seven) throw new Error("no Seven to resolve")
        const play = move.play
        const chosenId = "card" in play ? play.card : undefined
        const idx = seven.cards.findIndex(c => cardId(c) === chosenId)
        if (idx < 0) throw new Error(`${chosenId} is not one of the revealed cards`)
        const chosen = seven.cards[idx]
        const other = seven.cards.find((_, i) => i !== idx)
        // Consume the reveal and return the unchosen card to the top of the deck before resolving the play,
        // so the played card's own effects see the correct deck.
        this.seven = null
        this.deck = this.deck.slice(2)
        if (other) this.deck.unshift(other)

        switch (play.type) {
            case "points":
                return this.playForPoints(player, chosen)
            case "scuttle":
                return this.playScuttle(player, chosen, play.target)
            case "permanent":
                return this.playPermanent(player, chosen)
            case "jack":
                return this.playJack(player, chosen, play.target)
            case "oneOff": {
                const target = this.validateOneOff(player, chosen, play.target)
                this.pending = { oneOff: chosen, counters: [], player, responder: otherPlayer(player), target }
                if (this.opponentCanCounter(otherPlayer(player))) {
                    this.phase = "counter"
                    this.toAct = otherPlayer(player)
                    return []
                }
                return this.resolvePending()
            }
            default:
                throw new Error("invalid Seven play")
        }
    }

    /** Whether at least one of the `revealed` cards can be legally played by `player` right now. */
    private hasAnySevenPlay(player: PlayerIndex, revealed: Card[]): boolean {
        const opp = otherPlayer(player)
        const controllableTarget = this.boards[opp].points.some(
            s => this.controllerOf(opp, s) === opp && !this.hasProtectingQueen(opp, s.card),
        )
        return revealed.some(c => {
            if (isPointCard(c)) return true // points, and usually scuttle
            if (c.rank === 8 || c.rank === 12 || c.rank === 13) return true // permanent
            if (c.rank === 11) return controllableTarget // Jack needs a target
            return true // 2/3/4/5/6/7/9 one-offs are always playable (3 may whiff, still legal)
        })
    }

    // === Effect helpers ==============================================================================

    /** Removes and returns the hand card with the given id, enforcing the freeze from a 9. */
    private takeFromHand(player: PlayerIndex, id: string): Card {
        const hand = this.boards[player].hand
        const idx = hand.findIndex(c => cardId(c) === id)
        if (idx < 0) throw new Error(`${id} is not in your hand`)
        const card = hand[idx]
        if (
            this.frozen &&
            this.frozen.player === player &&
            this.turnCount === this.frozen.turn &&
            sameCard(card, this.frozen.card)
        )
            throw new Error(`${id} was bounced by a 9 and cannot be played this turn`)
        hand.splice(idx, 1)
        return card
    }

    /** Locates a point stack the given player currently controls, by the base card's id. */
    private findControlledStack(controller: PlayerIndex, id: string): { owner: PlayerIndex; stack: PointStack } | null {
        for (const owner of [0, 1] as PlayerIndex[])
            for (const stack of this.boards[owner].points)
                if (cardId(stack.card) === id && this.controllerOf(owner, stack) === controller) return { owner, stack }
        return null
    }

    private findPermanentOrJack(owner: PlayerIndex, id: string): Card | null {
        const royal = this.boards[owner].permanents.find(c => cardId(c) === id)
        if (royal) return royal
        for (const o of [0, 1] as PlayerIndex[])
            for (const stack of this.boards[o].points)
                for (const jack of stack.jacks)
                    if (cardId(jack) === id && this.controllerOf(o, stack) === owner) return jack
        return null
    }

    /** A 9 or 2 may target any card the opponent owns/controls on the field: a point card, permanent or Jack. */
    private findFieldCard(owner: PlayerIndex, id: string): Card | null {
        const royalOrJack = this.findPermanentOrJack(owner, id)
        if (royalOrJack) return royalOrJack
        const stack = this.findControlledStack(owner, id)
        return stack ? stack.stack.card : null
    }

    private scrapStack(owner: PlayerIndex, stack: PointStack): void {
        this.scrap.push(stack.card, ...stack.jacks)
        this.boards[owner].points = this.boards[owner].points.filter(s => s !== stack)
    }

    private removePermanentOrJack(owner: PlayerIndex, target: Card): void {
        const permanents = this.boards[owner].permanents
        const ri = permanents.findIndex(c => sameCard(c, target))
        if (ri >= 0) {
            this.scrap.push(permanents.splice(ri, 1)[0])
            return
        }
        for (const o of [0, 1] as PlayerIndex[])
            for (const stack of this.boards[o].points) {
                const ji = stack.jacks.findIndex(c => sameCard(c, target))
                if (ji >= 0) {
                    this.scrap.push(stack.jacks.splice(ji, 1)[0])
                    return
                }
            }
    }

    /** Returns a bounced field card to its owner's hand and freezes it for that owner's next turn. */
    private bounceFieldCard(owner: PlayerIndex, target: Card): void {
        // A permanent or a Jack: it returns to its holder's hand.
        const permanents = this.boards[owner].permanents
        const ri = permanents.findIndex(c => sameCard(c, target))
        if (ri >= 0) {
            this.returnToHand(owner, permanents.splice(ri, 1)[0])
            return
        }
        for (const o of [0, 1] as PlayerIndex[])
            for (const stack of this.boards[o].points) {
                const ji = stack.jacks.findIndex(c => sameCard(c, target))
                if (ji >= 0) {
                    // The Jack returns to whoever it currently hands control to (its holder), computed
                    // before removing it so the parity still reflects that Jack being in place.
                    const holder = this.controllerOf(o, stack)
                    this.returnToHand(holder, stack.jacks.splice(ji, 1)[0])
                    return
                }
            }
        // Otherwise it is a base point card: it returns to its owner, and any Jacks on it are scrapped.
        for (const o of [0, 1] as PlayerIndex[]) {
            const stack = this.boards[o].points.find(s => sameCard(s.card, target))
            if (stack) {
                this.scrap.push(...stack.jacks)
                this.boards[o].points = this.boards[o].points.filter(s => s !== stack)
                this.returnToHand(o, stack.card)
                return
            }
        }
    }

    private returnToHand(owner: PlayerIndex, card: Card): void {
        this.boards[owner].hand.push(card)
        this.frozen = { card, player: owner, turn: this.turnCount + (this.turn === owner ? 2 : 1) }
    }

    // === Turn / game lifecycle =======================================================================

    /** Ends a play that could win the game: checks the mover's goal, then advances the turn. */
    private finishPlay(player: PlayerIndex): void {
        if (this.pointsOf(player) >= this.goalOf(player)) this.endGame(player)
        else this.endTurn()
    }

    private endTurn(): void {
        if (this.result.over) return
        this.pending = null
        this.seven = null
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
                const view: PointStackView = { card: stack.card, jacks: stack.jacks.slice(), owner, controller }
                ;(controller === player ? yourPoints : oppPoints).push(view)
            }

        const hasGlasses = this.boards[player].permanents.some(c => c.rank === 8)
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
            oppHand: hasGlasses ? this.boards[opp].hand.slice() : null,
            oppHandCount: this.boards[opp].hand.length,
            yourPoints,
            oppPoints,
            yourPermanents: this.boards[player].permanents.slice(),
            oppPermanents: this.boards[opp].permanents.slice(),
            scrap: this.scrap.slice(),
            deckCount: this.deck.length,
            pending: this.pending
                ? {
                      oneOff: this.pending.oneOff,
                      counters: this.pending.counters.slice(),
                      player: this.pending.player,
                      target: this.pending.target,
                  }
                : null,
            sevenReveal: this.seven && this.seven.player === player ? this.seven.cards.slice() : null,
            frozenCard,
            gameOver: this.result.over,
            winner: this.result.winner,
        }
    }
}
