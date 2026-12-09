# Lucky Raffle Draw (three.js)

A 3D raffle game: a glass jar full of folded tickets. Press **DRAW**, the camera zooms in, the tickets shuffle, one ticket levitates out of the jar, flies to the screen, unfolds, and shows the prize.

## Run it
Double-click `start.bat`, or run `node server.js` and open http://localhost:8080.
Everything (three.js, textures, fonts) is stored locally, so no internet is needed at the event.

## Controls
- **DRAW** button, or **Space**/**Enter**: draw a ticket. The same keys start the next draw.
- **F** or ⛶: fullscreen.
- ⚙ (bottom-right): prize stock, recent winners, and stock reset.

## Prizes
Edit `prizes.js`. Each prize's chance is its remaining quantity divided by all remaining prizes, like real tickets in a jar. Stock is saved in the browser, so a page refresh doesn't reset it. Editing the prize list resets the stock automatically.

## Assets
- three.js r170 (MIT)
- Wood textures and the `royal_esplanade` HDR environment map from the three.js examples
- Cinzel and Poppins fonts (SIL Open Font License)
- Sounds are generated in the browser with Web Audio
