import { describe, expect, test } from "bun:test"
import { type Card, type CardKind, COPIES_PER_KIND, KINDS, makeCard } from "#src/game/card"
import { CuttleEngine, type EngineOptions } from "#src/game/engine"
import { createLocalGames } from "#src/game/game"
import type { Move, PlayerIndex } from "#src/game/moves"

// Builds one player's deck: `prefix` cards (hand first, then draw-pile top) padded with the remaining copies
// of every kind. Player 0 keeps deck[0..4] in hand and deck[5..] as their draw pile; player 1 keeps
// deck[0..5] in hand and deck[6..] as their draw pile. Ids are tagged with the owner so they stay unique.
function deckFor(owner: 0 | 1, prefix: CardKind[]): Card[] {
    const counts: Partial<Record<CardKind, number>> = {}
    const out: Card[] = []
    const push = (kind: CardKind) => {
        const copy = counts[kind] ?? 0
        counts[kind] = copy + 1
        out.push(makeCard(kind, copy, owner))
    }
    for (const kind of prefix) push(kind)
    for (const kind of KINDS) while ((counts[kind] ?? 0) < COPIES_PER_KIND) push(kind)
    return out
}

type Setup = { engine: CuttleEngine; d0: Card[]; d1: Card[] }

function game(p0: CardKind[], p1: CardKind[], opts: Omit<EngineOptions, "decks"> = {}): Setup {
    const d0 = deckFor(0, p0)
    const d1 = deckFor(1, p1)
    return { engine: new CuttleEngine({ ...opts, decks: [d0, d1] }), d0, d1 }
}

function play(engine: CuttleEngine, script: [PlayerIndex, Move][]): void {
    for (const [player, move] of script) engine.apply(player, move)
}

const scrapIds = (engine: CuttleEngine) =>
    engine
        .snapshot(0)
        .scrap.map(c => c.id)
        .sort()

describe("deal & basics", () => {
    test("each player is dealt from their own deck: 5 and 6, with their own draw piles", () => {
        const s0 = game([], []).engine.snapshot(0)
        expect(s0.yourHand.length).toBe(5)
        expect(s0.oppHandCount).toBe(6)
        expect(s0.yourDeckCount).toBe(47)
        expect(s0.oppDeckCount).toBe(46)
        expect(s0.turn).toBe(0)
        expect(s0.toAct).toBe(0)
        expect(s0.goalYou).toBe(21)
    })

    test("drawing takes the top of your own deck privately and passes the turn", () => {
        const { engine, d0 } = game([], [])
        expect(engine.apply(0, { kind: "draw" })).toEqual([{ type: "drew", card: d0[5] }])
        expect(engine.snapshot(0).yourHand.length).toBe(6)
        expect(engine.snapshot(0).turn).toBe(1)
    })
})

describe("scuttle", () => {
    test("a higher-value card scraps an opponent point card and itself", () => {
        const { engine, d0, d1 } = game(
            ["champion", "exhume", "gaslight", "cataclysm", "prophecy"],
            ["foresight", "exhume", "gaslight", "cataclysm", "prophecy", "thirdEye"],
        )
        play(engine, [
            [0, { kind: "draw" }],
            [1, { kind: "play", card: d1[0].id, as: "points" }],
            [0, { kind: "play", card: d0[0].id, as: "scuttle", targets: [d1[0].id] }],
        ])
        expect(engine.pointsOf(0)).toBe(0)
        expect(engine.pointsOf(1)).toBe(0)
        expect(scrapIds(engine)).toEqual([d0[0].id, d1[0].id].sort())
    })

    test("equal values scuttle by default, but not when the option is off", () => {
        const hands: [CardKind[], CardKind[]] = [
            ["champion", "exhume", "gaslight", "cataclysm", "prophecy"],
            ["champion", "exhume", "gaslight", "cataclysm", "prophecy", "thirdEye"],
        ]
        const start = (opts: Omit<EngineOptions, "decks">) => {
            const s = game(hands[0], hands[1], opts)
            s.engine.apply(0, { kind: "draw" })
            s.engine.apply(1, { kind: "play", card: s.d1[0].id, as: "points" })
            return s
        }

        const on = start({})
        on.engine.apply(0, { kind: "play", card: on.d0[0].id, as: "scuttle", targets: [on.d1[0].id] })
        expect(on.engine.pointsOf(1)).toBe(0)

        const off = start({ equalRankScuttle: false })
        expect(() =>
            off.engine.apply(0, { kind: "play", card: off.d0[0].id, as: "scuttle", targets: [off.d1[0].id] }),
        ).toThrow()
    })
})

