export type { Card, CardId, CardKind } from "#src/game/card"
export {
    beats,
    COPIES_PER_KIND,
    isPointCard,
    KINDS,
    kindName,
    makeCard,
    makeDeck,
    pointValue,
    shuffle,
} from "#src/game/card"

export { EFFECTS, effectOf } from "#src/game/cards"

export type {
    ChoiceRequest,
    ChoiceSource,
    EffectContext,
    EffectDef,
    EffectMode,
    TargetSpec,
    TargetZone,
} from "#src/game/effects"

export { CuttleEngine, type EngineOptions } from "#src/game/engine"

export { CuttleGame, createLocalGames, type OpponentMoveListener } from "#src/game/game"

export type {
    ChooseMove,
    DeclineMove,
    DrawMove,
    Move,
    PassMove,
    PlayAs,
    PlayerIndex,
    PlayMove,
    PrivateResult,
    RespondMove,
} from "#src/game/moves"
export { otherPlayer } from "#src/game/moves"
export type { PendingView, Phase, PointStackView, Snapshot } from "#src/game/state"
export { CuttleState } from "#src/game/state"
export type { Transport, Unsubscribe, Update } from "#src/game/transport"
export { LocalMatch } from "#src/game/transport"
