import { describe, expect, test } from "bun:test"
import { type Card, type CardKind, COPIES_PER_KIND, KINDS, makeCard } from "#src/game/card"
import { CuttleEngine, type EngineOptions } from "#src/game/engine"
import { createLocalGames } from "#src/game/game"
import type { Move, PlayerIndex } from "#src/game/moves"

// Builds a full deck whose first entries are `prefix` (padded with the remaining copies of every kind).
// The deal: deck[0..4] is player 0's hand, deck[5..10] is player 1's hand, deck[11..] is the draw pile.
// Instance ids are assigned per kind in order of first appearance, e.g. the first Champion is "champion#0".
function deckOf(prefix: CardKind[]): Card[] {
    const counts: Partial<Record<CardKind, number>> = {}
    const out: Card[] = []
    const push = (kind: CardKind) => {
        const copy = counts[kind] ?? 0
        counts[kind] = copy + 1
        out.push(makeCard(kind, copy))
    }
    for (const kind of prefix) push(kind)
    for (const kind of KINDS) while ((counts[kind] ?? 0) < COPIES_PER_KIND) push(kind)
    return out
}

function run(deck: Card[], script: [PlayerIndex, Move][], opts: Omit<EngineOptions, "deck"> = {}): CuttleEngine {
    const engine = new CuttleEngine({ ...opts, deck })
    for (const [player, move] of script) engine.apply(player, move)
    return engine
}

const scrapIds = (engine: CuttleEngine) =>
    engine
        .snapshot(0)
        .scrap.map(c => c.id)
        .sort()

describe("deal & basics", () => {
    test("player 0 gets 5, player 1 gets 6, rest is the deck", () => {
        const s0 = new CuttleEngine({ deck: deckOf([]) }).snapshot(0)
        expect(s0.yourHand.length).toBe(5)
        expect(s0.oppHandCount).toBe(6)
        expect(s0.deckCount).toBe(41)
        expect(s0.turn).toBe(0)
        expect(s0.toAct).toBe(0)
        expect(s0.goalYou).toBe(21)
    })

    test("drawing takes the top card privately and passes the turn", () => {
        const deck = deckOf([])
        const engine = new CuttleEngine({ deck })
        expect(engine.apply(0, { kind: "draw" })).toEqual([{ type: "drew", card: deck[11] }])
        expect(engine.snapshot(0).yourHand.length).toBe(6)
        expect(engine.snapshot(0).turn).toBe(1)
    })
})

describe("scuttle", () => {
    const base: CardKind[] = ["champion", "exhume", "gaslight", "cataclysm", "prophecy"]

    test("a higher-value card scraps an opponent point card and itself", () => {
        const deck = deckOf([...base, "foresight", "exhume", "gaslight", "cataclysm", "prophecy", "thirdEye", "dispel"])
        const engine = run(deck, [
            [0, { kind: "draw" }],
            [1, { kind: "play", card: deck[5].id, as: "points" }],
            [0, { kind: "play", card: deck[0].id, as: "scuttle", targets: [deck[5].id] }],
        ])
        expect(engine.pointsOf(0)).toBe(0)
        expect(engine.pointsOf(1)).toBe(0)
        expect(scrapIds(engine)).toEqual([deck[0].id, deck[5].id].sort())
    })

    test("equal values scuttle by default, but not when the option is off", () => {
        const prefix: CardKind[] = ["champion", "exhume", "gaslight", "cataclysm", "prophecy", "champion"]
        const script: [PlayerIndex, Move][] = [
            [0, { kind: "draw" }],
            [1, { kind: "play", card: deckOf(prefix)[5].id, as: "points" }],
        ]
        const deck = deckOf(prefix)
        const scuttle: Move = { kind: "play", card: deck[0].id, as: "scuttle", targets: [deck[5].id] }

        const on = run(deck, [...script, [0, scuttle]])
        expect(on.pointsOf(1)).toBe(0)

        const off = new CuttleEngine({ deck: deckOf(prefix), equalRankScuttle: false })
        off.apply(0, { kind: "draw" })
        off.apply(1, { kind: "play", card: deck[5].id, as: "points" })
        expect(() => off.apply(0, scuttle)).toThrow()
    })
})

