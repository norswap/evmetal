import { describe, expect, test } from "bun:test"
import {
    computeDropIndex,
    type Direction,
    type DropEntry,
    dropDirectionVector,
    type Point,
    staggerDropDirection,
} from "#src/dropLocation"

// === Helpers =========================================================================================================

function card(x: number, y: number, index: number): DropEntry {
    return { center: { x, y }, index }
}

const LEFT: Direction = dropDirectionVector("LEFT")

/** Expects an `"index"` result with the given index. */
function expectIndex(pointer: Point, entries: DropEntry[], index: number, direction: Direction = LEFT): void {
    expect(computeDropIndex(pointer, entries, direction)).toEqual({ kind: "index", index })
}

// =====================================================================================================================

describe("computeDropIndex", () => {
    test("empty slot inserts at 0", () => {
        expectIndex({ x: 50, y: 50 }, [], 0)
    })

    test("vertical stack (bottom card lowest on screen)", () => {
        // Index 0 at y=100, index 2 at y=20: indices increase upward.
        const entries = [card(0, 100, 0), card(0, 60, 1), card(0, 20, 2)]
        expectIndex({ x: 0, y: 110 }, entries, 0) // below the bottom card
        expectIndex({ x: 0, y: 90 }, entries, 1) // just above the bottom card
        expectIndex({ x: 0, y: 55 }, entries, 2) // just above the middle card
        expectIndex({ x: 0, y: 10 }, entries, 3) // above the top card
    })

    test("horizontal stack (bottom card leftmost)", () => {
        const entries = [card(10, 0, 0), card(50, 0, 1), card(90, 0, 2)]
        expectIndex({ x: 0, y: 0 }, entries, 0)
        expectIndex({ x: 25, y: 0 }, entries, 1)
        expectIndex({ x: 75, y: 0 }, entries, 2) // nearest is the right card, pointer on its left side
        expectIndex({ x: 95, y: 0 }, entries, 3)
    })

    test("diagonal stack (indices increasing toward the top left)", () => {
        const entries = [card(100, 100, 0), card(86, 86, 1), card(72, 72, 2)]
        expectIndex({ x: 80, y: 80 }, entries, 2) // nearest is the middle card, pointer on its top-left side
        expectIndex({ x: 90, y: 90 }, entries, 1)
        expectIndex({ x: 110, y: 110 }, entries, 0)
        expectIndex({ x: 60, y: 60 }, entries, 3)
    })

    test("pointer outside the stack still resolves via the nearest card", () => {
        const entries = [card(10, 0, 0), card(50, 0, 1)]
        expectIndex({ x: 500, y: 200 }, entries, 2)
        expectIndex({ x: -500, y: 200 }, entries, 0)
    })

    test("single card uses the fallback direction", () => {
        const entries = [card(0, 0, 0)]
        expectIndex({ x: 10, y: 0 }, entries, 1, dropDirectionVector("LEFT"))
        expectIndex({ x: -10, y: 0 }, entries, 0, dropDirectionVector("LEFT"))
        expectIndex({ x: 0, y: -10 }, entries, 1, dropDirectionVector("BOTTOM"))
        expectIndex({ x: 0, y: 10 }, entries, 0, dropDirectionVector("BOTTOM"))
    })

    test("coincident centers use the fallback direction", () => {
        const entries = [card(0, 0, 0), card(0, 0, 1)]
        expectIndex({ x: 10, y: 1 }, entries, 1, LEFT)
        expectIndex({ x: -10, y: 1 }, entries, 0, LEFT)
    })

    test("an origin nearer than any card is a no-op", () => {
        const entries = [card(10, 0, 0), card(50, 0, 1)]
        expect(computeDropIndex({ x: 75, y: 0 }, entries, LEFT, { x: 80, y: 0 })).toEqual({ kind: "noop" })
        // Beyond the origin's cell, cards resolve normally again.
        expect(computeDropIndex({ x: 62, y: 0 }, entries, LEFT, { x: 80, y: 0 })).toEqual({ kind: "index", index: 2 })
    })

    test("an origin coincident with a card leaves the far side of that card reachable", () => {
        // The reflow of a "none" drag slides the following card exactly onto the origin. Beyond that card, insertions
        // must still resolve; on it or before it, the index is the dragged card's own, which the caller drops as a
        // no-op.
        const entries = [card(10, 0, 0), card(50, 0, 1)]
        expect(computeDropIndex({ x: 55, y: 2 }, entries, LEFT, { x: 50, y: 0 })).toEqual({ kind: "index", index: 2 })
        expect(computeDropIndex({ x: 50, y: 0 }, entries, LEFT, { x: 50, y: 0 })).toEqual({ kind: "index", index: 1 })
        expect(computeDropIndex({ x: 45, y: 0 }, entries, LEFT, { x: 50, y: 0 })).toEqual({ kind: "index", index: 1 })
    })

    test("a distant origin does not affect the result", () => {
        const entries = [card(10, 0, 0), card(50, 0, 1)]
        expect(computeDropIndex({ x: 25, y: 0 }, entries, LEFT, { x: 500, y: 500 })).toEqual({
            kind: "index",
            index: 1,
        })
    })
})

describe("dropDirectionVector", () => {
    test("cardinal and diagonal directions point toward increasing indices", () => {
        expect(dropDirectionVector("LEFT")).toEqual({ x: 1, y: 0 })
        expect(dropDirectionVector("RIGHT")).toEqual({ x: -1, y: 0 })
        expect(dropDirectionVector("TOP")).toEqual({ x: 0, y: 1 })
        expect(dropDirectionVector("BOTTOM")).toEqual({ x: 0, y: -1 })
        expect(dropDirectionVector("TOP_LEFT")).toEqual({ x: 1, y: 1 })
        expect(dropDirectionVector("BOTTOM_RIGHT")).toEqual({ x: -1, y: -1 })
    })
})

describe("staggerDropDirection", () => {
    test("full diagonals point toward the anchor corner", () => {
        expect(staggerDropDirection("STAGGER_TL", "14px", "14px")).toEqual({ x: -1, y: -1 })
        expect(staggerDropDirection("STAGGER_TR", "14px", "14px")).toEqual({ x: 1, y: -1 })
        expect(staggerDropDirection("STAGGER_BL", "14px", "14px")).toEqual({ x: -1, y: 1 })
        expect(staggerDropDirection("STAGGER_BR", "14px", "14px")).toEqual({ x: 1, y: 1 })
    })

    test("a zero offset drops that component", () => {
        expect(staggerDropDirection("STAGGER_TR", "14px", "0px")).toEqual({ x: 1, y: 0 })
        expect(staggerDropDirection("STAGGER_TR", "0", "14px")).toEqual({ x: 0, y: -1 })
        expect(staggerDropDirection("STAGGER_BL", "0px", "1em")).toEqual({ x: 0, y: 1 })
    })

    test("a negative offset flips that component", () => {
        expect(staggerDropDirection("STAGGER_TL", "-14px", "14px")).toEqual({ x: 1, y: -1 })
    })

    test("unparseable offsets count as positive", () => {
        expect(staggerDropDirection("STAGGER_TL", "var(--stagger)", "14px")).toEqual({ x: -1, y: -1 })
    })

    test("both offsets zero fall back to the corner diagonal", () => {
        expect(staggerDropDirection("STAGGER_BR", "0px", "0px")).toEqual({ x: 1, y: 1 })
    })
})
