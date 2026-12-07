# 0018. A board that stands upright is a rack, and its pieces fall

- Status: accepted
- Decided: 2026-12-04, in 0.5.0

## Context

Four in a row was drawn as the first game is, with thin rules between its
columns and a point on each free cell
([0015](0015-a-view-any-board-game-can-be-drawn-from.md)). It was sober, and
it read as a table more than as a game. The maintainer asked for the game to
be more fun, nearer the object people know: a rack that stands upright, with
holes, into which a disc is dropped.

Five drawings of one position were shown as pictures: the ruled columns, a
hole on each free cell with nothing around, the same in a frame, a grey panel
pierced with holes, and a blue panel with red and yellow discs. With them
came a question: whether a disc should be seen to fall.

## Decision

A board that stands upright is drawn as a rack, in a frame, and a disc falls
into it.

- **The engine says the board stands upright** (`upright` on the board): a
  piece put in a column falls to its lowest free cell. No adapter works it
  out from the size of the board or from which game it is.
- **The mod draws a rack for such a board.** A thin dim frame, a hole on each
  free cell, a line a row and no rule between the cells: eight lines above
  the prompt, as before, and four columns fewer.
- **Both seats play the same disc.** The engine gives one glyph, and the
  seat's color says whose it is. A hollow disc for one seat would read as a
  hole.
- **A disc that has just arrived falls.** It shows at the top of its column
  and comes down a row a frame, forty milliseconds a row. The line that wins
  a game is lit when the disc that makes it has landed, and blinks once.
- **Motion belongs to the drawing.** The engine answers a position and
  knows nothing of it. The mod's own drawing keeps what the last view held
  and plays what the next one adds (`hooks/motion.ts`). The first view of a
  board is shown as it is: no move is played back.
- **Nothing moves for a person who asked for less motion**, and nothing
  moves where the board is drawn with Buttons.

The colors stay the theme's. The frame was preferred to the panels, which
were the nearest to the object and the furthest from Claude Code.

## Consequences

- On this board the two seats are told apart by color alone, the two theme
  colors the mod uses. A terminal without colors cannot show whose disc is
  whose.
- The board has a frame. "No frame"
  ([0004](0004-the-board-in-the-band-above-the-prompt.md)) now holds for a
  board that lies flat.
- A clock runs on the drawing for as long as the board is up. It does
  nothing while nothing moves.
- The drawing of a tall board with rules between its columns is gone, and
  no game used it but this one. A tall board that lies flat would be ruled
  both ways, two lines a row, until a game needs better.
- The view has one more field, written in Rust and by hand in the mod's
  types. The game server sends positions and no view, so it is not
  redeployed, and a mod that was not updated plays against one that was.

## Alternatives

- **Holes with no frame.** Six lines and not eight. It was the smallest
  change, and it was the frame that made a rack of it.
- **A panel of color pierced with holes**, grey with the theme's two colors,
  or blue with red and yellow discs as the object is. Fixed colors do not
  follow the person's theme, and a filled panel is the loudest thing above
  the prompt.
- **A rack for any board taller than three rows.** A game with a tall board
  where nothing falls would be drawn as what it is not.
- **Moving the disc from the hooks module**, a view a frame. Every frame
  would cross from one thread to the other and draw the whole band again.