describe("one-offs", () => {
    test("Rebellion scraps all point cards on both sides", () => {
        const deck = deckOf([
            "rebellion",
            "exhume",
            "gaslight",
            "cataclysm",
            "prophecy",
            "champion",
            "foresight",
            "gaslight",
            "cataclysm",
            "prophecy",
            "thirdEye",
        ])
        const engine = run(deck, [
            [0, { kind: "play", card: deck[1].id, as: "points" }],
            [1, { kind: "play", card: deck[5].id, as: "points" }],
            [0, { kind: "play", card: deck[0].id, as: "effect" }],
        ])
        expect(engine.pointsOf(0)).toBe(0)
        expect(engine.pointsOf(1)).toBe(0)
    })

    test("a single Dispel counters (negates) a one-off", () => {
        const deck = deckOf([
            "rebellion",
            "exhume",
            "gaslight",
            "cataclysm",
            "prophecy",
            "champion",
            "dispel",
            "gaslight",
            "cataclysm",
            "prophecy",
            "thirdEye",
        ])
        const engine = run(deck, [
            [0, { kind: "play", card: deck[1].id, as: "points" }],
            [1, { kind: "play", card: deck[5].id, as: "points" }],
            [0, { kind: "play", card: deck[0].id, as: "effect" }],
            [1, { kind: "respond", card: deck[6].id }],
        ])
        expect(engine.pointsOf(0)).toBe(3) // Exhume kept as a point card
        expect(engine.pointsOf(1)).toBe(10)
        expect(scrapIds(engine)).toEqual([deck[0].id, deck[6].id].sort())
    })

    test("countering the counter lets the one-off resolve", () => {
        const deck = deckOf([
            "rebellion",
            "dispel",
            "gaslight",
            "cataclysm",
            "prophecy",
            "champion",
            "dispel",
            "gaslight",
            "cataclysm",
            "prophecy",
            "thirdEye",
        ])
        const engine = run(deck, [
            [0, { kind: "play", card: deck[2].id, as: "points" }],
            [1, { kind: "play", card: deck[5].id, as: "points" }],
            [0, { kind: "play", card: deck[0].id, as: "effect" }],
            [1, { kind: "respond", card: deck[6].id }],
            [0, { kind: "respond", card: deck[1].id }],
        ])
        expect(engine.pointsOf(0)).toBe(0)
        expect(engine.pointsOf(1)).toBe(0)
    })

    test("Foresight discards one then draws three", () => {
        const deck = deckOf([
            "foresight",
            "exhume",
            "gaslight",
            "cataclysm",
            "prophecy",
            "champion",
            "exile",
            "gaslight",
            "cataclysm",
            "prophecy",
            "thirdEye",
        ])
        const engine = new CuttleEngine({ deck })
        engine.apply(0, { kind: "play", card: deck[0].id, as: "effect" })
        expect(engine.snapshot(0).phase).toBe("choice")
        const drawn = engine.apply(0, { kind: "choose", selection: [deck[1].id] })
        expect(drawn.length).toBe(3)
        const s = engine.snapshot(0)
        expect(s.yourHand.length).toBe(6) // 5 - Foresight - discard + 3 drawn
        expect(s.deckCount).toBe(38)
        expect(scrapIds(engine)).toEqual([deck[0].id, deck[1].id].sort())
    })

    test("Exhume's scrap pick is deferred until after the counter window", () => {
        const deck = deckOf([
            "exhume",
            "gaslight",
            "cataclysm",
            "prophecy",
            "thirdEye",
            "champion",
            "exile",
            "gaslight",
            "cataclysm",
            "prophecy",
            "thirdEye",
        ])
        const engine = new CuttleEngine({ deck })
        engine.apply(0, { kind: "play", card: deck[1].id, as: "points" }) // Gaslight (4) as a point card
        engine.apply(1, { kind: "play", card: deck[5].id, as: "scuttle", targets: [deck[1].id] })
        engine.apply(0, { kind: "play", card: deck[0].id, as: "effect" })
        expect(engine.snapshot(0).phase).toBe("choice")
        engine.apply(0, { kind: "choose", selection: [deck[1].id] })
        expect(engine.snapshot(0).yourHand.map(c => c.id)).toContain(deck[1].id)
        expect(scrapIds(engine)).toEqual([deck[0].id, deck[5].id].sort()) // Champion + Exhume; Gaslight was retrieved
    })

    test("a countered Exhume is negated and takes nothing", () => {
        const deck = deckOf([
            "exhume",
            "gaslight",
            "cataclysm",
            "prophecy",
            "thirdEye",
            "champion",
            "dispel",
            "gaslight",
            "cataclysm",
            "prophecy",
            "thirdEye",
        ])
        const engine = run(deck, [
            [0, { kind: "play", card: deck[1].id, as: "points" }],
            [1, { kind: "play", card: deck[5].id, as: "scuttle", targets: [deck[1].id] }],
            [0, { kind: "play", card: deck[0].id, as: "effect" }],
            [1, { kind: "respond", card: deck[6].id }],
        ])
        const s = engine.snapshot(0)
        expect(s.phase).toBe("turn")
        expect(s.turn).toBe(1)
        expect(s.yourHand.length).toBe(3) // 5 - Gaslight - Exhume, nothing retrieved
    })

    test("Gaslight makes the opponent discard two", () => {
        const deck = deckOf([
            "gaslight",
            "exhume",
            "cataclysm",
            "prophecy",
            "thirdEye",
            "champion",
            "exile",
            "foresight",
            "cataclysm",
            "prophecy",
            "thirdEye",
        ])
        const engine = new CuttleEngine({ deck })
        engine.apply(0, { kind: "play", card: deck[0].id, as: "effect" })
        expect(engine.snapshot(1).toAct).toBe(1)
        engine.apply(1, { kind: "choose", selection: [deck[5].id, deck[6].id] })
        const s = engine.snapshot(1)
        expect(s.yourHand.length).toBe(4)
        expect(s.turn).toBe(1)
    })

    test("Prophecy reveals two cards and plays one; the other stays on the deck", () => {
        const deck = deckOf([
            "prophecy",
            "exhume",
            "gaslight",
            "cataclysm",
            "thirdEye",
            "champion",
            "exile",
            "foresight",
            "cataclysm",
            "prophecy",
            "thirdEye",
            "champion",
            "exile",
        ])
        const engine = new CuttleEngine({ deck })
        engine.apply(0, { kind: "play", card: deck[0].id, as: "effect" })
        const pending = engine.snapshot(0).pending
        expect(pending?.kind).toBe("forcedPlay")
        engine.apply(0, { kind: "play", card: deck[11].id, as: "points" })
        expect(engine.pointsOf(0)).toBe(10)
        expect(engine.snapshot(0).deckCount).toBe(40) // 41 - the played Champion; the other stays on top
    })

    test("Exile bounces an opponent point card to hand and freezes it for one turn", () => {
        const deck = deckOf([
            "exile",
            "exhume",
            "gaslight",
            "cataclysm",
            "thirdEye",
            "champion",
            "foresight",
            "gaslight",
            "cataclysm",
            "prophecy",
            "thirdEye",
        ])
        const engine = run(deck, [
            [0, { kind: "draw" }],
            [1, { kind: "play", card: deck[5].id, as: "points" }],
            [0, { kind: "play", card: deck[0].id, as: "effect", targets: [deck[5].id] }],
        ])
        const s1 = engine.snapshot(1)
        expect(s1.yourHand.map(c => c.id)).toContain(deck[5].id)
        expect(engine.pointsOf(1)).toBe(0)
        expect(s1.frozenCard?.id).toBe(deck[5].id)
        expect(() => engine.apply(1, { kind: "play", card: deck[5].id, as: "points" })).toThrow()
    })

    test("Exile on an attachment returns it to its holder and reverts control", () => {
        const deck = deckOf([
            "champion",
            "exile",
            "gaslight",
            "cataclysm",
            "thirdEye",
            "thief",
            "foresight",
            "gaslight",
            "cataclysm",
            "prophecy",
            "thirdEye",
        ])
        const engine = run(deck, [
            [0, { kind: "play", card: deck[0].id, as: "points" }],
            [1, { kind: "play", card: deck[5].id, as: "effect", targets: [deck[0].id] }],
            [0, { kind: "play", card: deck[1].id, as: "effect", targets: [deck[5].id] }],
        ])
        expect(engine.pointsOf(0)).toBe(10)
        expect(engine.pointsOf(1)).toBe(0)
        expect(engine.snapshot(1).yourHand.map(c => c.id)).toContain(deck[5].id)
    })
})

