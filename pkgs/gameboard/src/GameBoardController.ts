import type { DragDropProviderProps } from "@dnd-kit/solid"
import { type Accessor, type Component, createComponent, createSignal, type JSX, onCleanup } from "solid-js"
import { createStore, produce, type SetStoreFunction } from "solid-js/store"
import type { CardSlotProps } from "#src/CardSlot"
import { computeDropIndex, type Direction, type DropEntry, type Point } from "#src/dropLocation"
import { type CardId, freshId, recordId, type SlotId } from "#src/utils"

/**
 * The slice of {@link CardSlotProps} that the drag & drop machinery reads, documented there.
 */
export type SlotConfig = Pick<CardSlotProps, "isDrop" | "canDrop" | "dragPlaceholder">

/** A prospective or effective card insertion point: a slot, and an index into that slot's content — in the space that
 * excludes the dragged card (0 = bottom of the stack, length = top). */
export type DropLocation = {
    slotId: SlotId
    index: number
    /**
     * Whether {@link GameBoardController#canDrop} allows a drop at this position. The index is resolved from geometry
     * alone so that the slot's `canDrop` predicate can be asked about it, so a location exists for invalid drops too —
     * it is what drives the `.highlight-no` class. Only valid locations show a drop-position placeholder or move a card.
     */
    isValid: boolean
}

/** Temp state scoped to a single drag operation, held in {@link GameBoardController}'s `#drag` field (see there for
 * the lifetime rules). */
interface DragState {
    /** The dragged card's center at drag start, in document coordinates (cf. {@link computeDropIndex}'s `origin`),
     * or null if the source element could not be measured. */
    origin: Point | null
    /**
     * Snapshot of the drag target slot's laid-out cards, in document coordinates, captured when the slot becomes the
     * target — i.e. before its drop placeholder shows. All drop-location computations over the slot then use the
     * snapshot: measuring the live DOM instead oscillates, because showing the placeholder shifts the remaining cards
     * (and the whole `grow` layout box), which moves the insertion boundaries under the pointer, which can hide the
     * placeholder again, which shifts everything back, and so on.
     */
    geometry: { slotId: SlotId; entries: DropEntry[] } | null
}

/**
 * The reactive state and API for a single GameBoard, available within {@link GameBoardContext} via {@link useContext}.
 */
export class GameBoardController {
    //
    // === STATE =======================================================================================================

    /**
     * Maps {@link CardSlot} id to ordered list of {@link Card} IDs it holds.
     *
     * Cards are only moved out of here at the end of a drag. So a card being dragged is still in here, even though it
     * might not be visually displayed in the origin slot whenever {@link CardSlotProps#dragPlaceholder} is `"none"`.
     */
    readonly slotContent: Readonly<Record<string, CardId[]>>

    /** Solid's mutator function for {@link slotContent}. */
    readonly #setSlotContent: SetStoreFunction<Record<string, CardId[]>>

    /** Set of IDs used in this gameboard (both for {@link CardSlot}s and {@link Card}s. */
    readonly #usedIds = new Set<string>()

    /** Maps {@link Card} IDs to the render thunk for their user-supplied content. */
    readonly #cardRegistry = new Map<CardId, () => JSX.Element>()

    /** Maps {@link CardSlot} IDs to their drag & drop rules. */
    readonly #slotConfig = new Map<SlotId, SlotConfig>()

    /** Maps {@link CardSlot} IDs to their layout's {@link ResolvedLayout#dropDirection} — an accessor, since it is
     * derived from the `layout` prop rather than being one. */
    readonly #slotDropDirection = new Map<SlotId, () => Direction>()

    /** Maps {@link CardSlot} IDs to their `.gb-layout` element, measured to compute {@link dropLocation}. */
    readonly #slotLayoutElement = new Map<SlotId, HTMLElement>()

    /**
     * Whether a card drag is currently live. Set/unset on the drag start/end handlers.
     *
     * When not using a drag placeholder ({@link DragPlaceholderMode}), {@link CardSlot} excludes the dragged card from
     * its layout flow while this is true (a DOM node is still rendered, as is required).
     *
     * If we instead relied on `useDragOperation().status()`, there would exist a window of time (after we drop the
     * card, but before dnd-kit updates the operation status) where it would look as though the card was being dragged
     * out of the destination slot. This might be fine (only trigger a bogus unpainted render) but this is much more
     * robust.
     */
    readonly isDraggingCard: Accessor<boolean>

    /** Setter for {@link isDraggingCard}. */
    readonly #setIsDraggingCard: (dragging: boolean) => void

