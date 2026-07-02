import { describe, expect, test } from "bun:test"
import { type Card, cardId, makeDeck, parseCardId } from "#src/game/card"
import { CuttleEngine } from "#src/game/engine"
import { createLocalGames } from "#src/game/game"
import type { Move, PlayerIndex } from "#src/game/moves"

// Builds a 52-card deck whose first entries are `prefix` (as card ids), padding with every remaining card.
// Recall the deal: indices 0-4 are player 0's hand, 5-10 are player 1's hand, 11+ form the draw pile.
function buildDeck(prefix: string[]): Card[] {
    const front = prefix.map(parseCardId)
    const used = new Set(front.map(cardId))
    const rest = makeDeck().filter(c => !used.has(cardId(c)))
    return [...front, ...rest]
}

function engineWith(prefix: string[]): CuttleEngine {
    return new CuttleEngine({ deck: buildDeck(prefix) })
}

// Runs a scripted sequence of (player, move) pairs against a fresh engine.
function run(prefix: string[], script: [PlayerIndex, Move][]): CuttleEngine {
    const engine = engineWith(prefix)
    for (const [player, move] of script) engine.apply(player, move)
    return engine
}

describe("deal & basics", () => {
    test("player 0 gets 5, player 1 gets 6, rest is the deck", () => {
        const engine = engineWith([])
        const s0 = engine.snapshot(0)
        expect(s0.yourHand.length).toBe(5)
        expect(s0.oppHandCount).toBe(6)
        expect(s0.deckCount).toBe(41)
        expect(s0.turn).toBe(0)
        expect(s0.toAct).toBe(0)
        expect(s0.goalYou).toBe(21)
    })

    test("drawing takes the top card privately and passes the turn", () => {
        const engine = engineWith([])
        const results = engine.apply(0, { type: "draw" })
        expect(results).toEqual([{ type: "drew", card: parseCardId("QC") }])
        expect(engine.snapshot(0).yourHand.length).toBe(6)
        expect(engine.snapshot(0).turn).toBe(1)
    })
})

describe("scuttle", () => {
    test("a higher card scraps an opponent point card and itself", () => {
        const engine = run(
            ["10S", "3C", "4C", "6C", "7C", "5H", "3D", "4D", "5D", "6D", "7D", "9C"],
            [
                [0, { type: "draw" }],
                [1, { type: "points", card: "5H" }],
                [0, { type: "scuttle", card: "10S", target: "5H" }],
            ],
        )
        expect(engine.pointsOf(0)).toBe(0)
        expect(engine.pointsOf(1)).toBe(0)
        expect(engine.snapshot(0).scrap.map(cardId).sort()).toEqual(["10S", "5H"])
    })

    test("equal ranks are decided by suit (spades beat hearts)", () => {
        const engine = run(
            ["5S", "3C", "4C", "6C", "7C", "5H", "3D", "4D", "6D", "7D", "8D", "9C"],
            [
                [0, { type: "draw" }],
                [1, { type: "points", card: "5H" }],
                [0, { type: "scuttle", card: "5S", target: "5H" }],
            ],
        )
        expect(engine.snapshot(0).scrap.map(cardId).sort()).toEqual(["5H", "5S"])
    })

    test("a lower card cannot scuttle", () => {
        const engine = run(
            ["4S", "3C", "6C", "7C", "8C", "5H", "3D", "4D", "6D", "7D", "8D", "9C"],
            [
                [0, { type: "draw" }],
                [1, { type: "points", card: "5H" }],
            ],
        )
        expect(() => engine.apply(0, { type: "scuttle", card: "4S", target: "5H" })).toThrow()
    })
})