describe("permanents & attachments", () => {
    test("Thief steals control of an opponent point card", () => {
        const deck = deckOf([
            "thief",
            "exile",
            "gaslight",
            "cataclysm",
            "thirdEye",
            "champion",
            "foresight",
            "gaslight",
            "cataclysm",
            "prophecy",
            "thirdEye",
        ])
        const engine = run(deck, [
            [0, { kind: "draw" }],
            [1, { kind: "play", card: deck[5].id, as: "points" }],
            [0, { kind: "play", card: deck[0].id, as: "effect", targets: [deck[5].id] }],
        ])
        expect(engine.pointsOf(0)).toBe(10)
        expect(engine.pointsOf(1)).toBe(0)
        const yours = engine.snapshot(0).yourPoints
        expect(yours.length).toBe(1)
        expect(yours[0].controller).toBe(0)
        expect(yours[0].owner).toBe(1)
    })

    test("a Warden protects other point cards from a Thief", () => {
        const deck = deckOf([
            "thief",
            "exile",
            "gaslight",
            "cataclysm",
            "thirdEye",
            "warden",
            "champion",
            "gaslight",
            "cataclysm",
            "prophecy",
            "thirdEye",
        ])
        const engine = run(deck, [
            [0, { kind: "draw" }],
            [1, { kind: "play", card: deck[5].id, as: "effect" }],
            [0, { kind: "draw" }],
            [1, { kind: "play", card: deck[6].id, as: "points" }],
        ])
        expect(() => engine.apply(0, { kind: "play", card: deck[0].id, as: "effect", targets: [deck[6].id] })).toThrow(
            /Warden|protected/,
        )
    })

    test("a Sovereign lowers the goal to 14, enabling a win", () => {
        const deck = deckOf([
            "sovereign",
            "champion",
            "gaslight",
            "cataclysm",
            "thirdEye",
            "foresight",
            "exile",
            "gaslight",
            "cataclysm",
            "prophecy",
            "thirdEye",
        ])
        const engine = run(deck, [
            [0, { kind: "play", card: deck[0].id, as: "effect" }],
            [1, { kind: "draw" }],
            [0, { kind: "play", card: deck[1].id, as: "points" }],
            [1, { kind: "draw" }],
            [0, { kind: "play", card: deck[2].id, as: "points" }],
        ])
        const s = engine.snapshot(0)
        expect(s.goalYou).toBe(14)
        expect(s.pointsYou).toBe(14)
        expect(s.gameOver).toBe(true)
        expect(s.winner).toBe(0)
    })

    test("Third Eye reveals the opponent's hand only to its controller", () => {
        const deck = deckOf([
            "thirdEye",
            "champion",
            "gaslight",
            "cataclysm",
            "prophecy",
            "foresight",
            "exile",
            "gaslight",
            "cataclysm",
            "prophecy",
            "thirdEye",
        ])
        const engine = run(deck, [[0, { kind: "play", card: deck[0].id, as: "effect" }]])
        expect(engine.snapshot(0).oppHand?.length).toBe(6)
        expect(engine.snapshot(1).oppHand).toBeNull()
    })
})

describe("CuttleGame client", () => {
    test("a move updates the mover's state and notifies the opponent", () => {
        const [g0, g1] = createLocalGames({ deck: deckOf([]) })
        const seen: Move[] = []
        g1.onOpponentMove(m => seen.push(m))

        expect(g0.state.yourHand.get().length).toBe(5)
        const results = g0.submitMove({ kind: "draw" })

        expect(results[0]?.type).toBe("drew")
        expect(g0.state.yourHand.get().length).toBe(6)
        expect(seen).toEqual([{ kind: "draw" }])
        expect(g1.state.turn.get()).toBe(1)
        expect(g1.state.toAct.get()).toBe(1)
        expect(g1.state.oppHandCount.get()).toBe(6)
        expect(g1.state.oppHand.get()).toBeNull()
    })

    test("acting out of turn throws", () => {
        const [, g1] = createLocalGames({ deck: deckOf([]) })
        expect(() => g1.submitMove({ kind: "draw" })).toThrow()
    })
})
