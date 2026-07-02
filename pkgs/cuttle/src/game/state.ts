import { Observable } from "@norswap/utils"
import type { Card } from "#src/game/card"
import type { PlayerIndex } from "#src/game/moves"

// The player-facing, reactive projection of a game. `CuttleGame` owns a {@link CuttleState} and refreshes
// it from a redacted {@link Snapshot} every time the local or the opponent's move changes the game. Each
// field is an {@link Observable} so a UI (or a test) can subscribe to exactly what it cares about. Values
// are always relative to "you", the local player.

/** The step the game is currently waiting on. `toAct` in a {@link Snapshot} says whose input is expected. */
export type Phase =
    | "turn" // a player is choosing their main action
    | "counter" // a one-off is pending; the responder may counter with a 2
    | "resolveThree" // the Three player must pick a card from the scrap pile
    | "resolveFour" // the Four's victim must discard two cards
    | "resolveFive" // the Five player must discard one card (before drawing three)
    | "resolveSeven" // the Seven player must play one of two revealed cards
    | "gameover"

/** A point card on the field together with the Jacks stacked on it and who currently controls it. */
export type PointStackView = {
    card: Card
    jacks: Card[]
    owner: PlayerIndex
    controller: PlayerIndex
}

/** The pending one-off during a {@link Phase} of `"counter"`, as seen by either player. */
export type PendingView = {
    /** The one-off at the bottom of the stack (the effect that resolves if the chain nets out uncountered). */
    oneOff: Card
    /** Countering 2s played so far, oldest first. An odd count means the one-off is currently negated. */
    counters: Card[]
    /** The player who played the original one-off. */
    player: PlayerIndex
    /** The card the one-off targets, if any (a 9's or 2's target). Untargeted one-offs (incl. the 3) are null. */
    target: Card | null
}

/** A complete, already-redacted view of the game for one player. Contains no information they may not see. */
export type Snapshot = {
    you: PlayerIndex
    /** Whose main turn it is (unchanged during counter/resolve sub-steps). */
    turn: PlayerIndex
    phase: Phase
    /** Whose input the game is waiting on right now. */
    toAct: PlayerIndex
    goalYou: number
    goalOpp: number
    pointsYou: number
    pointsOpp: number
    yourHand: Card[]
    /** The opponent's hand, revealed only while you control a Glasses Eight; otherwise `null`. */
    oppHand: Card[] | null
    oppHandCount: number
    /** Point stacks you control (including ones you stole with a Jack). */
    yourPoints: PointStackView[]
    /** Point stacks the opponent controls. */
    oppPoints: PointStackView[]
    yourPermanents: Card[]
    oppPermanents: Card[]
    scrap: Card[]
    deckCount: number
    pending: PendingView | null
    /** The two cards a Seven revealed to you, while it is your turn to resolve it; otherwise `null`. */
    sevenReveal: Card[] | null
    /** A card of yours bounced by a 9 that you may not play on your next turn; otherwise `null`. */
    frozenCard: Card | null
    gameOver: boolean
    /** The winner once the game is over; `null` while playing, or for a stalemate draw. */
    winner: PlayerIndex | null
}

/** A bundle of reactive fields mirroring a {@link Snapshot}. Refreshed wholesale via {@link update}. */
export class CuttleState {
    readonly you: PlayerIndex
    readonly turn: Observable<PlayerIndex>
    readonly phase: Observable<Phase>
    readonly toAct: Observable<PlayerIndex>
    readonly goalYou: Observable<number>
    readonly goalOpp: Observable<number>
    readonly pointsYou: Observable<number>
    readonly pointsOpp: Observable<number>
    readonly yourHand: Observable<Card[]>
    readonly oppHand: Observable<Card[] | null>
    readonly oppHandCount: Observable<number>
    readonly yourPoints: Observable<PointStackView[]>
    readonly oppPoints: Observable<PointStackView[]>
    readonly yourPermanents: Observable<Card[]>
    readonly oppPermanents: Observable<Card[]>
    readonly scrap: Observable<Card[]>
    readonly deckCount: Observable<number>
    readonly pending: Observable<PendingView | null>
    readonly sevenReveal: Observable<Card[] | null>
    readonly frozenCard: Observable<Card | null>
    readonly gameOver: Observable<boolean>
    readonly winner: Observable<PlayerIndex | null>

    constructor(initial: Snapshot) {
        this.you = initial.you
        this.turn = new Observable(initial.turn)
        this.phase = new Observable(initial.phase)
        this.toAct = new Observable(initial.toAct)
        this.goalYou = new Observable(initial.goalYou)
        this.goalOpp = new Observable(initial.goalOpp)
        this.pointsYou = new Observable(initial.pointsYou)
        this.pointsOpp = new Observable(initial.pointsOpp)
        this.yourHand = new Observable(initial.yourHand)
        this.oppHand = new Observable(initial.oppHand)
        this.oppHandCount = new Observable(initial.oppHandCount)
        this.yourPoints = new Observable(initial.yourPoints)
        this.oppPoints = new Observable(initial.oppPoints)
        this.yourPermanents = new Observable(initial.yourPermanents)
        this.oppPermanents = new Observable(initial.oppPermanents)
        this.scrap = new Observable(initial.scrap)
        this.deckCount = new Observable(initial.deckCount)
        this.pending = new Observable(initial.pending)
        this.sevenReveal = new Observable(initial.sevenReveal)
        this.frozenCard = new Observable(initial.frozenCard)
        this.gameOver = new Observable(initial.gameOver)
        this.winner = new Observable(initial.winner)
    }

    /** Overwrites every field from `s`, notifying subscribers of any that changed. */
    update(s: Snapshot): void {
        this.turn.set(s.turn)
        this.phase.set(s.phase)
        this.toAct.set(s.toAct)
        this.goalYou.set(s.goalYou)
        this.goalOpp.set(s.goalOpp)
        this.pointsYou.set(s.pointsYou)
        this.pointsOpp.set(s.pointsOpp)
        this.yourHand.set(s.yourHand)
        this.oppHand.set(s.oppHand)
        this.oppHandCount.set(s.oppHandCount)
        this.yourPoints.set(s.yourPoints)
        this.oppPoints.set(s.oppPoints)
        this.yourPermanents.set(s.yourPermanents)
        this.oppPermanents.set(s.oppPermanents)
        this.scrap.set(s.scrap)
        this.deckCount.set(s.deckCount)
        this.pending.set(s.pending)
        this.sevenReveal.set(s.sevenReveal)
        this.frozenCard.set(s.frozenCard)
        this.gameOver.set(s.gameOver)
        this.winner.set(s.winner)
    }
}