    /**
     * The live drag operation's temp state, or null when no drag is live. Created whole by {@link handleDragStart}
     * and dropped in a single assignment by {@link handleDragEnd}, so per-drag state cannot leak across operations.
     *
     * This is set immediately at drag start, while {@link isDraggingCard} is set one microtask later.
     *
     * This is necessary so that the Feedback plugin can measure the dragged card size and position (by reading this
     * field) before a reflow triggered by setting {@link isDraggingCard}. Otherwise, the reflow would destroy
     * the geometry information when no drag placeholders are being used.
     */
    #drag: DragState | null = null

    /**
     * Where the dragged card would be inserted if dropped right now, or null when no slot is hovered. Carries its own
     * {@link DropLocation#isValid} flag, so a location is present for drops the target slot refuses too.
     * Updated by {@link handleDragMove}, applied by {@link handleDragEnd}, and rendered by {@link CardSlot} as the
     * drop-position placeholder (cf. {@link CardSlotProps#dropPlaceholder}).
     *
     * @internal
     */
    readonly dropLocation: Accessor<DropLocation | null>

    /** Setter for {@link dropLocation}. */
    readonly #setDropLocation: (location: DropLocation | null) => void

    /**
     * The dragged card's rendered size, measured at drag start (null outside drags). Sizes the drop-position
     * placeholder in {@link CardSlot} when it doesn't render content of its own.
     *
     * @internal
     */
    readonly dragSourceSize: Accessor<{ width: number; height: number } | null>

    /** Setter for {@link dragSourceSize}. */
    readonly #setDragSourceSize: (size: { width: number; height: number } | null) => void

    // === INIT ========================================================================================================