describe("one-offs", () => {
    test("Ace scraps all point cards on both sides", () => {
        const engine = run(
            ["5C", "AC", "3S", "4S", "7S", "6D", "3H", "4H", "5H", "6H", "7H"],
            [
                [0, { type: "points", card: "5C" }],
                [1, { type: "points", card: "6D" }],
                [0, { type: "oneOff", card: "AC" }],
            ],
        )
        expect(engine.pointsOf(0)).toBe(0)
        expect(engine.pointsOf(1)).toBe(0)
        expect(engine.snapshot(0).scrap.map(cardId).sort()).toEqual(["5C", "6D", "AC"].sort())
    })

    test("a single 2 counters (negates) a one-off", () => {
        const engine = run(
            ["5C", "AC", "3S", "4S", "7S", "6D", "2H", "4H", "5H", "6H", "7H"],
            [
                [0, { type: "points", card: "5C" }],
                [1, { type: "points", card: "6D" }],
                [0, { type: "oneOff", card: "AC" }],
                [1, { type: "counter", card: "2H" }],
            ],
        )
        expect(engine.pointsOf(0)).toBe(5)
        expect(engine.pointsOf(1)).toBe(6)
        expect(engine.snapshot(0).scrap.map(cardId).sort()).toEqual(["2H", "AC"].sort())
    })

    test("countering the counter lets the one-off resolve", () => {
        const engine = run(
            ["5C", "AC", "2S", "4S", "7S", "6D", "2H", "4H", "5H", "6H", "7H"],
            [
                [0, { type: "points", card: "5C" }],
                [1, { type: "points", card: "6D" }],
                [0, { type: "oneOff", card: "AC" }],
                [1, { type: "counter", card: "2H" }],
                [0, { type: "counter", card: "2S" }],
            ],
        )
        expect(engine.pointsOf(0)).toBe(0)
        expect(engine.pointsOf(1)).toBe(0)
    })

    test("Five discards one then draws three", () => {
        const engine = run(
            ["5C", "3S", "4S", "5S", "6S", "3H", "4H", "5H", "6H", "8H", "9H"],
            [
                [0, { type: "oneOff", card: "5C" }],
                [0, { type: "resolveFive", discard: "3S" }],
            ],
        )
        const s = engine.snapshot(0)
        expect(s.yourHand.length).toBe(6) // 5 - 5C - 3S + 3 drawn
        expect(s.deckCount).toBe(38)
        expect(s.scrap.map(cardId).sort()).toEqual(["3S", "5C"].sort())
    })

    test("Three's scrap pick is deferred until after the counter window", () => {
        const engine = engineWith(["5C", "3C", "4S", "7S", "8S", "6D", "4H", "5H", "6H", "7H", "8H"])
        engine.apply(0, { type: "points", card: "5C" })
        engine.apply(1, { type: "scuttle", card: "6D", target: "5C" })
        // Playing the 3 does not name a target; it opens a resolveThree step for the pick.
        engine.apply(0, { type: "oneOff", card: "3C" })
        const mid = engine.snapshot(0)
        expect(mid.phase).toBe("resolveThree")
        expect(mid.pending).toBeNull()
        engine.apply(0, { type: "resolveThree", card: "5C" })
        const s = engine.snapshot(0)
        expect(s.yourHand.map(cardId)).toContain("5C")
        // The 3 itself joins the scrap only after the pick, so it could never be taken.
        expect(s.scrap.map(cardId).sort()).toEqual(["3C", "6D"].sort())
    })

    test("a countered Three is negated and takes nothing", () => {
        const engine = engineWith(["5C", "3C", "4S", "7S", "8S", "6D", "2H", "5H", "6H", "7H", "8H"])
        engine.apply(0, { type: "points", card: "5C" })
        engine.apply(1, { type: "scuttle", card: "6D", target: "5C" })
        engine.apply(0, { type: "oneOff", card: "3C" })
        engine.apply(1, { type: "counter", card: "2H" })
        const s = engine.snapshot(0)
        expect(s.phase).toBe("turn")
        expect(s.turn).toBe(1)
        expect(s.yourHand.length).toBe(3) // 5 - 5C - 3C, nothing retrieved
        expect(s.scrap.map(cardId).sort()).toEqual(["2H", "3C", "5C", "6D"].sort())
    })

    test("Four makes the opponent discard two", () => {
        const engine = engineWith(["4C", "3S", "4S", "5S", "6S", "3H", "4H", "5H", "6H", "8H", "9H"])
        engine.apply(0, { type: "oneOff", card: "4C" })
        expect(engine.snapshot(1).toAct).toBe(1)
        engine.apply(1, { type: "resolveFour", cards: ["3H", "4H"] })
        const s = engine.snapshot(1)
        expect(s.yourHand.length).toBe(4)
        expect(s.turn).toBe(1)
        expect(s.scrap.map(cardId).sort()).toEqual(["3H", "4C", "4H"].sort())
    })

    test("Seven reveals two cards and plays one; the other returns to the deck", () => {
        const engine = engineWith(["7C", "3S", "4S", "5S", "6S", "3H", "4H", "5H", "6H", "8H", "9H", "10D", "9D"])
        const results = engine.apply(0, { type: "oneOff", card: "7C" })
        expect(results).toEqual([{ type: "sevenReveal", cards: [parseCardId("10D"), parseCardId("9D")] }])
        expect(engine.snapshot(0).sevenReveal?.map(cardId)).toEqual(["10D", "9D"])
        engine.apply(0, { type: "resolveSeven", play: { type: "points", card: "10D" } })
        const s = engine.snapshot(0)
        expect(engine.pointsOf(0)).toBe(10)
        expect(s.deckCount).toBe(40) // 41 - 2 revealed + 1 returned
    })

    test("Nine bounces an opponent point card to hand and freezes it for one turn", () => {
        const engine = run(
            ["9C", "3S", "4S", "5S", "6S", "10D", "3H", "4H", "5H", "6H", "7H", "8C", "9S"],
            [
                [0, { type: "draw" }],
                [1, { type: "points", card: "10D" }],
                [0, { type: "oneOff", card: "9C", target: "10D" }],
            ],
        )
        const s1 = engine.snapshot(1)
        expect(s1.yourHand.map(cardId)).toContain("10D")
        expect(engine.pointsOf(1)).toBe(0)
        expect(cardId(s1.frozenCard as Card)).toBe("10D")
        expect(() => engine.apply(1, { type: "points", card: "10D" })).toThrow()
    })
})

