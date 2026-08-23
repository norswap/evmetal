import { useDragOperation, useDroppable } from "@dnd-kit/solid"
import { createMemo, For, type JSX } from "solid-js"
import { Card, type CardDisplay } from "#src/Card"
import { useGameBoard } from "#src/GameBoardContext"
import { type CardPlacement, resolveLayout, type SlotLayout } from "#src/layout"
import type { CardId, SlotId } from "#src/utils"

/**
 * What placeholder a card leaves behind when dragged from its slot:
 * - `"none"` (default): the card leaves the slot immediately, nothing is left behind & layout reflows
 * - `"clone"`: a clone of the card is left behind, style it via dnd-kit's `[data-dnd-placeholder]` attribute
 * - `"ghost"`: a hidden placeholder is left behind (takes up space)
 */
export type DragPlaceholderMode = "none" | "clone" | "ghost"

/**
 * What a slot displays at the prospective insertion position while a card hovers over it:
 * - `"ghost"` (default) — an empty gap sized like the dragged card, styleable via `[data-gb-placeholder]`.
 * - `"clone"` — a fresh render of the dragged card's component.
 * - a function — renders the returned element in the gap.
 */
export type DropPlaceholderMode = "ghost" | "clone" | ((cardId: CardId) => JSX.Element)

export interface CardSlotProps {
    /** Unique slot id within the board; a memorable one is minted if omitted. */
    id?: string
    /** How the slot's cards are positioned, with its layout-specific options (default `{ kind: "FREE" }`). */
    layout?: SlotLayout
    /** Which cards can be dragged out: `true` = all, `false` = none, `"top"` = only the top card (default `true`). */
    isDrag?: boolean | "top"
    /** Further restricts draggability: given a card id and its index in the slot (0 = bottom of the stack), returns
     * whether it may be dragged (applied after `isDrag`). */
    canDrag?: (cardId: CardId, index: number) => boolean
    /** Whether cards can be dropped here: `true` = at any position in the stack, `false` = nowhere, `"top"` = only at
     * the top of the stack. */
    isDrop?: boolean | "top"
    /** Further restricts dropping: given the id of the slot the card is dragged from, the dragged card's id, and the
     * index it would be inserted at (0 = bottom of the stack, counted with the dragged card excluded), returns whether
     * it may be dropped here (applied after `isDrop`). */
    canDrop?: (src: SlotId, cardId: CardId, index: number) => boolean
    /** What placeholder a card leaves behind when dragged from its slot. cf. {@link DragPlaceholderMode}. */
    dragPlaceholder?: DragPlaceholderMode
    /** What to display at the prospective insertion position while a card hovers over the slot (default `"ghost"`).
     * cf. {@link DropPlaceholderMode}. */
    dropPlaceholder?: DropPlaceholderMode
}

/** Sentinel standing for the drop-position placeholder in the slot's render list. */
const DROP_PLACEHOLDER = Symbol("gb-drop-placeholder")

/**
 * A named drag source & drop target. The cards it contains are read from {@link GameBoardController.slotContent}, and
 * renders according to the props.
 *
 * The slot renders each card from the render thunk registered by {@link GameBoardController#spawn}.
 *A card changing slots is recreated in its new slot — internal component state does not survive moves.
 *
 * ## Styling
 *
 * The component applies the following classes you can access for styling:
 * - `.gb-slot` — the slot box and drop target. Note that this has height 0 by default if it contains no cards, so
 *   height needs to be set for cards to be droppable inside. If you specify `grow: true`, use `min-{width,height}`
 *   instead.
 * - `.gb-slot.highlight-ok` / `.gb-slot.highlight-no` — these classes are attached to denote a card is hovering the
 *   slot and the slot rules mark this is a valid/invalid drop.
 * - `.gb-layout` — the single container the cards live under. Separate from `.gb-slot` for layouting purposes.
 *   You do not need to touch this unless you are using the `"FREE"` layout, in which case it can for instance be used
 *   as flex or grid container. It defines `--gb-count` (visible card count, drop-position placeholder included) and
 *   `--gb-extra` (extra card count)
 *   CSS variables, plus `data-gb-count` / `data-gb-extra` attribute twins (for attribute selectors, which CSS
 *   variables can't do).
 * - `.gb-card` — per-card wrapper. With `"FREE"` you can apply flex/grid items styles here.
 *   It carries `data-gb-card-id` / `data-gb-index` attributes (can be used for CSS selection) and the `--gb-index` CSS
 *   variable.
 * - `[data-dnd-placeholder]` — dnd-kit's placeholder for a card being dragged out. Style it to customize what a lifted
 *   card leaves behind. By default, this element is hidden when using a ghost placeholder, or no placeholder (in which
 *   case it's also removed from normal flow and should really not be styled). cf. {@link DragPlaceholderMode}
 * - `[data-gb-placeholder]` — the drop-position placeholder: an extra `.gb-card` div marking where a hovering card
 *   would be inserted. Style it to customize the gap (its content is controlled by the `dropPlaceholder` prop, cf.
 *   {@link DropPlaceholderMode}). Its value is the mode in effect — `"ghost"`, `"clone"` or `"custom"` for a render
 *   function — so styling can vary per mode (e.g. `[data-gb-placeholder="ghost"]` to outline only the empty gap).
 * - `.gb-bottom` — added to the bottom-most displayed `.gb-card` (the bottom of what `maxDisplayed` allows).
 * - `.gb-cue-extra` — added to the bottom-most displayed `.gb-card` whenever cards are extra to `maxDisplayed`.
 *   Staggered layouts draw a built-in cue (a stagger of shadows, cf. {@link CueExtra}) unless disabled via
 *   `cueExtra: false`.
 */