    constructor() {
        ;[this.slotContent, this.#setSlotContent] = createStore<Record<string, CardId[]>>({})
        ;[this.isDraggingCard, this.#setIsDraggingCard] = createSignal(false)
        ;[this.dropLocation, this.#setDropLocation] = createSignal<DropLocation | null>(null)
        ;[this.dragSourceSize, this.#setDragSourceSize] = createSignal<{ width: number; height: number } | null>(null)
    }

    // === UTILS =======================================================================================================

    /** Returns the id of the card slot currently holding `cardId`, or undefined. */
    #slotOf(cardId: CardId): SlotId | undefined {
        for (const slotId of Object.keys(this.slotContent) as SlotId[]) {
            if (this.slotContent[slotId]?.includes(cardId)) return slotId
        }
        return undefined
    }

    // === INTERNAL API ================================================================================================

    /**
     * Called by {@link CardSlot} to registers itself with an id (or mints a memorable one), erroring on duplicate id.
     *
     * `config` must be the slot's live props object (to preserve reactivity, don't copy or spread), and `dropDirection`
     * its layout's {@link ResolvedLayout#dropDirection}.
     *
     * @returns the slot id
     * @internal
     */
    readonly registerSlot = (id: string | undefined, config: SlotConfig, dropDirection: () => Direction): SlotId => {
        const slotId = id !== undefined ? recordId<SlotId>(this.#usedIds, id) : freshId<SlotId>(this.#usedIds)
        this.#setSlotContent(slotId, [])
        this.#slotConfig.set(slotId, config)
        this.#slotDropDirection.set(slotId, dropDirection)
        onCleanup(() => {
            for (const cardId of this.slotContent[slotId]) {
                this.#cardRegistry.delete(cardId)
                this.#usedIds.delete(cardId)
            }
            this.#setSlotContent(produce(loc => delete loc[slotId]))
            this.#slotConfig.delete(slotId)
            this.#slotDropDirection.delete(slotId)
            this.#slotLayoutElement.delete(slotId)
            this.#usedIds.delete(slotId)
        })
        return slotId
    }

    /**
     * Called by {@link CardSlot} to hand over its `.gb-layout` element, measured to compute {@link dropLocation}.
     * @internal
     */
    readonly registerSlotLayout = (slotId: SlotId, element: HTMLElement): void => {
        this.#slotLayoutElement.set(slotId, element)
    }

    /**
     * Renders a fresh instance of the card's user component (undefined for an unknown card).
     * @internal
     */
    readonly renderCard = (cardId: CardId): JSX.Element => {
        return this.#cardRegistry.get(cardId)?.()
    }

    /**
     * Resolves the @dnd-kit feedback mode for the card being dragged or dropped.
     *
     * For cards being dragged, the feedback mode derives from {@link CardSlotProps#dragPlaceholder} (cf.
     * {@link DragPlaceholderMode})
     *
     * - both "ghost" and "none" map to "default" feedback: dnd-kit leave a hidden space-keeping placeholder behind
     *   - for "none" we simply manually remove the element from the usual flow in {@link CardSlot} so it doesn't take
     *     up any space in the layout (but the element still exists)
     * - "clone" maps to "clone" feedback — instead of a space-keeping placeholder, a clone is left behind, which
     *   is synchronized with the element being dragged
     *
     * For cards being dropped, the feedback mode is always "default", we want the card drop to animate into the
     * empty placeholder.
     *
     * @internal
     */
    readonly resolveFeedback = (cardId: string | number): "default" | "clone" => {
        if (this.#drag === null) return "default"
        const slotId = typeof cardId === "string" ? this.#slotOf(cardId as CardId) : undefined
        const cfg = slotId !== undefined ? this.#slotConfig.get(slotId) : undefined
        return (cfg?.dragPlaceholder ?? "none") === "clone" ? "clone" : "default"
    }

    /**
     * Records that a drag is live (see {@link isDraggingCard}) and measures the dragged card's size.
     * @internal
     */
    readonly handleDragStart = (event: Parameters<NonNullable<DragDropProviderProps["onDragStart"]>>[0]): void => {
        /** cf. `#drag` docstring for explanations */
        this.#drag = { origin: null, geometry: null }
        const element = event.operation.source?.element
        if (element !== undefined) {
            const rect = element.getBoundingClientRect()
            this.#setDragSourceSize({ width: rect.width, height: rect.height })
            this.#drag.origin = {
                x: rect.left + rect.width / 2 + window.scrollX,
                y: rect.top + rect.height / 2 + window.scrollY,
            }
        }
        queueMicrotask(() => {
            if (this.#drag !== null) this.#setIsDraggingCard(true)
        })
    }

    /**
     * Tracks the drag to update {@link dropLocation}: resolves the insertion index (cf. {@link #prospectiveIndex}) and
     * asks the target slot whether a drop there is allowed.
     *
     * @internal
     */
    readonly handleDragMove = (event: Parameters<NonNullable<DragDropProviderProps["onDragMove"]>>[0]): void => {
        const drag = this.#drag
        if (drag === null) return

        const cardId = event.operation.source?.id
        const targetSlot = event.operation.target?.id
        if (typeof cardId !== "string" || typeof targetSlot !== "string" || !(targetSlot in this.slotContent)) {
            this.#setDropLocation(null)
            return
        }

        // The dragged card's visual center: the card is grabbed at an arbitrary point, so its overlay is offset from
        // the cursor, and insertion must be judged from where the card is seen, not where the cursor is.
        const $center = event.operation.shape?.current.center ?? event.operation.position.current
        const draggedCenter = { x: $center.x + window.scrollX, y: $center.y + window.scrollY }

        const slotId = targetSlot as SlotId
        const index = this.#prospectiveIndex(drag, slotId, cardId as CardId, draggedCenter)
        this.#setDropLocation({ slotId, index, isValid: this.canDrop(cardId, slotId, index) })
    }

    /**
     * Where the dragged card would land in `slotId`, from geometry alone: the insertion index nearest to the dragged
     * card's visual center, against the slot's geometry snapshot (cf. {@link computeDropIndex},
     * {@link DragState#geometry}).
     *
     * Deliberately ignores whether the drop is allowed — {@link SlotConfig#canDrop} receives this index, so resolving
     * it must not depend on the predicate. That includes `isDrop: "top"` slots, which must see the position actually
     * hovered in order to refuse the ones below the top. Only `isDrop: false` slots skip the measuring: no index of
     * theirs is ever valid.
     */
    #prospectiveIndex(drag: DragState, slotId: SlotId, cardId: CardId, draggedCenter: Point): number {
        const cfg = this.#slotConfig.get(slotId)!
        const content = this.slotContent[slotId]
        // The content in the space excluding the dragged card, which drop indices are relative to.
        const excluded = content.filter(id => id !== cardId)

        if (cfg.isDrop === false) return excluded.length

        const layoutElement = this.#slotLayoutElement.get(slotId)
        if (layoutElement === undefined) return excluded.length

        if (drag.geometry?.slotId !== slotId) {
            const entries: DropEntry[] = []
            for (const el of layoutElement.querySelectorAll(
                ":scope > .gb-card[data-gb-index]:not([data-gb-placeholder])",
            )) {
                const rect = el.getBoundingClientRect()
                const center = {
                    x: rect.left + rect.width / 2 + window.scrollX,
                    y: rect.top + rect.height / 2 + window.scrollY,
                }
                const elCardId = el.getAttribute("data-gb-card-id")
                if (elCardId === null || elCardId === cardId) continue
                const index = excluded.indexOf(elCardId as CardId)
                if (index >= 0) entries.push({ center, index })
            }
            drag.geometry = { slotId, entries }
        }

        // In the card's own slot, its drag-start position is the own-position dead zone (cf. computeDropIndex).
        const origin = content.includes(cardId) ? (drag.origin ?? undefined) : undefined
        const dropDirection = this.#slotDropDirection.get(slotId)!()
        const result = computeDropIndex(draggedCenter, drag.geometry.entries, dropDirection, origin)
        return result.kind === "index" ? result.index : content.indexOf(cardId)
    }

    /**
     * Applies a drop: moves the dragged card to the {@link dropLocation} within a valid target slot.
     *
     * @internal
     */
    readonly handleDragEnd = (event: Parameters<NonNullable<DragDropProviderProps["onDragEnd"]>>[0]): void => {
        try {
            if (event.canceled) return
            const cardId = event.operation.source?.id
            if (typeof cardId !== "string") return

            const targetSlot = event.operation.target?.id
            if (typeof targetSlot !== "string" || !(targetSlot in this.slotContent)) return

            const sourceSlot = this.#slotOf(cardId as CardId)
            if (sourceSlot === undefined) return

            const content = this.slotContent[targetSlot]
            const numExcluded = sourceSlot === targetSlot ? content.length - 1 : content.length
            const location = this.dropLocation()
            const index = location !== null && location.slotId === targetSlot ? location.index : numExcluded

            if (!this.canDrop(cardId, targetSlot, index)) return

            // Reinserting the card where it already sits would be a no-op.
            if (sourceSlot === targetSlot && index === content.indexOf(cardId as CardId)) return

            this.moveCard(cardId, targetSlot, index)
        } finally {
            this.#drag = null
            this.#setIsDraggingCard(false)
            this.#setDropLocation(null)
            this.#setDragSourceSize(null)
        }
    }

    // === PUBLIC API ==================================================================================================

    /** Returns the topmost card id in `slotId`, or undefined if empty/unknown. */
    readonly topCardOf = (slotId: string): CardId | undefined => {
        const cards = this.slotContent[slotId]
        return cards?.[cards.length - 1]
    }

    /**
     * Registers a new card, rendering `component` with `props`, into the {@link CardSlot} with the given `slotId`.
     * The component is instantiated by whichever slot displays the card (see {@link renderCard}).
     *
     * The `component` render function is invoked every time the card enters a new slot. As such, the component's
     * internal state doesn't survive slot moves and needs to be entirely derivable from external stores and signals.
     *
     * @returns the new card's id.
     */
    readonly spawn = <P extends Record<string, unknown>>(
        args: {
            slotId: string
            component: Component<P>
            cardId?: string
        } & (Record<never, never> extends P ? { props?: P } : { props: P }),
    ): CardId => {
        const { slotId, component } = args
        const props = (args.props ?? {}) as P
        const cardId = args.cardId ? recordId<CardId>(this.#usedIds, args.cardId) : freshId<CardId>(this.#usedIds)
        this.#cardRegistry.set(cardId, () => createComponent(component, props))
        this.#setSlotContent(slotId, cards => [...cards, cardId])
        return cardId
    }

    /**
     * Removes `cardId` from its current slot and inserts it into `toSlotId` at `index` (clamped to `[0, length]`).
     * Append with `index = length`.
     *
     * Currently never called for a card that is already in the destination slot.
     */
    readonly moveCard = (cardId: string, toSlotId: string, index: number): void => {
        const fromSlot = this.#slotOf(cardId as CardId)
        if (fromSlot === undefined || !(toSlotId in this.slotContent)) return
        this.#setSlotContent(
            produce(loc => {
                const from = loc[fromSlot]
                from.splice(from.indexOf(cardId as CardId), 1)
                const to = loc[toSlotId]
                to.splice(Math.max(0, Math.min(index, to.length)), 0, cardId as CardId)
            }),
        )
    }

    /**
     * Whether the card can be dropped in the slot at `index`, an insertion index into the slot's content excluding the
     * dragged card (cf. {@link DropLocation}).
     *
     * Used to determine what happens when dragging the card to the slot, as well as setting the highligh-ok and
     * highlight-no classes on the card slot.
     */
    readonly canDrop = (cardId: string, targetSlotId: string, index: number): boolean => {
        if (!(targetSlotId in this.slotContent)) return false
        const cfg = this.#slotConfig.get(targetSlotId as SlotId)!
        if (cfg.isDrop === false) return false
        const src = this.#slotOf(cardId as CardId)
        // Should never happen: a dragged card stays in its slot until the drag ends.
        if (src === undefined) return false
        // `"top"` refuses every other position rather than retargeting it, so a drop aimed lower is rejected, and the
        // slot highlights as invalid while the card hovers there.
        if (cfg.isDrop === "top") {
            const content = this.slotContent[targetSlotId]
            const topIndex = src === targetSlotId ? content.length - 1 : content.length
            if (index !== topIndex) return false
        }
        return cfg.canDrop?.(src, cardId as CardId, index) ?? true
    }
}