describe("royals", () => {
    test("Jack steals control of an opponent point card", () => {
        const engine = run(
            ["JC", "3S", "4S", "5S", "7S", "10D", "3H", "4H", "5H", "6H", "7H", "9C"],
            [
                [0, { type: "draw" }],
                [1, { type: "points", card: "10D" }],
                [0, { type: "jack", card: "JC", target: "10D" }],
            ],
        )
        expect(engine.pointsOf(0)).toBe(10)
        expect(engine.pointsOf(1)).toBe(0)
        const yours = engine.snapshot(0).yourPoints
        expect(yours.length).toBe(1)
        expect(yours[0].controller).toBe(0)
        expect(yours[0].owner).toBe(1)
    })

    test("a 9 on a Jack returns it to its holder and reverts control", () => {
        const engine = run(
            ["10D", "9C", "3S", "4S", "5S", "JH", "3H", "4H", "6H", "7H", "8H"],
            [
                [0, { type: "points", card: "10D" }],
                [1, { type: "jack", card: "JH", target: "10D" }],
                [0, { type: "oneOff", card: "9C", target: "JH" }],
            ],
        )
        expect(engine.pointsOf(0)).toBe(10)
        expect(engine.pointsOf(1)).toBe(0)
        expect(engine.snapshot(1).yourHand.map(cardId)).toContain("JH")
    })

    test("a Queen protects other point cards from a Jack", () => {
        const engine = run(
            ["JC", "3S", "4S", "5S", "7S", "QD", "10D", "4H", "5H", "6H", "7H", "9C", "9S"],
            [
                [0, { type: "draw" }],
                [1, { type: "permanent", card: "QD" }],
                [0, { type: "draw" }],
                [1, { type: "points", card: "10D" }],
            ],
        )
        expect(() => engine.apply(0, { type: "jack", card: "JC", target: "10D" })).toThrow(/protected/)
    })

    test("a King lowers the goal to 14, enabling a win", () => {
        const engine = run(
            ["KC", "10S", "4S", "5S", "7S", "3H", "4H", "5H", "6H", "7H", "8H", "9C", "9S"],
            [
                [0, { type: "permanent", card: "KC" }],
                [1, { type: "draw" }],
                [0, { type: "points", card: "10S" }],
                [1, { type: "draw" }],
                [0, { type: "points", card: "4S" }],
            ],
        )
        const s = engine.snapshot(0)
        expect(s.goalYou).toBe(14)
        expect(s.pointsYou).toBe(14)
        expect(s.gameOver).toBe(true)
        expect(s.winner).toBe(0)
    })

    test("Glasses Eight reveals the opponent's hand only to its controller", () => {
        const engine = run(
            ["8C", "3S", "4S", "5S", "7S", "3H", "4H", "5H", "6H", "7H", "8H"],
            [[0, { type: "permanent", card: "8C" }]],
        )
        expect(engine.snapshot(0).oppHand?.length).toBe(6)
        expect(engine.snapshot(1).oppHand).toBeNull()
    })
})

describe("CuttleGame client", () => {
    test("a move updates the mover's state and notifies the opponent", () => {
        const [g0, g1] = createLocalGames({ deck: buildDeck([]) })
        const seen: Move[] = []
        g1.onOpponentMove(m => seen.push(m))

        expect(g0.state.yourHand.get().length).toBe(5)
        const results = g0.submitMove({ type: "draw" })

        expect(results[0]?.type).toBe("drew")
        expect(g0.state.yourHand.get().length).toBe(6)
        expect(seen).toEqual([{ type: "draw" }])
        expect(g1.state.turn.get()).toBe(1)
        expect(g1.state.toAct.get()).toBe(1)
        // The opponent learns a card was drawn but not which one.
        expect(g1.state.oppHandCount.get()).toBe(6)
        expect(g1.state.oppHand.get()).toBeNull()
    })

    test("acting out of turn throws", () => {
        const [, g1] = createLocalGames({ deck: buildDeck([]) })
        expect(() => g1.submitMove({ type: "draw" })).toThrow()
    })
})
