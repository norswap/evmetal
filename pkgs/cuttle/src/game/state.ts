import { Observable } from "@norswap/utils"
import type { Card } from "#src/game/card"
import type { PlayerIndex } from "#src/game/moves"

// The player-facing, reactive projection of a game. `CuttleGame` owns a {@link CuttleState} and refreshes it
// from a redacted {@link Snapshot} whenever a move (its own or the opponent's) changes the game. Each field
// is an {@link Observable} so a UI or a test can subscribe to just what it needs. Values are relative to
// "you", the local player.

/** The step the game is waiting on. `toAct` in a {@link Snapshot} says whose input is expected. */
export type Phase =
    | "turn" // a player is choosing their main action
    | "reaction" // a one-off is pending; the responder may counter it
    | "choice" // a resolving effect is waiting on a player's card selection
    | "forcedPlay" // a Prophecy player must play one of the cards it revealed
    | "gameover"

/** A point card on the field together with the attachments (Thieves) on it and who currently controls it. */
export type PointStackView = {
    card: Card
    attachments: Card[]
    owner: PlayerIndex
    controller: PlayerIndex
}

/** What the game is waiting on, projected for a viewer (hidden options appear as `null`). */
export type PendingView =
    | {
          kind: "reaction"
          /** The one-off at the bottom of the stack, whose effect fires if the chain nets out uncountered. */
          oneOff: Card
          /** Counters played so far, oldest first; an odd count means the one-off is currently negated. */
          counters: Card[]
          /** Who played the original one-off. */
          player: PlayerIndex
          /** The cards the one-off targets, if any. */
          targets: Card[]
      }
    | {
          kind: "choice"
          chooser: PlayerIndex
          source: "scrap" | "hand"
          count: { min: number; max: number }
          /** The cards available to pick, or `null` when they are hidden from the viewer. */
          options: Card[] | null
      }
    | {
          kind: "forcedPlay"
          player: PlayerIndex
          /** The revealed cards to choose from, or `null` when hidden from the viewer. */
          cards: Card[] | null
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
    /** The opponent's hand, revealed only while you control a Third Eye; otherwise `null`. */
    oppHand: Card[] | null
    oppHandCount: number
    /** Point stacks you control (including any you stole). */
    yourPoints: PointStackView[]
    /** Point stacks the opponent controls. */
    oppPoints: PointStackView[]
    yourPermanents: Card[]
    oppPermanents: Card[]
    scrap: Card[]
    yourDeckCount: number
    oppDeckCount: number
    pending: PendingView | null
    /** A card of yours bounced by an Exile that you may not play on your next turn; otherwise `null`. */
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
    readonly yourDeckCount: Observable<number>
    readonly oppDeckCount: Observable<number>
    readonly pending: Observable<PendingView | null>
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
        this.yourDeckCount = new Observable(initial.yourDeckCount)
        this.oppDeckCount = new Observable(initial.oppDeckCount)
        this.pending = new Observable(initial.pending)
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
        this.yourDeckCount.set(s.yourDeckCount)
        this.oppDeckCount.set(s.oppDeckCount)
        this.pending.set(s.pending)
        this.frozenCard.set(s.frozenCard)
        this.gameOver.set(s.gameOver)
        this.winner.set(s.winner)
    }
}
