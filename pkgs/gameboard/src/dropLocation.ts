/**
 * Pure geometry for computing where a dragged card would be inserted in a slot ("drop index"), from the dragged
 * card's center and the measured centers of the slot's laid-out cards. DOM-free: takes data, returns data.
 */

import type { SlotLayoutStagger } from "#src/layouts/stagger"

/** A 2D point, in screen coordinates (y grows downward). */
export type Point = { x: number; y: number }

/** A 2D direction: a vector whose components are each -1, 0 or 1 (y grows downward). */
export type Direction = { x: -1 | 0 | 1; y: -1 | 0 | 1 }

/**
 * The direction of a slot's stacking order, named after where the bottom card (index 0) sits: e.g. `"LEFT"` = index 0
 * at the left with indices increasing rightward, `"BOTTOM_RIGHT"` = index 0 at the bottom right with indices
 * increasing toward the top left.
 *
 * (Note that stagger layouts ({@link SlotLayoutStagger}) are named after the top card, which is the opposite.)
 *
 * Only used as a fallback when fewer than two laid-out cards can be measured — with two or more, the direction is
 * measured from the actual card positions. So only the general direction matters, not its exact angle.
 */
export type DropDirection =
    | "LEFT"
    | "RIGHT"
    | "TOP"
    | "BOTTOM"
    | "TOP_LEFT"
    | "TOP_RIGHT"
    | "BOTTOM_LEFT"
    | "BOTTOM_RIGHT"

/** Maps a {@link DropDirection} to a {@link Direction} pointing toward increasing card indices. */
export function dropDirectionVector(direction: DropDirection): Direction {
    switch (direction) {
        case "LEFT":
            return { x: 1, y: 0 }
        case "RIGHT":
            return { x: -1, y: 0 }
        case "TOP":
            return { x: 0, y: 1 }
        case "BOTTOM":
            return { x: 0, y: -1 }
        case "TOP_LEFT":
            return { x: 1, y: 1 }
        case "TOP_RIGHT":
            return { x: -1, y: 1 }
        case "BOTTOM_LEFT":
            return { x: 1, y: -1 }
        case "BOTTOM_RIGHT":
            return { x: -1, y: -1 }
    }
}

/**
 * Derives a stagger layout's drop direction from its anchor corner and stagger offsets.
 *
 * This allows deriving the index where to insert a card in a stack.
 * - If a stack is laid out left-to-right (bottom = left), then dropping a card to the right of index X should insert it at index X+1.
 * - If it's laid out right-to-left (bottom = right), then it should insert at index X.
 *
 * A drop direction of (1,1) means the stack is laid out from bottom-left (bottom card) to top-right.
 * If a component is 0, it means the stack is laid out purely horizontally or vertically.
 *
 * This supports negative staggers (though they're not generally supported), but only for values that parse as floats
 * (i.e. doesn't include CSS values, which always register as positive).
 *
 * We use both the anchor corner and the stagger such that e.g. a STAGGER_TR layout with a 0 x offset registers
 * as purely vertical (0,1). If both staggers are 0, the direction is purely determined by the anchor corner.
 */
export function staggerDropDirection(kind: SlotLayoutStagger["kind"], staggerX: string, staggerY: string): Direction {
    // Unit vector pointing at the anchor corner, i.e. toward increasing indices.
    const cornerX: -1 | 1 = kind === "STAGGER_TR" || kind === "STAGGER_BR" ? 1 : -1
    const cornerY: -1 | 1 = kind === "STAGGER_BL" || kind === "STAGGER_BR" ? 1 : -1
    const component = (corner: -1 | 1, cssLength: string): -1 | 0 | 1 => {
        const parsed = Number.parseFloat(cssLength)
        if (Number.isNaN(parsed) || parsed > 0) return corner
        return parsed === 0 ? 0 : corner === 1 ? -1 : 1
    }
    const x = component(cornerX, staggerX)
    const y = component(cornerY, staggerY)
    return x === 0 && y === 0 ? { x: cornerX, y: cornerY } : { x, y }
}

/**
 * A measured, laid-out card of the slot targeted by a drag, as input to {@link computeDropIndex}. `index` is the
 * card's position in the target slot's content in the space that *excludes* the dragged card (so inserting below this
 * card = `index`, above it = `index + 1`).
 */
export type DropEntry = { center: Point; index: number }

/**
 * Result of {@link computeDropIndex}:
 * - `"index"` — insert the dragged card at `index` (in the target slot's content, excluding the dragged card).
 * - `"noop"` — the dragged card hovers its own drag-start position: a drop would leave it where it already is.
 */
export type DropIndexResult = { kind: "index"; index: number } | { kind: "noop" }

/**
 * Computes where the dragged card would be inserted among the measured `entries` of the target slot (which
 * must be in stacking order, bottom-most first), from its visual center `draggedCardCenter`.
 *
 * The position is decided by finding the entry that is nearest to the dragged card center. whether the insertion lands
 * below or above it in the stack is decided by projecting the dragged card's center on the local stack direction,
 * measured from the card's neighbors' centers. `fallbackDirection` substitutes for that direction when there is only a
 * single entry.
 *
 * Entries must come from a geometry that the result itself cannot alter — e.g. a snapshot of the slot's layout taken
 * before any drop placeholder showed (cf. `GameBoardController`). Feeding back live measurements oscillates: showing
 * the placeholder shifts the cards, which moves the decision boundaries under the pointer, which can flip the result.
 *
 * `origin` is the dragged card's own position at drag start, to pass when the target slot is the card's source slot:
 * when the dragged card's center sits *strictly* closer to it than to any card, the result is `"noop"` — the
 * own-position dead zone. The comparison has to be strict (`<`, not `<=`): with a `"none"` {@link DragPlaceholderMode},
 * the reflow on drag start slides the following card exactly onto the origin, and a tie would then turn that card's
 * whole neighbourhood into a dead zone, making every position beyond it unreachable.
 */
export function computeDropIndex(
    draggedCardCenter: Point,
    entries: readonly DropEntry[],
    fallbackDirection: Direction,
    origin?: Point,
): DropIndexResult {
    if (entries.length === 0) return { kind: "index", index: 0 }

    let nearest = 0
    let nearestDist = Number.POSITIVE_INFINITY
    for (let i = 0; i < entries.length; i++) {
        const dx = entries[i].center.x - draggedCardCenter.x
        const dy = entries[i].center.y - draggedCardCenter.y
        const dist = dx * dx + dy * dy
        if (dist < nearestDist) {
            nearest = i
            nearestDist = dist
        }
    }

    if (origin !== undefined) {
        const dx = origin.x - draggedCardCenter.x
        const dy = origin.y - draggedCardCenter.y
        if (dx * dx + dy * dy < nearestDist) return { kind: "noop" }
    }

    const entry = entries[nearest]

    // Local direction toward increasing indices, between the neighbours' centers (falling back on the entry's own).
    const below = entries[nearest - 1]?.center ?? entry.center
    const above = entries[nearest + 1]?.center ?? entry.center
    let direction: Point = { x: above.x - below.x, y: above.y - below.y }
    if (direction.x === 0 && direction.y === 0) direction = fallbackDirection

    // Distance of the dragged card's center to nearest entry center, normalized to the direction.
    const relative =
        (draggedCardCenter.x - entry.center.x) * direction.x + (draggedCardCenter.y - entry.center.y) * direction.y
    return { kind: "index", index: relative > 0 ? entry.index + 1 : entry.index }
}
