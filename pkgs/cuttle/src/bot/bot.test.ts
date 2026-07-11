import { describe, expect, test } from "bun:test"
import { attachBot, type Bot, createHeuristicBot, createRandomBot, legalMoves } from "#src/bot"
import { type Card, type CardKind, COPIES_PER_KIND, KINDS, makeCard } from "#src/game/card"
import { CuttleEngine } from "#src/game/engine"
import { createLocalGames } from "#src/game/game"
import type { Move, PlayerIndex } from "#src/game/moves"
import type { Snapshot } from "#src/game/state"

// Builds one player's deck the way engine.test.ts does: `prefix` up front (hand, then draw-pile top), padded
// with the remaining copies of every kind, ids tagged with the owner.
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

/** A small deterministic PRNG so games and bot tie-breaks are reproducible. */
function rng(seed: number): () => number {
    let a = seed >>> 0
    return () => {
        a |= 0
        a = (a + 0x6d2b79f5) | 0
        let t = Math.imul(a ^ (a >>> 15), 1 | a)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}

const engineWith = (p0: CardKind[], p1: CardKind[]) => new CuttleEngine({ decks: [deckFor(0, p0), deckFor(1, p1)] })

/** A six-card opening hand holding no Dispel, so the opponent cannot open a counter window. */
const NO_COUNTER: CardKind[] = ["champion", "champion", "champion", "champion", "exile", "exile"]

const kindsOf = (moves: Move[], as: "points" | "scuttle" | "effect") =>
    moves.filter(m => m.kind === "play" && m.as === as).map(m => (m.kind === "play" ? m.card : ""))

describe("legalMoves", () => {
    test("opening turn: draw is available, pass is not, and every hand point card can be banked", () => {
        const engine = engineWith(["champion", "rebellion", "gaslight", "thief", "warden"], [])
        const moves = legalMoves(engine.snapshot(0), { equalRankScuttle: true })
        expect(moves.some(m => m.kind === "draw")).toBe(true)
        expect(moves.some(m => m.kind === "pass")).toBe(false)
        const points = kindsOf(moves, "points")
        expect(points).toContain("champion#0@p0")
        expect(points).toContain("rebellion#0@p0")
        expect(points).not.toContain("thief#0@p0")
        expect(points).not.toContain("warden#0@p0")
    })

    test("a higher card can scuttle an opponent point card it beats", () => {
        const engine = engineWith(["champion"], ["gaslight"]) // Champion=10 beats Gaslight=4
        engine.apply(0, { kind: "draw" })
        engine.apply(1, { kind: "play", card: "gaslight#0@p1", as: "points" })
        const scuttles = legalMoves(engine.snapshot(0), { equalRankScuttle: true }).filter(
            m => m.kind === "play" && m.as === "scuttle",
        )
        expect(scuttles).toContainEqual({
            kind: "play",
            card: "champion#0@p0",
            as: "scuttle",
            targets: ["gaslight#0@p1"],
        })
    })

    test("a Warden shields the opponent's point cards from a Thief", () => {
        // p1 stands up a Warden, then plays a point card; p0's Thief may not target the shielded card.
        const engine = engineWith(["thief", "thief"], ["warden", "champion"])
        engine.apply(0, { kind: "draw" })
        engine.apply(1, { kind: "play", card: "warden#0@p1", as: "effect" })
        engine.apply(0, { kind: "draw" })
        engine.apply(1, { kind: "play", card: "champion#0@p1", as: "points" })
        const moves = legalMoves(engine.snapshot(0), { equalRankScuttle: true })
        expect(moves.some(m => m.kind === "play" && m.card.startsWith("thief") && m.as === "effect")).toBe(false)
    })

    test("in a counter window the responder may decline or respond with each Dispel it holds", () => {
        const engine = engineWith(["rebellion"], ["dispel"])
        engine.apply(0, { kind: "play", card: "rebellion#0@p0", as: "effect" })
        const view = engine.snapshot(1)
        expect(view.phase).toBe("reaction")
        const moves = legalMoves(view, { equalRankScuttle: true })
        expect(moves).toContainEqual({ kind: "decline" })
        expect(moves).toContainEqual({ kind: "respond", card: "dispel#0@p1" })
        expect(moves.every(m => m.kind === "decline" || m.kind === "respond")).toBe(true)
    })

    test("a pending choice enumerates a pick from each available card", () => {
        const engine = engineWith(["foresight", "champion", "gaslight", "cataclysm", "prophecy"], NO_COUNTER)
        engine.apply(0, { kind: "play", card: "foresight#0@p0", as: "effect" })
        const view = engine.snapshot(0)
        expect(view.phase).toBe("choice")
        const moves = legalMoves(view, { equalRankScuttle: true })
        expect(moves.length).toBe(view.yourHand.length)
        expect(moves.every(m => m.kind === "choose" && m.selection.length === 1)).toBe(true)
    })

    test("a Prophecy forces a play chosen from the revealed cards", () => {
        const engine = engineWith(
            ["prophecy", "exhume", "gaslight", "cataclysm", "thirdEye", "champion", "exile"],
            NO_COUNTER,
        )
        engine.apply(0, { kind: "play", card: "prophecy#0@p0", as: "effect" })
        const view = engine.snapshot(0)
        expect(view.phase).toBe("forcedPlay")
        const revealed = view.pending?.kind === "forcedPlay" ? (view.pending.cards ?? []) : []
        const revealedIds = new Set(revealed.map(c => c.id))
        const moves = legalMoves(view, { equalRankScuttle: true })
        expect(moves.length).toBeGreaterThan(0)
        expect(moves.every(m => m.kind === "play" && revealedIds.has(m.card))).toBe(true)
    })
})

/** Plays a whole game between two bots at the engine level, returning the final snapshot. Throws on any illegal move. */
function playOut(engine: CuttleEngine, bots: [Bot, Bot], cap = 2000): Snapshot {
    for (let step = 0; step < cap; step++) {
        const toAct = engine.snapshot(0).toAct
        const view = engine.snapshot(toAct)
        if (view.gameOver) return view
        engine.apply(toAct, bots[toAct].decide(view))
    }
    throw new Error("game did not terminate within the ply cap")
}

describe("self-play fuzz — no bot ever emits an illegal move", () => {
    const matchups: Array<[string, (seed: number) => [Bot, Bot]]> = [
        ["random vs random", s => [createRandomBot({ random: rng(s) }), createRandomBot({ random: rng(s + 7) })]],
        ["heuristic vs random", s => [createHeuristicBot({ random: rng(s) }), createRandomBot({ random: rng(s + 7) })]],
        [
            "heuristic vs heuristic",
            s => [createHeuristicBot({ random: rng(s) }), createHeuristicBot({ random: rng(s + 7) })],
        ],
    ]

    for (const [label, makeBots] of matchups) {
        test(`${label} runs many seeded games to completion`, () => {
            for (let seed = 1; seed <= 40; seed++) {
                const engine = new CuttleEngine({ random: rng(seed) })
                const final = playOut(engine, makeBots(seed))
                expect(final.gameOver).toBe(true)
            }
        })
    }
})

describe("strength", () => {
    test("the heuristic bot beats the random bot well over half the time", () => {
        let heuristicWins = 0
        let decisive = 0
        const games = 60
        for (let seed = 1; seed <= games; seed++) {
            const heuristicSeat: PlayerIndex = seed % 2 === 0 ? 0 : 1 // alternate to cancel the first-move edge
            const heuristic = createHeuristicBot({ random: rng(seed) })
            const random = createRandomBot({ random: rng(seed + 100) })
            const bots: [Bot, Bot] = heuristicSeat === 0 ? [heuristic, random] : [random, heuristic]
            const final = playOut(new CuttleEngine({ random: rng(seed) }), bots)
            if (final.winner === null) continue
            decisive++
            if (final.winner === heuristicSeat) heuristicWins++
        }
        expect(decisive).toBeGreaterThan(0)
        expect(heuristicWins / decisive).toBeGreaterThan(0.6)
    })
})

describe("attachBot driver", () => {
    test("drives a live CuttleGame to game over without error", async () => {
        const [g0, g1] = createLocalGames({ decks: [deckFor(0, []), deckFor(1, [])] })
        const detach0 = attachBot(g0, createHeuristicBot({ random: rng(1) }), { thinkMs: 0 })
        const detach1 = attachBot(g1, createHeuristicBot({ random: rng(2) }), { thinkMs: 0 })

        await new Promise<void>((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error("driver game did not finish")), 15_000)
            const check = () => {
                if (!g0.state.gameOver.get()) return
                clearTimeout(timeout)
                resolve()
            }
            g0.state.gameOver.subscribe(check)
            check()
        })

        detach0()
        detach1()
        expect(g0.state.gameOver.get()).toBe(true)
    })
})