export function CardSlot(props: CardSlotProps): JSX.Element {
    const board = useGameBoard()
    const layout = createMemo(() => resolveLayout(props.layout))
    const slotId = board.registerSlot(props.id, props, () => layout().dropDirection)
    const droppable = useDroppable({ id: slotId })
    const op = useDragOperation()

    // "none" unless a card is hovering here; then "ok"/"no" per the controller's drop predicate.
    const dropValidity = (): "none" | "ok" | "no" => {
        const location = board.dropLocation()
        if (location === null || location.slotId !== slotId) return "none"
        return location.isValid ? "ok" : "no"
    }

    /** The `dropPlaceholder` mode, as published in `data-gb-placeholder`: a render function reads as `"custom"`. */
    const placeholderKind = (): "ghost" | "clone" | "custom" => {
        const mode = props.dropPlaceholder ?? "ghost"
        return typeof mode === "function" ? "custom" : mode
    }

    /** Content rendered inside the drop-position placeholder, per the `dropPlaceholder` prop. */
    const placeholderContent = (): JSX.Element => {
        const mode = props.dropPlaceholder ?? "ghost"
        if (mode === "ghost") return null
        const src = op.source()?.id as CardId | undefined
        if (src === undefined) return null
        return mode === "clone" ? board.renderCard(src) : mode(src)
    }

    /** The cards to render (bottom-most first), each one's {@link CardDisplay}, and the laid-out card counts that
     * size the `.gb-layout` container (via `layoutStyle`). */
    const rendered = createMemo((): Rendered => {
        // Convention: variables with a $ are temp vars only used to define other variables.
        // TODO enforce or refine this ^

        const l = layout()
        const isDrag = props.isDrag ?? true // TODO bad name ("top")
        const dragPlaceholderKind = props.dragPlaceholder ?? "none"
        const slotContent = board.slotContent[slotId]
        const $cardDragged = op.source()?.id as CardId | undefined
        const $isDraggedCardInSlot = $cardDragged !== undefined && slotContent.includes($cardDragged)
        const $numShown = Math.min(slotContent.length, l.maxDisplayed || Number.POSITIVE_INFINITY)

        // The card being dragged out of this slot, or undefined.
        // This card is still included in the slot's content.
        const cardDraggedOut = board.isDraggingCard() && $isDraggedCardInSlot ? $cardDragged : undefined

        // A card that has been dropped but is still animating, or undefined.
        // This card is already included in the slot's content.
        const $cardDroppedIn = !board.isDraggingCard() && $isDraggedCardInSlot ? $cardDragged : undefined

        // [Mutable] — Number of extra cards below the displayed stack (beyond `maxDisplayed`).
        let numExtra = slotContent.length - $numShown

        // [Mutable] — Cards for which we will render a DOM element.
        // This will include the card dragged out / dropped in, excepted if `isExtraDrag`.
        const domCards = slotContent.slice(numExtra)

        // The card is being dropped at the bottom of the rendered cards.
        const $isBottomDrop = domCards[0] === $cardDroppedIn

        // The topmost card made extra by `maxDisplayed`, or undefined if none is.
        const topExtraCard = numExtra > 0 ? slotContent[numExtra - 1] : undefined

        // [Mutable] — Number of cards that take space in the layout (include ghost, clone, cards dropping in).
        let numLaidOut = domCards.length

        // Is drag out with no drag placeholder left behind?
        const isNoPlaceholderDrag = dragPlaceholderKind === "none" && !!cardDraggedOut

        // Are we dragging out of a card that would now be extra because new cards were programaticaly (not through a
        // drag) added to the slot since the drag started.
        const isExtraDrag = !!cardDraggedOut && !domCards.includes(cardDraggedOut)

        // Whether this rendered card is hidden & out of the layout flow (rendered only so dnd-kit keeps its drag).
        const isParked = (cardId: CardId): boolean => (isNoPlaceholderDrag || isExtraDrag) && cardId === cardDraggedOut

        // The card is being dragged from the bottom of the rendered cards and leaves a ghost behind.
        const $isBottomGhostDrag = dragPlaceholderKind === "ghost" && domCards[0] === cardDraggedOut

        // We render the top extra card because we're ghost-dragging from the bottom or dropping to the bottom.
        const replacedBottom = !!topExtraCard && ($isBottomGhostDrag || $isBottomDrop)

        // A card being dragged out must always exist somewhere for dnd-kit to work.
        if (isExtraDrag) {
            --numExtra
            // The dragged card is out of flow, don't touch `numLaidOut`.
            // TODO isParked relationship?
            domCards.unshift(cardDraggedOut!) // comes first to preserve ordering in <For> (avoid breaking the drag)
        } else if (!isExtraDrag && isNoPlaceholderDrag) {
            --numLaidOut // The dragged part card is out of flow.
            if (topExtraCard) {
                // Show top extra card, achieving "instant reflow" as though the dragged card wasn't there.
                // (It will be taken out of flow below.)
                --numExtra
                ++numLaidOut
                domCards.unshift(topExtraCard)
                // TODO isParked relationship?
            }
        } else if (replacedBottom) {
            // Show top extra card, cf. {@link replacedBottomDrag }.
            // Otherwise, it would be incoherent/jarring: it makes the stack look empty when it isn't, and extra cues
            // might attach to an empty space.
            --numExtra
            // The card must overlap with the dragged or dropped card placeholder, don't touch `numLaidOut`.
            domCards.unshift(topExtraCard)
        }

        const $dropLocation = board.dropLocation()
        const hasDropPlaceholder =
            $dropLocation !== null &&
            $dropLocation.slotId === slotId &&
            $dropLocation.isValid &&
            $cardDragged !== undefined &&
            (!$isDraggedCardInSlot || $dropLocation.index !== slotContent.indexOf($cardDragged))

        // Drop index, including the dragged card when dragging within the same slot.
        // Guaranteed non-null if `hasDropPlaceholder === true`.
        let dropIndex = $dropLocation?.index ?? -1
        if (dropIndex >= 0 && $isDraggedCardInSlot && slotContent.indexOf($cardDragged) < dropIndex) ++dropIndex

        // Number of laid-out entries, placeholder included — what the layout positions against.
        const numFinal = numLaidOut + (hasDropPlaceholder ? 1 : 0)
        // TODO numFinal vs numLaidOut

        const displays: Record<CardId, CardDisplay> = {}
        const entries: (CardId | typeof DROP_PLACEHOLDER)[] = []
        // The placeholder's placement index among the laid-out entries.
        let dropPlaceholderPos = -1

        /** Records a {@link CardDisplay} into {@link displays}. */
        const display = (cardId: CardId, isDraggable: boolean, placement: CardPlacement): void => {
            displays[cardId] = {
                style: {
                    ...l.cardStyle(placement),
                    "--gb-index": placement.index,
                },
                index: placement.index,
                isBottom: placement.index === 0,
                carriesExtraCue: placement.index === 0 && placement.numExtra > 0,
                isDraggable,
            }
        }

        for (let i = 0, iFlow = 0; i < domCards.length; i++, iFlow++) {
            // `iFlow` is the in-flow index, skipping the non-layout card
            const cardId = domCards[i]

            if (isParked(cardId)) {
                // Card must exist (is being dragged) but we want it hidden and out of the flow.
                // There is at most one parked card.
                displays[cardId] = {
                    // Take the card out of the regular layout flow.
                    style: { position: "absolute" },
                    index: numFinal,
                    carriesExtraCue: false,
                    isBottom: false,
                    parked: true,
                    isDraggable: true, // must stay true for drag duration
                }
                --iFlow // out of flow, takes no space in layout
            } else {
                const iContent = slotContent.indexOf(cardId)

                if (hasDropPlaceholder && iContent === dropIndex) {
                    dropPlaceholderPos = iFlow
                    entries.push(DROP_PLACEHOLDER)
                }

                const isDraggable = (() => {
                    // Top extra card is not draggable, although since it only shows during a drag, this mostly prevents
                    // an unexpected `canDrag` call on a card that is not supposed to be draggable in the first place.
                    if (cardId === topExtraCard) return false
                    const slotAllowsDrag = isDrag === true || (isDrag === "top" && cardId === board.topCardOf(slotId))
                    return slotAllowsDrag && (props.canDrag?.(cardId, iContent) ?? true)
                })()

                const abovePlaceholder = hasDropPlaceholder && iContent >= dropIndex

                display(cardId, isDraggable, {
                    index: iFlow + (abovePlaceholder ? 1 : 0),
                    numCards: numFinal,
                    isAnchor: l.grow && iFlow === numLaidOut - 1,
                    numExtra,
                })

                // TODO: in the dropIndex computation, clarify the cases for a ghost drag

                // Overlay the top extra card with either
                // - a ghost drag placeholder at the bottom of the stack
                // - the new bottom card that is animating into the bottom slot
                if (replacedBottom && cardId === topExtraCard) --iFlow
            }
            entries.push(cardId)
        }

        if (hasDropPlaceholder && dropPlaceholderPos < 0) {
            dropPlaceholderPos = numLaidOut
            entries.push(DROP_PLACEHOLDER)
        }

        // The placeholder anchors the slot's grow box when no card can (it is then the only in-flow layout entry).
        let dropPlaceholderStyle: JSX.CSSProperties | null = null
        if (hasDropPlaceholder) {
            const size = board.dragSourceSize()
            dropPlaceholderStyle = {
                ...l.cardStyle({
                    index: dropPlaceholderPos,
                    numCards: numFinal,
                    isAnchor: l.grow && numLaidOut === 0,
                    numExtra,
                }),
                "--gb-index": dropPlaceholderPos,
                ...(placeholderKind() === "ghost" && size !== null
                    ? { width: `${size.width}px`, height: `${size.height}px`, "box-sizing": "border-box" }
                    : {}),
            }
        }

        return {
            entries,
            displays,
            hasDropPlaceholder,
            dropPlaceholderPos,
            dropPlaceholderStyle,
            numLaidOut: numFinal,
            numExtra,
        }
    })

    return (
        <div
            class="gb-slot"
            classList={{ "highlight-ok": dropValidity() === "ok", "highlight-no": dropValidity() === "no" }}
            ref={el => droppable.ref(el)}
        >
            <div
                class="gb-layout"
                ref={el => board.registerSlotLayout(slotId, el)}
                data-gb-count={rendered().numLaidOut}
                data-gb-extra={rendered().numExtra}
                style={{
                    ...layout().layoutStyle({ numVisible: rendered().numLaidOut, numExtra: rendered().numExtra }),
                    "--gb-count": rendered().numLaidOut,
                    "--gb-extra": rendered().numExtra,
                }}
            >
                <For each={rendered().entries}>
                    {entry =>
                        entry === DROP_PLACEHOLDER ? (
                            <div
                                class="gb-card"
                                data-gb-placeholder={placeholderKind()}
                                data-gb-index={rendered().dropPlaceholderPos}
                                style={rendered().dropPlaceholderStyle ?? undefined}
                            >
                                {placeholderContent()}
                            </div>
                        ) : (
                            <Card cardId={entry} display={rendered().displays[entry]}>
                                {board.renderCard(entry)}
                            </Card>
                        )
                    }
                </For>
            </div>
        </div>
    )
}

/**
 * The cards to render (bottom-most first), each one's {@link CardDisplay}, and the laid-out card counts that
 * size the `.gb-layout` container (via `layoutStyle`).
 */
interface Rendered {
    /** Entries to render (bottom-most first): card IDs, plus the drop-position placeholder when shown. */
    entries: (CardId | typeof DROP_PLACEHOLDER)[]
    /** Whether the drop-position placeholder is shown (a card is hovering here at a valid, distinct position).
     * Nothing outside the memo that computes it reads this; it is kept as the hook a future animation pass would need
     * to expose the parting to CSS. Drop it if that work does not materialize. */
    hasDropPlaceholder: boolean
    /** Display information for each card to render. */
    displays: Record<CardId, CardDisplay>
    /** The placeholder's placement index among the laid-out entries (-1 when none is shown). */
    dropPlaceholderPos: number
    /** Inline style positioning the placeholder, or null when none is shown. */
    dropPlaceholderStyle: JSX.CSSProperties | null
    /** Number of entries to "lay out" (placeholder included), i.e. {@link entries} minus rendered cards to remove from
     * flow & hide. */
    numLaidOut: number
    /** Number of extra cards that are not rendered. */
    numExtra: number
}