describe("one-offs", () => {
    test("Rebellion scraps all point cards on both sides", () => {
        const { engine, d0, d1 } = game(
            ["rebellion", "exhume", "gaslight", "cataclysm", "prophecy"],
            ["champion", "foresight", "gaslight", "cataclysm", "prophecy", "thirdEye"],
        )
        play(engine, [
            [0, { kind: "play", card: d0[1].id, as: "points" }],
            [1, { kind: "play", card: d1[0].id, as: "points" }],
            [0, { kind: "play", card: d0[0].id, as: "effect" }],
        ])
        expect(engine.pointsOf(0)).toBe(0)
        expect(engine.pointsOf(1)).toBe(0)
    })

    test("a single Dispel counters (negates) a one-off", () => {
        const { engine, d0, d1 } = game(
            ["rebellion", "exhume", "gaslight", "cataclysm", "prophecy"],
            ["champion", "dispel", "gaslight", "cataclysm", "prophecy", "thirdEye"],
        )
        play(engine, [
            [0, { kind: "play", card: d0[1].id, as: "points" }],
            [1, { kind: "play", card: d1[0].id, as: "points" }],
            [0, { kind: "play", card: d0[0].id, as: "effect" }],
            [1, { kind: "respond", card: d1[1].id }],
        ])
        expect(engine.pointsOf(0)).toBe(3) // Exhume kept as a point card
        expect(engine.pointsOf(1)).toBe(10)
        expect(scrapIds(engine)).toEqual([d0[0].id, d1[1].id].sort())
    })

    test("countering the counter lets the one-off resolve", () => {
        const { engine, d0, d1 } = game(
            ["rebellion", "dispel", "gaslight", "cataclysm", "prophecy"],
            ["champion", "dispel", "gaslight", "cataclysm", "prophecy", "thirdEye"],
        )
        play(engine, [
            [0, { kind: "play", card: d0[2].id, as: "points" }],
            [1, { kind: "play", card: d1[0].id, as: "points" }],
            [0, { kind: "play", card: d0[0].id, as: "effect" }],
            [1, { kind: "respond", card: d1[1].id }],
            [0, { kind: "respond", card: d0[1].id }],
        ])
        expect(engine.pointsOf(0)).toBe(0)
        expect(engine.pointsOf(1)).toBe(0)
    })

    test("Foresight discards one then draws three", () => {
        const { engine, d0 } = game(
            ["foresight", "exhume", "gaslight", "cataclysm", "prophecy"],
            ["champion", "exile", "gaslight", "cataclysm", "prophecy", "thirdEye"],
        )
        engine.apply(0, { kind: "play", card: d0[0].id, as: "effect" })
        expect(engine.snapshot(0).phase).toBe("choice")
        const drawn = engine.apply(0, { kind: "choose", selection: [d0[1].id] })
        expect(drawn.length).toBe(3)
        const s = engine.snapshot(0)
        expect(s.yourHand.length).toBe(6) // 5 - Foresight - discard + 3 drawn
        expect(s.yourDeckCount).toBe(44) // 47 - 3 drawn
        expect(scrapIds(engine)).toEqual([d0[0].id, d0[1].id].sort())
    })

    test("Exhume's scrap pick is deferred until after the counter window", () => {
        const { engine, d0, d1 } = game(
            ["exhume", "gaslight", "cataclysm", "prophecy", "thirdEye"],
            ["champion", "exile", "gaslight", "cataclysm", "prophecy", "thirdEye"],
        )
        engine.apply(0, { kind: "play", card: d0[1].id, as: "points" }) // Gaslight (4) as a point card
        engine.apply(1, { kind: "play", card: d1[0].id, as: "scuttle", targets: [d0[1].id] })
        engine.apply(0, { kind: "play", card: d0[0].id, as: "effect" })
        expect(engine.snapshot(0).phase).toBe("choice")
        engine.apply(0, { kind: "choose", selection: [d0[1].id] })
        expect(engine.snapshot(0).yourHand.map(c => c.id)).toContain(d0[1].id)
        expect(scrapIds(engine)).toEqual([d0[0].id, d1[0].id].sort()) // Champion + Exhume; Gaslight was retrieved
    })

    test("a countered Exhume is negated and takes nothing", () => {
        const { engine, d0, d1 } = game(
            ["exhume", "gaslight", "cataclysm", "prophecy", "thirdEye"],
            ["champion", "dispel", "gaslight", "cataclysm", "prophecy", "thirdEye"],
        )
        play(engine, [
            [0, { kind: "play", card: d0[1].id, as: "points" }],
            [1, { kind: "play", card: d1[0].id, as: "scuttle", targets: [d0[1].id] }],
            [0, { kind: "play", card: d0[0].id, as: "effect" }],
            [1, { kind: "respond", card: d1[1].id }],
        ])
        const s = engine.snapshot(0)
        expect(s.phase).toBe("turn")
        expect(s.turn).toBe(1)
        expect(s.yourHand.length).toBe(3) // 5 - Gaslight - Exhume, nothing retrieved
    })

    test("Gaslight makes the opponent discard two", () => {
        const { engine, d0, d1 } = game(
            ["gaslight", "exhume", "cataclysm", "prophecy", "thirdEye"],
            ["champion", "exile", "foresight", "cataclysm", "prophecy", "thirdEye"],
        )
        engine.apply(0, { kind: "play", card: d0[0].id, as: "effect" })
        expect(engine.snapshot(1).toAct).toBe(1)
        engine.apply(1, { kind: "choose", selection: [d1[0].id, d1[1].id] })
        const s = engine.snapshot(1)
        expect(s.yourHand.length).toBe(4)
        expect(s.turn).toBe(1)
    })

    test("Prophecy reveals two cards and plays one; the other stays on your deck", () => {
        const { engine, d0 } = game(
            ["prophecy", "exhume", "gaslight", "cataclysm", "thirdEye", "champion", "exile"],
            ["champion", "exile", "foresight", "cataclysm", "prophecy", "thirdEye"],
        )
        engine.apply(0, { kind: "play", card: d0[0].id, as: "effect" })
        expect(engine.snapshot(0).pending?.kind).toBe("forcedPlay")
        engine.apply(0, { kind: "play", card: d0[5].id, as: "points" }) // the revealed Champion
        expect(engine.pointsOf(0)).toBe(10)
        expect(engine.snapshot(0).yourDeckCount).toBe(46) // 47 - the played Champion; the other stays on top
    })

    test("Exile bounces an opponent point card to hand and freezes it for one turn", () => {
        const { engine, d0, d1 } = game(
            ["exile", "exhume", "gaslight", "cataclysm", "thirdEye"],
            ["champion", "foresight", "gaslight", "cataclysm", "prophecy", "thirdEye"],
        )
        play(engine, [
            [0, { kind: "draw" }],
            [1, { kind: "play", card: d1[0].id, as: "points" }],
            [0, { kind: "play", card: d0[0].id, as: "effect", targets: [d1[0].id] }],
        ])
        const s1 = engine.snapshot(1)
        expect(s1.yourHand.map(c => c.id)).toContain(d1[0].id)
        expect(engine.pointsOf(1)).toBe(0)
        expect(s1.frozenCard?.id).toBe(d1[0].id)
        expect(() => engine.apply(1, { kind: "play", card: d1[0].id, as: "points" })).toThrow()
    })

    test("Exile on an attachment returns it to its holder and reverts control", () => {
        const { engine, d0, d1 } = game(
            ["champion", "exile", "gaslight", "cataclysm", "thirdEye"],
            ["thief", "foresight", "gaslight", "cataclysm", "prophecy", "thirdEye"],
        )
        play(engine, [
            [0, { kind: "play", card: d0[0].id, as: "points" }],
            [1, { kind: "play", card: d1[0].id, as: "effect", targets: [d0[0].id] }],
            [0, { kind: "play", card: d0[1].id, as: "effect", targets: [d1[0].id] }],
        ])
        expect(engine.pointsOf(0)).toBe(10)
        expect(engine.pointsOf(1)).toBe(0)
        expect(engine.snapshot(1).yourHand.map(c => c.id)).toContain(d1[0].id)
    })
})

