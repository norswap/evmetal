# Cuttle Card Game

An implementation of the card game [Cuttle](https://en.wikipedia.org/wiki/Cuttle) built on top of the
`gameboard` package.

Difference from the original game:

- we renamed the cards to have evocative name instead of using suits & values
    - suits disappear, point cards of similar value can scuttle each other
- each player get their own deck instead of sharing a single deck

## Rules

### Objective

Be the first to control **point cards** whose values sum to your **goal**. The goal starts at **21** and drops
as you play **Sovereigns**: **14 / 10 / 5 / 0** for 1 / 2 / 3 / 4 Sovereigns (a fourth Sovereign wins outright).
You win the instant one of your own actions leaves your controlled points at or above your goal.

### Setup

Each player brings **their own deck** (four copies of each of the thirteen kinds). The first player is dealt
**5** cards, their opponent **6**; each keeps their remaining cards as their own face-down draw pile. Your hand
may never hold more than **8** cards.

### A turn

On your turn you take **exactly one** action:

- **Draw** the top card of your own deck (not allowed if your deck is empty or your hand already holds 8).
- **Pass** — only allowed when your own deck is empty. Three passes in a row end the game in a draw.
- **Play a card** in one of the ways below.

### Playing a card

Every card names a value and one or more ways it can be played:

- **For points** — place a point card (value 1–10) on your side; it counts toward your goal.
- **To scuttle** — discard a point card from your hand to destroy an opponent's point card of **lower value**
  (or **equal** value, which is allowed by default). Both cards go to the scrap.
- **For its effect** — a one-off, a permanent, or an attachment (see the table).

### The cards

| Card | Value | Effect (played for its effect) |
|------|:-----:|--------------------------------|
| **Rebellion** | 1 | One-off: scrap **all** point cards, both sides'. |
| **Dispel** | 2 | One-off: **counter** a pending one-off, or scrap a target permanent/attachment. |
| **Exhume** | 3 | One-off: take one card of your choice from the scrap pile into your hand. |
| **Gaslight** | 4 | One-off: your opponent discards two cards of their choice. |
| **Foresight** | 5 | One-off: discard one card, then draw three. |
| **Cataclysm** | 6 | One-off: scrap **all** permanents and attachments, both sides'. |
| **Prophecy** | 7 | One-off: reveal the top two of your deck; play one at once, the other stays on top. |
| **Third Eye** | 8 | Permanent: while it stands, you see your opponent's hand. |
| **Exile** | 9 | One-off: return a target opponent card on the field to its owner's hand. |
| **Champion** | 10 | Point card only — no effect. |
| **Thief** | — | Attachment: steal control of a target opponent point card. |
| **Warden** | — | Permanent: your **other** cards can't be targeted by the opponent. |
| **Sovereign** | — | Permanent: lowers your goal (see Objective). |

Cards with a value can always be played for points or to scuttle instead of for their effect.

### Countering (the Dispel window)

When a one-off is played, before it resolves the opponent may **counter** it with a **Dispel**; the original
player may then counter that Dispel, and so on. The chain resolves by parity: an **even** number of Dispels
leaves the one-off in force, an **odd** number **negates** it. Every card in the chain is scrapped either way.
Effects that ask a player to choose (Exhume's pick, Gaslight's discards, Foresight's discard, Prophecy's play)
make that choice **after** the counter window closes.

### Permanents, attachments & targeting

**Permanents** (Third Eye, Warden, Sovereign) stay on your side until scrapped. A **Thief** is an attachment
laid on an opponent's point card, flipping its control to you; stacking another Thief flips it back. A **Warden**
**wards** all your *other* cards — they can't be targeted by the opponent's Dispel, Exile or Thief (a lone
Warden can still be targeted; a second Warden protects the first).

A card returned to hand by an **Exile** may not be played on its owner's **next** turn.

