# Grid Thief

Sudoku for phones.

- **Solo:** Standard, 6x6, 6x4 and Symboku (symbols in place of digits), each with its own best times.
- **Race:** Standard, Pyramid (9x9, 6x6, 6x4, 6x6, 9x9) and Marathon (3, 5, 7 or 9 puzzles).
- **VS:** Grid Thief, Heist (finish a line to take your rival's squares in it), Blitz (three minutes) and Earthquake (hidden multipliers and hidden quakes).

## Put it online (free, about 15 minutes, works from a phone)

1. Unzip this folder.
2. Make a free account at github.com. Create a new repository called `grid-thief`, choose "uploading an existing file", and upload every file from the folder. Commit.
3. Make a free account at render.com, signing in with GitHub.
4. Choose New, then Web Service, and pick the `grid-thief` repository. Set:
   - Language: Node
   - Build command: `npm install`
   - Start command: `npm start`
   - Instance type: Free
5. When it finishes, Render shows your address, ending in `.onrender.com`. That is your app.

## Put it on each phone

Open the address in Chrome, tap the three-dot menu, then "Add to Home screen". It gets its own icon and opens full screen.

## Play

One player taps Race or VS and sends the invite link or reads out the code. The other enters the code and taps Join. The player who made the match picks the difficulty and starts it. No friend around? Tap "Play a robot instead" and pick its speed.

## Good to know

- On Render's free plan the server sleeps after 15 quiet minutes. The first person to open the app may wait about a minute.
- Matches live in the server's memory. If it sleeps or restarts, unfinished matches and win counts are cleared.
- If a phone drops its connection, reopening the app puts that player back in the match.

## Change the rules

In `server.js`, near the top: `LOCK_MS` is the lock after a wrong digit, `MAX_MISTAKES` is how many wrong digits lose the game (change `MAX` in `index.html` to match), `THINK` is how long the robot takes to spot each kind of step, `FIT` tunes that for each difficulty, `DELAY` slows every robot at once (2 is half speed), `ROBOT` makes the other speeds slower or quicker, `TUNE` balances it for each mode and difficulty, `BLITZ_MS` is how long Blitz lasts, `TRAPS` sets the hazards and multipliers in Earthquake, Watch Your Step and Landmines, `CLUES` and `RULES` in `engine.js` set how many digits and which solving techniques each difficulty may need, and `LINE_POINTS` is the row, column and box bonus. If you change the bonus, change `BONUS` in `index.html` to match.

## Run it on a computer

`npm install`, then `npm start`, then open http://localhost:3000

New in 3.2: Watch Your Step and Landmines, in both Race and VS. In VS, some holes pay 5x and a landmine costs 1 point.

New in 3.2.3: the robot thinks longer on harder puzzles, has an Insane speed, and the difficulty you pick for Race and VS is now used (it was always Medium before).

New in 3.3: Master and Legend, which can't be solved without notes. Medium and up now come from `BANK`, a set of puzzles sorted by the solving skill they need and reshuffled every time.

New in 3.4: `engine.js` makes a fresh puzzle every time and sorts it by the techniques it needs. The robot now solves the puzzle step by step and stalls on hard steps. Solo has Sprints. Upload `engine.js` along with the other files.

New in 3.4.1: Sprints have five difficulties, set by `SPRINT_LEVELS` in `index.html`.

## Adding a variant

`engine.js` holds one master generator that makes and grades every sudoku, plus a short recipe for each variant (`RECIPES`, `HIDDEN` and `SPRINTS`). Add a recipe for the new variant, then run `npm run check`. It makes puzzles for every level, size and recipe and checks each one with a separate solver.