describe("permanents & attachments", () => {
    test("Thief steals control of an opponent point card", () => {
        const { engine, d0, d1 } = game(
            ["thief", "exile", "gaslight", "cataclysm", "thirdEye"],
            ["champion", "foresight", "gaslight", "cataclysm", "prophecy", "thirdEye"],
        )
        play(engine, [
            [0, { kind: "draw" }],
            [1, { kind: "play", card: d1[0].id, as: "points" }],
            [0, { kind: "play", card: d0[0].id, as: "effect", targets: [d1[0].id] }],
        ])
        expect(engine.pointsOf(0)).toBe(10)
        expect(engine.pointsOf(1)).toBe(0)
        const yours = engine.snapshot(0).yourPoints
        expect(yours.length).toBe(1)
        expect(yours[0].controller).toBe(0)
        expect(yours[0].owner).toBe(1)
    })

    test("a Warden protects other point cards from a Thief", () => {
        const { engine, d0, d1 } = game(
            ["thief", "exile", "gaslight", "cataclysm", "thirdEye"],
            ["warden", "champion", "gaslight", "cataclysm", "prophecy", "thirdEye"],
        )
        play(engine, [
            [0, { kind: "draw" }],
            [1, { kind: "play", card: d1[0].id, as: "effect" }],
            [0, { kind: "draw" }],
            [1, { kind: "play", card: d1[1].id, as: "points" }],
        ])
        expect(() => engine.apply(0, { kind: "play", card: d0[0].id, as: "effect", targets: [d1[1].id] })).toThrow(
            /Warden|protected/,
        )
    })

    test("a Sovereign lowers the goal to 14, enabling a win", () => {
        const { engine, d0 } = game(
            ["sovereign", "champion", "gaslight", "cataclysm", "thirdEye"],
            ["foresight", "exile", "gaslight", "cataclysm", "prophecy", "thirdEye"],
        )
        play(engine, [
            [0, { kind: "play", card: d0[0].id, as: "effect" }],
            [1, { kind: "draw" }],
            [0, { kind: "play", card: d0[1].id, as: "points" }],
            [1, { kind: "draw" }],
            [0, { kind: "play", card: d0[2].id, as: "points" }],
        ])
        const s = engine.snapshot(0)
        expect(s.goalYou).toBe(14)
        expect(s.pointsYou).toBe(14)
        expect(s.gameOver).toBe(true)
        expect(s.winner).toBe(0)
    })

    test("Third Eye reveals the opponent's hand only to its controller", () => {
        const { engine, d0 } = game(
            ["thirdEye", "champion", "gaslight", "cataclysm", "prophecy"],
            ["foresight", "exile", "gaslight", "cataclysm", "prophecy", "thirdEye"],
        )
        engine.apply(0, { kind: "play", card: d0[0].id, as: "effect" })
        expect(engine.snapshot(0).oppHand?.length).toBe(6)
        expect(engine.snapshot(1).oppHand).toBeNull()
    })
})

describe("CuttleGame client", () => {
    test("a move updates the mover's state and notifies the opponent", () => {
        const [g0, g1] = createLocalGames({ decks: [deckFor(0, []), deckFor(1, [])] })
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
        const [, g1] = createLocalGames({ decks: [deckFor(0, []), deckFor(1, [])] })
        expect(() => g1.submitMove({ kind: "draw" })).toThrow()
    })
})
