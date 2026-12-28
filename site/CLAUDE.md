# The static site (`site/`)

The web root. `app.py` serves everything under here as static files with
GitHub-Pages-style directory indexes. No build step, no bundler — pages are
self-contained HTML with inline `<style>`/`<script>`.

**`site/index.html` carries no comments, and that is deliberate.** There is no
build step, so every comment is shipped to every visitor and is the first thing
anyone sees on view-source; a page explaining itself paragraph by paragraph
reads as machine-written. It had ~900 lines of them and they were deleted
wholesale (2026-08-17). Everything they said that was worth keeping is in this
file — **so put it here, not in the markup.** Name things well enough that the
comment would have been redundant, and if it would not have been, write it down
below.


- `site/index.html` is the landing page: big "hey!" left, welcome line
  and contact links across the top, all in the self-hosted xkcd Script font
  (white page, or near-black — see **Dark**)
  (`site/fonts/xkcd-script.woff2`, from ipython/xkcd-font — see **The font** below).
  Below it are **two
  labelled tile rows** — `<section class="tilerow">` each holding an
  `<h2 class="rowlabel">` and its tiles, `ABOUT ME` over resume, courses, whales,
  racing, music, settings and `GAMES` over drive, ttr, ers, kot, poker, tools. Each row is its
  own `repeat(6, --tile)` grid, so the two line up as they did when they shared
  one twelve-slot grid, and **six is the row width** (back from five in Dec 2026, when
  courses took the slot poker left): a seventh tile in a
  row wraps *within that row* rather than into the row below. **Keep `settings`
  last in the top row** — it opens the panel, not a page about Chinmay, so it
  sits at the end (see **The settings panel**) — and add new games to the
  `GAMES` section so the split holds.
  **The labels cost the tiles nothing** — they were added without a single icon
  moving, and there is a check for that: shoot the page before and after and
  diff the pixels (`ImageChops.difference(...).getbbox()`), and the only band
  that differs is the strip the labels are in. That is what `position: absolute`
  on `.rowlabel` buys — it hangs in the margin left over beside six tiles rather
  than taking a column. Two things it needs: the row is `width: max-content;
  margin: 0 auto` so that `right: 100%` means "the left edge of the tiles", and
  the label needs an explicit `width: max-content`, because an absolute box
  positioned entirely outside its containing block gets no available width and
  shrink-to-fit collapses it to its longest word.
  **Below 900px the label goes above its row instead**, back in the flow and
  spanning the grid: `--tile` has bottomed out at its 110px floor there while
  the screen keeps shrinking, so six tiles are already most of the page and
  there is no margin to hang anything in. At 760 and below it stays above the
  row and the grid drops to two columns, which is the phone layout. Drive's tile was pulled for
  a while (Jul 2026) so Chinmay could draw the icon himself, and came back once he
  had — the steering wheel in `assets/icons/drive.{png,gif,xcf}` is his.
- **Adding a tile is one repeating pattern**, all inside `site/index.html` (no
  build step, so everything is inline):
  1. a `--<name>` accent colour in `:root` **and a lifted one in the
     `html[data-theme="dark"]` block below it** (see **Dark**), then **one**
     line wiring it up: `.modal-<name> { --accent: var(--<name>); }`;
  2. a `<button class="tile" data-modal="modal-<name>">` with a `.tile-img` whose
     `data-still`/`data-anim` are `assets/icons/<name>.png` / `.gif` — the script
     at the bottom swaps to the gif on hover and preloads it, so **every tile
     needs both files**;
  3. a `.modal` + `.modal-box .modal-<name>` block, left pane = `.pane-title` +
     `.pane-text` (+ `.modal-icon` gif top-right), right pane = `.media` frames
     holding a `.media-img` or a dashed `.placeholder` while art is pending.
  **Every `<img>` inside a modal is `data-src`, not `src`**, and `openModal`
  copies it across on first open. Before Nov 2026 the modals' pictures were
  plain `src` and a first visit downloaded ~22MB of them behind closed boxes;
  `loading="lazy"` does not fix that, because Chrome still fetches lazy images
  under `display: none`. The concert carousel likewise waits for its modal's
  first open before it renders. First load is now ~3MB, almost all the tile
  hover gifs the script preloads on purpose.
  **What a modal shows is a JPEG at most 2000px on the long edge** (quality
  85); the full-size PNG it came from stays beside it as the source, unserved
  by anything. `ttr/irl_play.jpg` is itself the source, so its served copy is
  `irl_play-web.jpg`.
  The generic script wires open/close (X, backdrop, Escape) off those classes —
  a new tile needs no JS. Icon sources are GIMP `.xcf` files kept next to the
  exported png/gif in `site/assets/icons/`.
- **`--accent` is the modal's colour and every rule that draws in it reads the
  variable** — the box's 7px edge, `.pane-title`, the picture frames, the dashed
  placeholders, the concert arrows and thumbs. It used to be the same hex named
  in three places per tile, which is how the frames drifted apart in the first
  place; now a tile cannot half-change colour.
- **Every picture, clip and PDF is framed the same way: a 2px `--accent` line
  with 6px corners, on the *frame* and never on the media inside it.** One rule
  covers `.media-frame`, `.pdf-frame`, `.pdf-shot`, `.video-wrap` and
  `.concert-stage`, and `.media-img` explicitly carries no border and no radius
  of its own. **The border has to be on the frame** because the frame is also
  the `.fit-frame`: a shot that does not match its slot is centred on a blurred
  blow-up of itself, so a border on the image traced the shot and left the
  filler outside the line — two rectangles, worst in racing, where a wide
  screenshot in a tall slot drew a small red box floating in grey. `overflow:
  hidden` on the frame is what makes the corners real, clipping both the shot
  and its backdrop. Drive was the only modal that already did this; it is now
  the rule and drive's own block is just the 16:9 sizing.
- **Drive's pane is the demo clip over a Rainbow Road still**, and both frames
  are `aspect-ratio: 16/9` rather than stretching to the pane, because a 16:9
  picture in a full-height slot is a small image between two tall bars of its
  own backdrop. `flex: 0 1 auto; min-height: 0` lets the pair give way on a
  short screen (landscape phone) instead of overflowing — they pillarbox
  against the backdrop, which still reads as one rectangle.
- **The blue name in the `<h1>` is a `<button>`, and it opens `#modal-about`.**
  It is the only opener on the page that is not a tile, which is why the click
  handler binds `[data-modal]` rather than `.tile` — a tile needs no JS and
  neither does this. It grows (`translateY(-4px) scale(1.04)`) on hover and on
  `:focus-visible`, the same "this is clickable" language the tiles use.
  **Turning the `<span>` into a `<button>` moved nothing**: the rule restates
  `margin`/`padding`/`border`/`background`/`font` that the span got for free, and
  the landing page is pixel-identical before and after at 1440x900 and 390x844
  (shoot both, `ImageChops.difference(...).getbbox()` is `None`). Keep it that way.
- **`openModal` closes whatever is already open before it opens.** Nothing could
  reach two modals at once until the resume pane grew a link *into* the whales
  modal; without the close, both boxes stack and only one `Escape` reaches the
  one underneath.
- Two panes are live rather than static: the about modal's fast facts patch in a
  computed age and the Duolingo streak, and the music tile fills recently-played
  and top-artists from the Spotify proxy, plus a concert carousel driven by
  `site/assets/music/concerts.json` (a concert is one object in that JSON —
  no code change; **its position in the array is its position in the carousel**,
  so inserting one shifts the rest along, which is how the order is chosen).
- **The concert media is a fixed recipe, and every folder in
  `site/assets/music/<artist-slug>/` already follows it** — match it or a new
  concert looks unlike the nine beside it. Photos are `<slug>-NN.jpg`, cropped to
  4:3 or 3:4 and no more than 2000 on the long edge (never *upscaled* to it — a
  640x480 point-and-shoot frame stays 640x480, which the `.fit-frame` handles).
  Clips are `<slug>-clip-NN.mp4`, h264 `-crf 23` scaled to 1080 on the short
  edge (a phone's portrait video becomes 608x1080), aac 160k, `+faststart`, and
  **trimmed to 15-20 seconds** — a 65-second upload is both the wrong shape for
  a thumbnail strip and several times the weight of everything else in `site/`.
  Each clip needs a `<slug>-clip-NN.jpg` poster at 540 wide, because a `<video>`
  is `preload="none"` and without a poster its thumbnail is an empty box.
  **The originals live in `~/GDrive/Z Malarkey/Concert Photos/<artist date>/`**
  beside the About collage's folder, and iPhone stills there are HEIC, which
  needs `pillow-heif` (see `tools/crop_photos.py`) — `ffmpeg` decodes only the
  first 512x512 tile of one and will quietly hand you a corner of the picture.
- **The resume modal's left pane is the work history, not the fast facts** (Aug
  2026). The facts were a list of Clash Royale wins and a Bedwars star count
  sitting beside a resume, which is not what somebody who opened `RESUME` came
  for; they moved to `#modal-about` behind the name. Three `.exp-item`s, each a
  logo, org, role, dates and one sentence, joined by a **dotted connector that is
  a `::after` on every item but the last** — `border-left: 4px dotted` hung under
  the mark, `bottom` reaching into the flex `gap` so it lands on the next logo.
  It is keyed off `--exp-mark` and `--exp-gap`, so changing either size keeps the
  line attached; a fourth job is one `<li>` and nothing else.
- **All three orgs are clickable and none of them is styled as a link, which was
  asked for in those words.** Whales is a `<button data-modal="modal-whale">`
  (the same handler as every tile), Shopify and Susquehanna are `<a>`s to
  `shopify.com` / `sig.com`, and `.exp-open` styles all three identically:
  `color: inherit`, a 2px underline in `--faint` at rest, and on hover/focus the
  underline goes to `--accent` while the title lifts 2px and the logo beside it
  grows 8%. **Do not give these `--link`** — a blue underlined title was the
  first attempt and was rejected. `.exp-inline` is the same treatment for a
  phrase inside a sentence (SIG's "2026 Susquehanna Showdown", which opens the
  poker modal) and differs in exactly one way: **no `display: inline-block` and
  no `transform`**, because a multi-word phrase inside a paragraph has to be
  allowed to wrap, and `transform` does nothing to an inline box anyway.
- **The three logos are the brands' own marks and none of them needs a dark-mode
  rule**, which is the whole reason these three files were chosen: the whale is
  the existing tile icon, `assets/experience/shopify.svg` is the official
  two-tone bag lifted out of the wordmark SVG (viewBox cropped to the bag, the
  wordmark path dropped), and `assets/experience/sig.png` is Susquehanna's own
  square favicon mark — white waves on their blue — rebuilt at 256px from the
  high-res wordmark, because the shipped favicon is only 100px and the
  `SUSQUEHANNA` wordmark is 3.5:1 and vanishes in a square slot. All three read
  on white and on #101114 as they are. **Do not add them to the
  `filter: invert(1)` rule** — that one is for the resume line art alone and
  would wreck all three.
- **The resume pane is `site/assets/resume-preview.png` on every screen, and
  there is no iframe any more** (Aug 2026). It used to be a PDF in an `<iframe>`
  wide and the flat render only below 760px, because a phone draws a fixed,
  non-scrollable snapshot of the top of the page. The picture turned out to be
  the better thing on a desktop too: **the whole of page 1 at once**, rather than
  a viewer showing its top quarter behind a scrollbar and a toolbar. Deleting the
  iframe took its `data-src` dance with it — that existed only because
  `display: none` does not stop an iframe loading, and there is nothing left to
  defer. The `<a class="pdf-shot">` is still the link to the real PDF.
  **`.pdf-shot` is painted `#ffffff` on purpose**, a fifth deliberate literal
  alongside the four listed under **Dark**. The image is `object-fit: contain`
  inside a box whose shape is the pane's, so on a short screen (landscape phone
  is the worst, 348x246 against a 612:792 page) it letterboxes — and on dark the
  gap drew the panel as two bands inside the white frame, the same "two
  rectangles" fault `.fit-frame` exists to fix elsewhere. A blurred blow-up is
  wrong for a document, so the mat is simply paper-white and reads as the page.
  **Re-render the picture whenever the PDF changes** —
  `python3 tools/render_resume_preview.py` — and `tests/test_resume_preview.py`
  fails if you forget, by comparing a stamped sha256 of the PDF, because a stale
  preview does not look broken, it looks like last year's resume. That test now
  guards the only thing anybody sees.
- **The resume modal still reorders below 760px**: the preview comes *first* and
  the work history sits under it, because that is what the tile promised.
- **`#modal-about` is the fast facts plus a photo collage**, opened only by the
  name (see above) and by nothing else — it has no tile, because it is who
  Chinmay is rather than a thing he did. Its `--accent` is its own `--about`
  token — a sky blue, `#3a97d4` light and `#7cc4f0` dark — and **not**
  `--name-blue`. It was `--name-blue` at first, on the theory that the border
  should match the word you clicked; the literal `blue` that makes is far too
  loud for a 7px edge, so the two are deliberately different blues now. If you
  re-pick it, keep it over 3:1 on the panel — `.pane-title` paints in `--accent`
  and it is large text, not decoration.
- **The collage is 20 `.polaroid` buttons absolutely positioned from `--x`/`--y`/
  `--r`/`--z` written into each one's `style`.** Four columns by five rows of
  anchor points, jittered, deliberately overlapping — the pile fills the pane
  with **no scrolling**, which is the point of it. The jitter is allowed to go
  negative so the pile spills past the top and side edges and `.pane-right`'s
  `overflow: hidden` crops it; that bleed is intentional, not a fit bug.
  **The size is capped against the container's height, not just its width**
  (`width: min(24%, 19cqh)`, `container-type: size` on `.collage`), and that is
  load-bearing: at 24% alone the bottom row is fine at 1440x900 and hangs 51px
  out of the box at 760x1000 and 32px at 844x390, because a polaroid's height
  comes from its width and five rows of them do not care how short the modal got.
  Check a change by measuring, not by eye — every `.polaroid` rect against the
  `.collage` rect at 1440x900, 1280x720, 1024x600, 844x390 and 390x844. The bare
  `width: 24%` line above the `min()` is the fallback for a browser without
  container query units, where an invalid `width` would otherwise shrink-to-fit
  each polaroid to nothing.
- **Clicking a polaroid zooms it with a FLIP, and the clone is what animates.**
  The real polaroid stays in the pile (hidden with `visibility`, so its rect is
  still measurable for the flight home) and a `.zoom-card` is built in
  `#photo-zoom`, laid out at its final centred size, then transformed *back* onto
  the thumbnail's rect and released. Three details make it work: the box must be
  un-`hidden` **before** the final rect is measured or every offset reads 0; the
  scale uses `source.offsetWidth` and not the rect width, because the thumbnail
  is rotated and its bounding box is bigger than it is; and the start transform
  carries a `rotateY(-18deg)` against the stage's `perspective`, which is the
  entire reason it reads as 3D rather than as a slide.
  **`Escape` closes the zoom before it closes the modal** — one handler, and
  `closeZoom()` returning true is what stops it falling through, or the photo and
  the whole modal would vanish on one press.
- **The photos in `site/assets/about/` are 560x560 JPEGs named `photo-01..20`,
  and they are Chinmay's own** (Aug 2026 — they were freely-licensed Super Mario
  pictures for about a day). The originals live in
  `~/GDrive/Z Malarkey/Website Photos`, with web-safe JPEG copies of each in its
  `converted/` and anything dropped from the set in its `unused/`.
  **`SOURCES.json` records which original each slot came from** and is rewritten
  by the tool below, so the mapping is never guesswork.
  **Slots are assigned by sorted filename**, which is worth knowing before you
  add or remove an original: pulling one out shifts every slot after it, and
  since each slot carries its own position and rotation in the pile, the whole
  collage reshuffles. That is harmless — it is a scattered heap either way — but
  it does mean "photo-04" is not a stable name for a particular picture.
  Swapping one picture without disturbing the rest is a Save into that slot in
  the cropper, not a re-run of `--auto`.
- **`tools/crop_photos.py` is how a photo becomes one of those squares**, and it
  exists because the polaroids are `aspect-ratio: 1/1` with `object-fit: cover`:
  drop a portrait phone photo in unedited and the browser centre-crops it, which
  on a picture of people is usually the wrong third. The tool serves a cropper on
  :5055, reads whatever the folder holds — **including HEIC straight off an
  iPhone, which needs `pillow-heif`** (deliberately not a site requirement;
  nothing at runtime reads one) — and on Save writes
  `site/assets/about/photo-NN.jpg` itself, so there is no download-and-move step
  and no chance of a mis-named file. It only touches the slots you save.
  **The server re-encodes what the canvas sends** rather than trusting
  `toDataURL`'s quality, which is what keeps a saved crop the same weight as the
  files already in the folder — and `--auto` and Save go through the same
  `write_slot`, so a hand crop and a default crop cannot come out weighing
  different amounts.
  **`--auto` fills all twenty with the centred cover crop and exits**, which is
  what the browser opens on and what `object-fit: cover` would have done anyway,
  just done once at 560px instead of on every visitor's machine. That is the
  usual path: run it, then open the cropper only for the few it framed badly.
- **The modals are height-bound before they are width-bound, and only the two
  width breakpoints (900/760) used to know it.** Every screen gets the same
  `min(780px, 90dvh)` box, so a 1280x720 laptop has 130px less than a desktop at
  the same width and a phone turned sideways has 400px less. The music modal is
  the one that notices, because its left pane stacks four things: at 720px tall
  the whole `top artists` row sat below the fold of a pane that scrolls without
  saying so, and in landscape the concert arrows and caption were cut off
  outright by `.pane-right`'s `overflow: hidden`. Two `max-height` queries at the
  foot of the stylesheet fix it — 800px compacts the Spotify side, 560px
  compacts the concert side and gives `.pane-right` an `overflow` so nothing in
  it can be unreachable. **They come after the width query on purpose**: a small
  phone matches both, and the height is the tighter constraint.
  `.spotify-tracks` is its own scroll box inside that pane, and **its
  `max-height` is always an exact number of rows** (`4 x 54 + 3 x 0.7rem`
  desktop, and each query re-does the sum with its own row height): cut between
  two rows it reads as a list that continues, cut through the middle of one it
  reads as a broken page. Check a change with a screenshot at 1024x600 and at
  844x390, not just at a phone width — width alone will not reproduce any of this.
- `site/404.html` is a small Mario platformer, served by the 404 handler and so
  reachable only by a bad URL. Its four sounds are in `site/audio/`, which holds
  nothing else; the paths are absolute (`/audio/...`) so the game works at any
  URL it is served under.
- `site/{robots.txt,sitemap.xml,favicon.ico,favicon.png}` at the root, and
  `site/images/` which is now one file, the custom cursor.

**Everything else that used to be here is gone** (Aug 2026): `home/` (the old
projects landing page), `wii/` (the Wii-menu recreation), `channels/`, `games/`
and `projects/`, plus `videos/` and most of `audio/` and `images/`, which only
those pages used. Nothing linked to any of it - the landing page's tiles open
modals or point off-site - so it was reachable only by typing the address. That
took `site/` from 615MB to 140MB. It is in git history if a page is ever wanted
back; the deleting commit is the one to read first, because the Mario game's
audio had to be moved out of `home/` on the way.

## Courses

Every course lives at `/<dept><number>/` with no dash (`/cis1600/`,
`/cis5810/`, `/ese2100/`, `/ese5420/`), and each has an `index.html` listing
its pages, newest first, built on the same shell as `/ese2100/` with the
course's own `--math` colour. `/courses/` lists the four, and each course
page's back link goes there. CIS 4810 is filed under its cross-listed
`/cis5810/`. The old spellings `/cis-1600/...` and `/cis4810/...` had been
handed out, so `app.py` 301s them to the new prefix, path and query kept
(`tests/test_courses.py`). All of them are `noindex`, like the ESE 2100 pages.

The landing page's `COURSES` tile (second in `ABOUT ME`, its icon a dashed
`.tile-pending` box until Chinmay draws one) opens `#modal-courses`: the four
courses as links on the left, coloured from the `--cis1600`-style tokens, and
their screenshots from `site/assets/courses/` as a 2x2 grid on the right.

## Tools

`/tools/<name>/` holds small public utilities, each one self-contained page
(`webp-png`, `gif-maker`), indexable and in the sitemap, unlike the coursework.
The `TOOLS` tile (last in `GAMES`, a dashed `.tile-pending` box until it has an
icon) opens `#modal-tools`, which shares the courses modal's `.link-list` /
`.shot-grid` classes; its pictures are screenshots in `site/assets/tools/`. A
new tool is a directory, an `<li>`, a screenshot and a sitemap line.

### `/tools/gif-maker`

Built so the tile icons stop taking an evening in GIMP: frames, layers, onion
skin, and an export that writes the `.png` still and the `.gif` pair a tile
needs, cropped to the drawing.

- **A layer with the link toggle on is the same on every frame** (`hold`: one
  canvas in `cels[0]` instead of one per frame). That is the time saver - the
  body that does not move is drawn once and only the moving part is animated.
  Turning it off copies the shared canvas into every frame.
- **Reference images are layers of `kind: "ref"`** (paste, drop, or the picture
  button): shown on every frame at 50%, movable and scalable, and never
  exported. They cannot be painted on.
- **The GIF encoder is on the page**, no library: a global palette (exact when
  the frames use 255 colours or fewer, else median cut on a 15-bit histogram),
  index 255 transparent (alpha < 128), disposal 2 so transparent pixels do not
  accumulate, `NETSCAPE2.0` loop. The LZW dictionary uses a generation stamp
  rather than clearing a Map, which is what keeps a 30-frame 800px export fast.
  It was checked by decoding its output with Pillow.
- **Opening a `.gif` uses `ImageDecoder`** (Chromium) and replaces the document,
  undoably; without it the GIF comes in as a reference. Every structural change
  is a whole-document snapshot of canvas *references*, and every stroke stores
  only its bounding box, so undo is cheap in memory.
- **The document autosaves to IndexedDB** (`cgovind-gif-maker`), 700ms after an
  edit and immediately when the tab is hidden; `save` downloads a `.gifmaker`
  JSON of PNG data URLs that `open` (or a drop) reads back.
- **Paint.NET is the model for the layout** (Dec 2026, by request): a tool
  options bar whose controls grey in place rather than appear and vanish, a
  Colors panel with primary/secondary (left/right click, X swaps) and a fixed
  24-swatch palette plus 8 recent slots, and a status bar.
- **Every button has a one-letter key and a hover tooltip that shows it**, from
  one `data-tip`/`data-key` pair per button. The keydown handler finds the
  button by its `data-key` and clicks it, so a tooltip cannot disagree with the
  key that actually works. B E F K S M H tools, X swap colors, L I D new
  layer / reference / delete layer, V T hide / same-every-frame for the current
  layer, A Q P U duplicate frame / delete frame / play / onion, N O W G new /
  open / save / export, `-` `=` `0` zoom, `[` `]` size.
- **Selections lift into a floating transform**: select (S) a box, drag inside
  it, and the pixels come off the cel (`fl`); the box has 8 handles (Shift
  keeps proportions) and a rotate handle (Shift snaps to 15 degrees). Enter
  applies, Esc puts it back, Delete drops it, arrows nudge. The whole lift is
  one undo step, a full-cel before/after. Move (M) with no selection lifts the
  layer's content box, and **clicking with it picks the layer under the
  cursor, paint layers before references**, because a reference usually sits
  on top and covers the drawing. A reference image gets the same handles but
  is transformed in place (its own `cx`/`cy`/`sx`/`sy`/`rot`), never lifted.
- **Ctrl+V pastes an outside image as a reference, and our own Ctrl+C as
  pixels.** Copying clears the system clipboard, so a paste event with no file
  means the internal clipboard.

## `/ese2100`

Coursework for ESE 2100, Introduction to Dynamical Systems: one simulation a
week, each one a thing you can drag. `site/ese2100/index.html` is the index that
lists the weeks, and it is **the URL that gets handed in** - the assignment asks
for a link, so there has to be one address that keeps working as weeks are added.
Newest week first; a new week is one `<a class="week">` and a directory.

**All five pages are `noindex` and in no sitemap; the landing page's courses modal
links only the index** (see **Courses**). They are pages you send someone the URL for. `tests/test_ese2100.py`
pins the `noindex` on each, because nothing else in the suite would notice it
going missing on the next edit.

**They are the only `index.html`s under `site/` besides the landing page, so
they are the first thing that has ever exercised `app.py`'s directory-index
branch** - the one the root `CLAUDE.md` described for a year as kept-but-unused.
They needed no server change to work. What that branch actually sends is a **302**
and not the 301 both `CLAUDE.md`s claimed; `test_the_bare_path_redirects_to_the_slashed_one`
pins the 302 now and says why it is the right one to keep.

**`/cobweb` was the cobweb page's address first, and it 301s here forever.** The
URL had already been handed to people, so it cannot just 404; the redirect is a
route in `app.py` rather than a file, since a static tree has no way to say 301.
A 301 rather than a 302 because this *is* the canonical address now.

- **Each page reaches the font with its own number of `../`**, one for the index
  and two for the week pages, and `test_the_font_is_reached_from_where_the_page_actually_sits`
  checks the depth against the path. A wrong count breaks `@font-face` and
  nothing else: the page renders in Comic Sans and reports no error anywhere.
- **CI asks for `site/ese2100` by name in the sparse checkout.** Sparse mode is a
  cone, so the existing `site/assets/flags` pattern drags in `site/`'s own files
  but none of its subdirectories - without the extra pattern every test that
  reads these pages would skip, which reads as a pass. They are five HTML files
  and no media, so asking for them costs nothing.

### `/ese2100/cobweb` (week 2)

A cobweb-diagram visualiser: pick a one-dimensional map, drop an x&#8320;, and
watch the orbit stair-step between the curve and the diagonal. It replaced
`site/dynamical-1d/`, a four-tab toy (continuous phase lines, cobwebs,
staircases, bifurcations) that lived for two days in Sep 2026; the rewrite kept
one idea and threw the rest away. `/dynamical-1d/` is a 404 now and that is fine:
nothing ever linked there either.

- **The expression parser is hand-written and there is no `eval` on the page.**
  The old page compiled user input with `new Function(... with(Math) ...)`,
  which cannot answer the one question this page needs to ask: *which letters in
  this expression are free parameters?* A tokeniser plus recursive descent gives
  that for nothing, so any letter that is not `x` becomes its own slider, and it
  is what makes the error messages point at a character rather than saying
  `SyntaxError`.
- **Implicit multiplication is accepted and then written back explicitly.**
  `r x(1-x)` parses and the editor becomes `r*x*(1 - x)`, so you can always see
  how your text was split - `rx` visibly becoming `r*x` is the rule teaching
  itself. **The rewrite happens on blur and on Enter, never while you type**:
  live rewriting moves the caret out from under the person using it, and `2x`
  becoming `2*x` mid-word is the exact moment that hurts. The graph still
  updates on every keystroke; only the text waits.
- Function names win over letters, but only when followed by `(`: `sin(x)` is
  the function, `s*i*n` is what `sin` alone would have to be. `e`, `pi` and
  `tau` are constants and never become sliders.
- **The plot box is square inside whatever shape the canvas is**, because y=x
  has to be at 45&deg; for a cobweb to be readable at all. `plotBox` takes
  `min(width, height)` of the padded area and centres it, so the canvas can be
  capped (`max-width: min(100%, 62vh)`, which is what keeps the transport row
  above the fold on a 900px-tall screen) without the diagonal lying.
- **`findRoots` scans on a grid offset by `1/pi`, and that is not decoration.**
  On a plain `i/N` grid the logistic's x\* = 0.6875 landed *exactly* on a sample
  at r = 3.2, its own default r - so the bracket was degenerate and the
  headline "watch it binary-search" animation finished in one frame. A
  half-step offset only moved the exact hit to the first midpoint. An
  irrational offset makes an exact landing a coincidence rather than a
  consequence of both numbers being dyadic. A root genuinely on the window edge
  (the logistic's x\* = 0) is still found, by an explicit endpoint check, and
  reports honestly that there was nothing to bisect.
- **Every bisected root is residual-checked** (`|f(x) - x|` small) before it is
  reported, which is what stops a pole being read as a fixed point: `1/x` changes
  sign across zero without having a root there, and bisection alone cannot tell
  the difference.
- **The doubling map dies at n = 54 and that is real.** `mod(2*x, 1)` shifts the
  binary expansion left one place per step, so a double runs out of mantissa and
  every orbit reaches exactly 0. The page says "settles on a fixed point at
  x* = 0", which is true of the arithmetic it just did and false of the map.
  It is kept because it is the honest thing binary floating point does to the
  canonical chaotic map, and because 54 steps is plenty to watch first.
- Cycle detection compares the orbit's tail against itself at lags 1-16 with a
  tolerance of `1e-6` of the window, so it reports "period 4" for something
  merely very close to a 4-cycle. That is the useful reading at this scale;
  it is not a proof.
- **The preset list is flat and ordered simplest-formula-first**, cosine,
  square root, logistic, then on to `mod(2*x, 1)`. It was grouped under "the
  classics" and "gentle ones" for about an hour; the headings were noise over
  nine items and the ordering says the same thing without them. **Index 0 is
  therefore the landing state**, so cosine is what a first visit sees - a
  spiral converging on the Dottie number, which is the clearest picture of what
  a cobweb *is*. Reordering the array moves the default; that is the only thing
  the order controls.
- **The orbit is drawn in two passes, not one.** Everything older than the last
  `TRAIL` (22) segments goes down as a single faint 1.1px path - the ghost of
  the transient - and the tail is stroked segment by segment with width and
  alpha ramping on `k*k` up to the head. One uniform pass could not show both
  where the orbit has been and where it is now, which is the whole job. Paused
  with the full orbit revealed, the same code brightens the *attractor* and
  ghosts the approach, because the last 22 segments are the cycle.
- **The x&#8320; diamond is labelled START, and the label flips to the diamond's
  left within 58px of the right edge** so it never runs off the plot. It is
  drawn after the clip is restored, with a `strokeText` halo in the panel
  colour, so it stays readable over gridlines and the curve.
- **A click sets x&#8320;, a drag pans, and the diamond on the axis scrubs.**
  Grabbing the diamond pauses playback and reveals the whole orbit at once, so
  sweeping x&#8320; shows basins flipping; a plain click restarts the animation
  from n = 0 instead. Those two behaviours are deliberate opposites.

### `/ese2100/bifurcations` (week 3)

Two things on one page: an engine for any one-dimensional family
x&#775; = f(x, &mu;), and a bead on a spinning hoop underneath it. Continuous
time only - **the assignment forbids two dimensions**, because a 2-D system gives
you Hopf bifurcations and those were not what week 3 was about. The hoop is 1-D
for a specific reason and the page says so in its own subtitle: it is
**overdamped**, so &phi; alone is the state and &phi;&#775; never appears.

**It shares the cobweb page's parser by copy, not by import.** There is no build
step here, so a shared module would be a second request on a page that is
otherwise one file; the tokeniser, the recursive-descent parser, `compile`,
`show` and `freeVars` are the same code in both files. **If you fix a parse bug,
fix it twice.** The one deliberate difference is `LONGVARS`, a list of
multi-character variable names holding exactly `mu`: without it `mu*x` tokenises
as `m*u*x` and the axis of every diagram is called `m`. It is checked after
function names and constants and before the single-letter fallback, and like the
function names it only matches when the next character is not a letter.

- **The letter you sweep is a choice, not a convention.** Every free letter
  becomes a knob, as on the cobweb page, but one of them is the diagram's
  horizontal axis and the rest stay sliders. The chips under the equation box
  pick which; `mu` wins by default when it is there. Switching hands the old
  axis's current value back to its slider, so nothing jumps.
- **The phase strip is a separate band under the f(x) plot, not the line y = 0
  on it.** Overlaying them was the first attempt and it is worse: the arrows,
  the equilibria and the tracers all want the same pixels as the curve where it
  crosses zero, which is exactly where you are looking. The band shares the x
  mapping, so a root lines up with the curve above it - the dashed droplines are
  what make that readable.
- **The field arrows sit 14px above the band's line and the state sits on it.**
  Same reason again: at the resolution of a 16:9 strip, eleven tracers and
  twenty-four arrowheads on one line is a dotted mess and you cannot tell which
  marks are moving.
- **The tracers are RK4 with adaptive substepping, and the substepping is
  load-bearing.** `mu - x^2` outside its equilibria grows fast enough that a
  fixed step at any watchable speed overshoots to infinity in a few frames, and
  the tracer vanishes rather than flowing off. The substep count is set from
  `|f|` so the step stays about a hundredth of the window; the escape guard is
  three window-widths, and a tracer that leaves is dead rather than clamped,
  because clamping would draw a pile-up at the edge that does not exist.
- **Changing &mu; does not reseed the tracers, and that is the best thing on the
  page.** They keep flowing under the new field, so dragging &mu; through a
  saddle-node shows the attractor they were sitting in stop existing and the
  whole population slide away together. Reseeding on &mu; would throw that away;
  `release` is there for when you do want a fresh spread.
- **Equilibria come from a sign-change scan plus bisection, so a root of even
  multiplicity is invisible.** At the bifurcation itself the two roots have
  merged into one that does not change sign, and no amount of bisection finds
  it. This is why the reported &mu;\* is the point where the *count* changes,
  which on a 900-point scan of a 4-wide window is about 6e-6 out for
  `mu - x^2` rather than exactly 0 - the grid cannot resolve two roots closer
  together than its own spacing. `fmtSweep` prints the sweep value at a
  precision set by the sweep's width instead of `fmt`'s significant figures, so
  that lands as `0.0000` rather than as `2.42e-6`, which read as a bug and is
  not one. **`fmtState` is the same trick against the x window**, and it was
  added a commit later because the transcritical's root at x = 0 reached the
  live page reading `x* = 6.82e-17`: bisection lands a hair off a root that is
  exactly zero, and `fmt` goes exponential below 1e-4, so the honest answer
  looked like a defect. Both formatters round to the precision the window can
  actually justify; neither hides a number that matters at that scale.
- **An event candidate within one column of either end of the sweep is dropped.**
  `describeEvent` compares the equilibria at &mu;\* &plusmn; h, and at the edge
  one of those samples is outside the window the user asked about - so it would
  be describing a before-and-after it cannot see. The budworm preset is where
  this showed: its x = 0 root stops changing sign at exactly &mu; = 0, the left
  end of its sweep, and the detector labelled the edge of the picture a
  saddle-node.
- **The three classifications are decided by what the roots do through the event,
  not by pattern-matching the formula.** Count changes by two with no branch
  surviving is a saddle-node; by two with a branch surviving *and flipping
  stability* is a pitchfork, sub- or supercritical according to whether the
  outer pair on the three-root side is unstable or stable; count unchanged with
  two roots colliding and swapping stability is transcritical. **Transcritical is
  the one that needs the collision test at all** - its signature is identical on
  both sides (`US` either way for `mu*x - x^2`), so a count-and-stability
  comparison alone sees nothing happen. That is also why it is the hard one to
  find in a physical system.
- **The presets are ordered simplest-formula-first and index 0 is the landing
  state**, as on the cobweb page - so a first visit sees the saddle-node, which
  is the one bifurcation whose picture needs no explanation. The last three are
  there to be recognised rather than studied: the harvested fishery's fold is
  the maximum sustainable yield, the budworm's two folds are the outbreak
  hysteresis, and `sin(x)*(mu*cos(x) - 1)` is the hoop below, so the two halves
  of the page are the same system twice.
- **A preset writes its name to `location.hash` and the page reads it back on
  load.** `/ese2100/bifurcations/#transcritical` is therefore a link to one
  family, which is what makes a specific picture submittable. It is
  `replaceState`, not a push, so the back button leaves the page rather than
  walking the families.
- **The hoop's potential is what makes the pitchfork obvious**, more than the
  fork diagram does: V(&phi;) = -(&gamma; sin&sup2;&phi;)/2 - cos&phi; is one
  bowl below &omega;<sub>c</sub> and two above it, with the bead visibly in
  whichever it fell into. &gamma; = &omega;&sup2;R/g is the only parameter that
  matters, and the readout shows it crossing 1.
- **R is a slider because &omega;<sub>c</sub> = &sqrt;(g/R) has to be seen to
  move.** With R fixed, the critical spin looks like a constant of the universe
  rather than a property of the hoop. The ranges are chosen so that
  &omega;<sub>c</sub> (2.6 to 5.7 rad/s) stays inside the &omega; slider's 0-8,
  or the fork diagram would have a bifurcation off the edge of its own axis.
- **Dragging the bead ignores the foreshortening on purpose.** The bead's screen
  x is r&middot;sin&phi;&middot;cos&theta;, which cannot be inverted for &phi;
  when the hoop is edge-on - cos&theta; is zero twice a turn and the angle would
  jump. The drag reads the raw `atan2` instead, as though you were looking at
  the hoop edge-on, which is a little wrong every frame and never surprising.

### `/ese2100/chalk` (weeks 6-7)

Squeaky chalk: why chalk pressed hard against a board shrieks and draws dashes.
The assignment asked for a 2-D continuous-time system and a Hopf bifurcation,
and this is one: a stick of chalk as a damped spring, x&#776; + 2&zeta;x&#775; + x
= &minus;&mu;(V + x&#775;)&middot;max(0, P &minus; &kappa;x). No parser this time - the
model is fixed, and the four knobs (press P, lean &kappa;, stroke speed V,
damping &zeta;) are sliders.

**It is one screen, no scroll, by request**: a 100dvh grid with the 3D board on
the left and the state space, bifurcation diagram and knobs stacked on the
right. The derivation lives in a `<dialog>` behind "the math". Below 900px wide
or 620px tall it falls back to a scrolling stack.

- **The board is three.js, from the same jsdelivr importmap
  (`three@0.169.0`) that `/intro-to-vibecoding` uses** - the only coursework
  page with an external script. The chalk marks are a 2048x1024 2D canvas used
  as a `CanvasTexture` on the slate, re-uploaded only on frames that drew. The
  stick is a lit cylinder drawn from the tip (hand + x along the stroke) to a top
  that leans with &kappa;, so it visibly rocks with x, casts a shadow, and lifts
  off when N = 0.
- **Grabbing the board puts the chalk in your hand.** The pointer is raycast
  onto z = 0; the hand's smoothed speed along its own direction of travel *is*
  V, so slow strokes squeal and fast ones do not, in any direction. While
  grabbed the dynamics use that live V (`params()`), and the V slider and the
  diagram stay on the auto-draw speed - otherwise the diagram would recompute
  every frame.
- **Auto-draw strokes top to bottom**, one column at a time, and wipes when the
  board is full. The state carries across columns rather than resetting, so
  the squeal does not have to rebuild on every stroke.
- A hidden tab gets no `requestAnimationFrame`, so nothing moves there; that is
  why testing it through the Chrome extension's background tab shows a frozen
  board. Headless Chrome over CDP with `Input.dispatchMouseEvent` is what
  verified the drawing.

- **Friction that falls with slip speed is the negative damping.** Linearising
  about the steady glide gives trace &minus;(2&zeta; + &mu;&prime;(V)N*), and
  &mu;&prime; &lt; 0, so pressing harder pushes the trace through zero:
  P<sub>c</sub> = 2&zeta;(1 &minus; &mu;&kappa;)/|&mu;&prime;(V)|. The page
  states that formula and the readout prints it live; the analytic P<sub>c</sub>
  was checked against the simulation at five settings (decays at 0.9 P<sub>c</sub>,
  grows at 1.2 P<sub>c</sub>) when the page was written.
- **The Hopf is subcritical and the page is built around that.** A kick starts
  a stick-slip cycle well below P<sub>c</sub>, so the bifurcation diagram runs
  two simulations per column (from the glide, and from a kick) and the overlap
  is the hysteresis. The unstable cycle between them is not drawn; finding it
  means bisecting on the start amplitude per column.
- **The dashes come from &kappa;, not from friction.** N = P &minus; &kappa;x is
  the sprag coupling: pushed chalk (&kappa; &gt; 0) digs in when friction bends
  it back and lifts off when it springs forward. N = 0 means no friction and no
  chalk, which is the gap. Chalk deposited per step scales with N relative to
  the glide's N*, so a cycle that never lifts still shows as a pulsing line.
- **`tanh(u/&epsilon;)` stands in for sticking**, so there is one smooth vector
  field and no stuck/slipping mode switch. With &epsilon; = 0.02 that is mildly
  stiff; RK4 at h = 0.01 (live) and 0.02 (diagram) is inside its stability
  limit. The physics is the block between `// --- physics ---` markers and has
  no DOM, so it can be pulled into node and run.
- **One clock for the board, the state space and the sound, in real units.**
  At 1x, model time runs at RATE = 2&pi;&middot;70 units per real second, which
  puts a stick-slip cycle at ~45/s. The board is 1.2 m wide (1 world unit =
  10 cm) and `SCALE` = 0.027, so V = 0.5 is a hand at ~0.6 m/s and a dot every
  ~1.2 cm. Measured off reference videos (Lewin's "His Hand Doesn't Even Move",
  YouTube l789l6np-qA, and "I can finally do the Walter Lewin's dotted lines",
  2dTyCImwG4E): strokes of 0.6-0.9 s, ~30 thin dots per ~45 cm stroke, gaps
  about one dot long, 40-50 ticks/s in the audio. The page gives 0.89 s, 41 dots
  per 53 cm stroke, 46/s. The "time" slider is now **slow-mo** (1-50x) and
  divides the clock; auto-draw pauses ~0.25 s between strokes, like a hand.
  **The sim and the sound used to run on separate clocks** - slowed board, real-
  time audio - and the user heard ticks at a rate unrelated to the dots. Never
  again: the sound is now *driven by the board*. Each frame posts the dots the
  sim laid down (a lifted tip landing, or a faint one when a pinned tip breaks
  free) with their times inside the frame, plus a grit rate from how far the tip
  slid by press; the worklet plays them ~40 ms later. So ticks = dots at any
  slow-mo.
- **The tick is measured, not guessed**: a click plus ~4 micro-bounces ~1.7 ms
  apart, ringing briefly at 1.36/1.56/1.76 and 2.15/2.4 kHz, almost nothing above
  3 kHz. Rejected along the way, and the reasons are the design: the raw
  friction force ("insane"); a ~2 kHz squeal through high-Q modes ("hurts my
  ears"); ticks at ~120/s through bands 1.45x too high ("still terrible"); ticks
  on a different clock from the dots. Beware `ffmpeg showspectrumpic`'s
  frequency labels: they read ~1.4x off; take bands from an FFT.
- **Hand tremor lives in the sim** (OU noise, ~0.15 s, ~3% on P and ~4% on V),
  so the dots and the ticks wobble together and the chatter comes and goes near
  P<sub>c</sub>.
- **Chalk goes down per moment of contact, weighted by how pinned the tip is**:
  alpha ~ N/N* &middot; exp((V &minus; |u|)/0.1), accumulated and stamped as a thin
  speckled ellipse along the stroke every 0.75 texture px of travel and once when
  the tip lifts (a pinned tip is one stamp, not hundreds). A glide (|u| = V) draws the same even line at any stroke speed; a
  stuck, loaded tip grinds a bright dot; a fast slip barely marks; lift-off
  leaves a gap. **Depositing along the slide (Archard per distance) drew long
  dashes and the user rejected it** - real dotted chalk lines are dots, and the
  dots are where the tip is pinned. The "stick length" slider (2-9 cm) is the
  user-facing knob for &zeta; (`zetaOf`, short = stiff and well damped) and sets
  the drawn length of the 3D stick; do not relabel it "damping".
- **Auto-draw is vertical strokes, top to bottom, column by column.** A version
  that wrote random phrases in a hand-coded single-stroke font was built and
  the user rejected it as annoying; it was deleted, not hidden. When the board
  fills, the eraser clears it and drawing restarts top-left.
- **"Wipe the board" is an eraser animation**: a felt-and-wood block lifts off the
  tray, stands on its felt, sweeps five rows (`rubOut` paints slate at 35% per
  8 px step, leaving a trace of dust), and lies back down; auto-draw calls it
  when the board is full. Drawing pauses while it runs. **It is silent on
  purpose**: a low-passed rubbing hiss was tried and the user called it
  horrible.
- **The press is labelled "pressure"** everywhere a viewer reads it (slider,
  diagram axis, captions) - "press P" was rejected. The math dialog keeps P.
- **Controls the user asked to remove stay removed**: "kick the chalk" and
  "settle it" ("idk what those are saying"), and the slow-mo *slider* ("makes no
  sense") - it is a two-state "slow motion: off / 10x" button now.
- **The tick was softened on request** ("can sound softer"): resonance Q 6-7
  instead of 10-12, bounces half as loud, a one-pole roll-off above ~3 kHz, less
  drive into the tanh.
- The sound button floats on the board's bottom-right corner, in `.viewport`
  with the hint, not in the transport row.
- `advance()` caps one frame at 4000 substeps and the frame dt at 50ms, so a
  background tab coming back does not freeze the page catching up.

### `/ese2100/review/quizzam1`

A practice set for Quizzam 1, which covers weeks 1-4: 72 problems shuffled with
no repeat until the bank is spent, answered by typing rather than clicking,
because the point is recall speed and a mouse is slower than the hands already
on the keyboard. **It is the first page here that is revision rather than a
simulation**, which is why it sits under `review/` and its card on the index
says `review` where the others say a week number. A second quizzam gets a
sibling directory, not a rewrite of this one.

**Forty of the seventy-two are five-option problems written in the exam's own
register** - evaluate-the-student's-claim, which-must-be-true, read-this-figure -
because the real thing is conceptual multiple choice and a drill made only of
"classify this lambda" trains the wrong reflex. The other thirty-two are the
fast typed rounds, kept because the classification itself still has to be
automatic. Answer a multiple-choice question with a letter or its number; both
parse.

- **Wrong answers that the real exam would give partial credit for are marked
  as such**, from a `p` list of option indices on the question. They score as
  misses - this is practice, not the exam - but they read back as
  `partial-credit answer` rather than as a plain cross, because "right family,
  wrong sign" and "no idea" are different states and the feedback should not
  flatten them. Most of them are the answer that would be correct in the other
  time type, which is how the real paper builds its distractors.
- **Typed answers go through a per-question alias table owned by the category**
  (`STAB`, `BIF`, `COUPLE`, `NUM`, and `MC` for the letters), so `s` is *stable*
  in a stability question and *sync* in a coupling one without either having to
  know the other exists. The grey line under the input prints that category's
  accepted set. **Every display name must also be an alias**: the feedback shows
  "supercritical pitchfork", so typing that back has to work, and it did not
  until a test drove all 72 questions through `render` then `submit` and found
  three names the map did not accept.
- **Typing `pf` where the answer is super- or subcritical does not count as
  wrong.** It clears the box and asks which kind. Knowing it is a pitchfork and
  not knowing the sign of the cubic are different gaps.
- **The per-topic bars are the feature, not the score.** A single accuracy
  number says nothing you can act on; seven bars say which chapter to reread,
  and the thresholds (80 green, 55 amber) are set so a bar goes amber while
  there is still time to do something about it.
- Progress lives in `localStorage` under `cgovind:ese2100:quizzam1`, namespaced
  the same way as `cgovind:settings` which the theme bootstrap reads.
- **Figures are inline SVG with classed strokes, not hardcoded colours**, so the
  five bifurcation diagrams and the two phase-diagram plots follow
  `--ok`/`--bad`/`--orbit` into dark mode. The page adds those three tokens plus
  `--warn` to the pair the other coursework pages define, in both themes.
- **It asks for no font but the shared one.** Maths and the input use the system
  mono stack the other pages already use for readouts, so the page is still one
  request.

## `/intro-to-vibecoding`

Chinmay's slide deck for the Penn AI Lunch & Learn (Sep 25 2026): how he builds
things with Claude. One `index.html` plus its own pictures, `noindex`, linked
from nothing - a URL handed to a room. `tests/test_intro_to_vibecoding.py` pins
the `noindex` and resolves every relative `src`/`href`, and CI asks for the
directory by name in the sparse checkout, as it does for `/ese2100`.

**The speaker notes ship in the page.** Each slide's `<aside class="notes">` is
what the P window shows, and it is in view-source for anyone. **Shopify
specifics are under NDA** - the internal agent's connections, the review bot's
details, anything about how search relevance is judged - so they go in neither
the slides nor the notes. Chinmay says them out loud.

- **A slide is a `<section class="slide">` and everything it does is a `data-`
  attribute on it.** `data-scene` picks the 3D world, `data-cam`/`data-look` are
  where the camera sits and looks in that world, `data-path="milestones"` asks
  the world for a camera spot per click instead (the history flight),
  `data-chase="0"` follows car 0 round the track, and `data-play` makes clicks
  hit asteroids rather than advance. `.step` elements are revealed one per click
  with a stamp and a shake; `.pop` elements animate in on arrival.
- **Two scripts, and the split is what keeps the talk alive if the CDN is
  not.** The classic script is the whole deck: navigation, steps, the presenter
  window (P, synced by `BroadcastChannel`, so same browser only), the ink wipe,
  the typed terminal replay, videos. The module is decoration: it imports three.js
  from jsDelivr and draws the worlds on a canvas under the slides. If that
  import fails, every slide still works on its painted CSS sky.
- **Ten worlds, each a `build*()` returning `{ scene, update }`.** Only the
  current one renders. The rest are built lazily, and pre-built one every 350ms
  after load so a scene change mid-talk does not hitch. A scene change triggers
  `#wipe` (yellow then halftone ink, 0.6s) and the swap happens at 290ms, while
  it is covered; slides that share a world only move the camera.
  `sceneWanted` exists because mashing arrow keys during a wipe otherwise lets a
  stale timer land the wrong world.
- **The comic look is one trick: `inked()`.** Every mesh gets a black back-face
  hull scaled by an *absolute* thickness per axis, so a 34-unit building and a
  1-unit wheel get the same line. Toon materials with a three-step ramp do the
  rest. `part()` is the one constructor that does both.
- **L is lite mode** (no 3D, skies stay), F fullscreen, and the stage is a fixed
  1600x900 scaled to the window, so a projector at any resolution sees the same
  layout.
- **`me-1600.webp` is a cutout of Chinmay in the CIS 1600 bear shirt**, from
  the original of the About collage's `photo-05` (`IMG_0628` in
  `~/GDrive/Z Malarkey/Website Photos/converted/`). `rembg`'s
  `u2net_human_seg`, largest connected component kept, the bottom-right corner
  cleared first because the Ferris wheel's window frame touches the elbow and
  segments as body, then a 14px white and 5px black sticker outline. It
  replaced a touch-grass-hat cutout Chinmay did not want. The sim-racing photo
  was tried and did not cut cleanly; it is a polaroid instead.
- **Every number on a slide came from somewhere.** The r/WebGames funnel (29 /
  21 / 3 / 1) is from the launch memory note, the commit counts from `git log`
  counting `Co-Authored-By: Claude`, the test counts from the root `CLAUDE.md`.
  They will drift; re-count before reusing the deck.
- The Conductor slide deliberately shows no screenshot of the game: the one in
  `assets/ttr/` predates the rename and has a crude bot name in its chat.

## `/random/vi-grade-architecture`

Chinmay's Penn Electric Racing REV12 VI-grade sim architecture: one
self-contained `index.html`, `noindex`, linked from nothing - a URL handed to
the team. It is exported from a private claude.ai artifact of the same page.
`tests/test_random_vi_grade_architecture.py` pins the `noindex`, and CI asks
for `site/random` by name in the sparse checkout, as it does for `/ese2100`.

- **The private artifact bundled nine PDFs that this copy does not**: DTI's
  motor, inverter and CAN manuals (vendor material, possibly under NDA), the
  VN-300 manual, and the REV11 design binders. The test also fails if a `docs/`
  link or directory comes back.
- The diagram is one inline SVG; each box is a `<g class="node" data-id>`
  whose sidebar text and reading links come from the `BOXES` object in the
  page's script.

## `/cis1600/secret-santa-26`

CIS 1600's 2026 Secret Santa, `noindex`, linked from nothing. The page is
static; its endpoints (`api/status`, `api/signup`, `api/draw`, `api/wishlist`,
`api/wishlist/<id>/delete`) are the `santa` blueprint in `accounts/santa.py`,
tables `santa_signups` and `santa_wishes`. **Signing up takes a cgovind.com
login** (the shared session cookie); the row gets the account's display name and
email, and the person gets a confirmation email. A row from before logins were
required is claimed by logging in with an account that has the same email.

- **Wishlists are Amazon links.** The page has a search box that opens Amazon in
  a new tab and a field to paste the product link (or the share text from the
  app). `accounts/amazon.py` follows the link, refusing any hop that is not an
  Amazon host, and reads the title, picture and price off the product page. There
  is no Amazon API (PA-API needs an Associates account with sales). **Amazon
  often answers the box's IP with a captcha**: then there is no title, the
  route answers 422 `need_title`, and the page asks "What is it?". The link is
  kept either way.
- **A free-text gift idea sits above the wishlist** (`api/idea`, column
  `santa_signups.idea`), for wishes that are not an Amazon link. It shows on the
  giftee card and in the admin list. The column came after launch, so
  `santa.add_columns()` ALTERs it in at startup: `create_all` never adds a
  column to an existing table.
- **Your Santa sees your list only after the assignment emails go out**, as a
  "You're Santa for X" card above your own list. Before that a redraw could
  change it, so nobody sees a giftee. The assignment email links the page.

- **An admin (`ADMIN_USERNAMES`) is put on the list just by opening the page**,
  once, under their account's email, and sees "You're on the list" instead of
  the form, plus the full list with emails and a **Draw names / Redraw** button.
- **Drawing shows the pairs on the page and emails nobody.** It can be redrawn
  freely. A sign-up after a draw clears it, so a draw never leaves someone out.
- **The assignment emails are sent only by hand, when Chinmay tells Claude to**,
  never from a route:
  `ssh ubuntu@54.157.20.148 'cd /home/ubuntu/website && set -a && . ./.env && set +a && ./venv/bin/python -c "import app; from accounts.santa import mail_assignments; app.app.app_context().push(); mail_assignments()"'`
  It mails the current draw one person at a time, prints `sent`/`FAILED` per
  person, and stamps `emailed_at`, so a rerun only retries the failures. After
  that, sign-ups and redraws are closed and the public page says names have
  been drawn. Check the box `.env` has `SMTP_*` first: without it `mail.send`
  only logs the letter and still reports success.

**The art is real Peanuts art, never drawn or AI-generated** (a
hand-drawn SVG version and the AI "3D Snoopy" PNGs that flood image searches
were both rejected). Woodstock is Wikipedia's infobox PNG and Snoopy on his
doghouse is from pngmart.com; the tree is an ordinary decorated tree with
presents, also pngmart. **Each character appears once, and the scene is just
the tree on the left and the doghouse on the right**: the gang sitting in the
middle and the special's drooping tree were tried and rejected. White fills
shipped transparent, so the cutouts were flood-filled white inside their
outlines. The snow is six-armed flakes drawn on a canvas, not dots. **Every piece of text is old Microsoft WordArt**, by request: the title is
an SVG arched along a `textPath` with a rainbow gradient and a stacked-copy
extrusion, `CIS 1600` is gold tilted back in perspective, `Christmas 2026` is
chrome italic Times, and labels, buttons and messages are gradient text
(`background-clip: text`) in Anton and Archivo Black from Google Fonts. The
extrusion on HTML text is `filter: drop-shadow` chains, because `text-shadow`
paints over a `background-clip: text` fill.

## `/cis1600/merch`

CIS 1600's Fall 2026 hoodie / quarter-zip design call, `noindex`, linked from
nothing. Static, set in xkcd Script like the landing page, same 2px `--accent`
frames. Submissions go to a Google Form ("CIS 1600 Merch Designs (Fall 2026)")
in Chinmay's My Drive under 2 CIS 1600 TA/CIS 1600 TA Fall 26/CIS 1600 Merch,
not the course shared drive, because a form in a shared drive cannot have a
file-upload question. The pigeons
design is the CIS 1600 Spring 26 Slack workspace icon (old workspace icons are
where past winning designs live).

## The settings panel

The settings tile used to open a placeholder. It is now a device settings screen
— an **About** list down the left and **twelve controls** down the right, of
which **exactly one (appearance) is a real preference** and the other eleven
exist to be found. Aug 2026. It is not a Wii-menu joke; it is a phone's settings
app, and the About panel is the tell.

**No control may explain itself.** There is no subtext under any row and there
must not be: the whole point is that you do not know what `Temperature` or
`Cursor: master hand` is going to do until you do it.

### How state works

- **Every setting is a `data-` attribute on `<html>` or a custom property, and
  the stylesheet does the work.** `data-theme`, `data-crt`, `data-flipped`,
  `data-gravity`, `data-difficulty`, `data-cursor`, `data-power`, `data-frozen`,
  plus `--dim`, `--zoom`, `--frost`, `--heat`. The script's whole job is to set
  the attribute and remember it, which is why you can drive any of them by hand
  in devtools and why a reload is seamless.
- **There is a second `<script>` in the `<head>`, and it is the only script on
  the page that is not at the bottom.** It reads `localStorage` and puts those
  attributes on `<html>` before the first paint. Without it a returning
  dark-mode visitor watches the page render white and then turn black — the
  exact flash **The font** below is about, reintroduced through the back door.
  It duplicates two things with the main module (the storage key
  `cgovind:settings`, and the defaults) **on purpose**: the alternative is the
  whole page waiting on the settings module.
- **`cookies` and `saver` are `transient: true` and are never written.** Both
  put themselves back to off the moment they finish, so there is no state to
  keep, and a stored "on" would mean a reload restarts one — a cookie burst on
  load would also be a silent jump-scare, since autoplay policy blocks the sound
  without a click. The head script therefore does not read them at all.
- **Every `localStorage` touch is wrapped.** It *throws* — not returns null — in
  a browser with site data blocked and in Safari private mode, so unwrapped it
  takes the whole page's script down. Wrapped, the panel degrades to "works,
  forgets".
- **The rows are built from one spec array**, not written out in the markup —
  key, label, default, control kind, and what it does, each named once. The
  array's order is the display order. Adding a thirteenth is one object plus, if
  it needs one, a CSS rule keyed on its attribute.
- **Everything that moves a tile gets its own CSS custom property**: `--fx` (the
  drift a floating tile gets), `--gy` (the row's lift), `--dx`/`--dy` (the
  difficulty dodge), `--lift` (hover), `--rot`, `--sc`. One shared `transform`
  would mean the last writer wins and the rest silently stop. **They are
  registered with `@property`** and that is load-bearing, not decoration: an
  unregistered custom property does not interpolate, so the tiles would teleport
  instead of dodging.
- **The transitions are on the variables, not on `transform`.** The bob animates
  `--lift` every frame; a transition on `transform` would spend its life chasing
  a value that has already moved, which reads as mush.
- **One pointer handler for the whole panel**, rAF-throttled: the dodge, the
  drawn cursor and the trail all want the mouse, and mousemove fires far more
  often than the screen redraws. On the default difficulty nothing dodges, so it
## `/cis1600/superlatives-26`

CIS 1600's Fall 2026 staff superlatives, `noindex`, linked only from
`/cis1600/`. Static page, xkcd Script like `/merch`; its JSON is the
`superlatives` blueprint in `accounts/superlatives.py`, table
`superlative_ballots` (one row per account, answers as JSON). **The staff list
and the questions live in that file, not the page**, so validation and the form
cannot disagree. Staff is the 23 TAs on the course site's staff page
(`cis.upenn.edu/~cis1600/current/staff.html`), not the contacts file in Drive,
which holds every past TA too; the questions merge the sp25
and Spring 2026 Google Forms. Voting needs a login, any account can vote, and
submitting again replaces your ballot. Only `ADMIN_USERNAMES`, plus the usernames
in `RESULTS_VIEWERS` in that file, see the tallies (top five per question, plus every "why"), at the foot of the same page.

`/cis1600/superlatives-26/results/` is the reveal slideshow: the title, then per
question its name, a blank, #3, #2, #1 (each with its vote count), then "the
end". Click / → / space advances, ← / right-click goes back, `f` is fullscreen.
It reads `results` from the same `api/status`, so it shows nothing unless an
admin or a `RESULTS_VIEWERS` account is logged in; questions with no votes are skipped.

  does a couple of assignments and schedules no frame.

### The four control kinds

- **Switch** — a real `role="switch"` `<button>`, not a checkbox: it is drawn
  from nothing, so a checkbox would only mean hiding a native widget.
- **Segmented** (appearance, difficulty) — the highlight is **one element the
  script moves**, not a background on whichever button is selected: sliding one
  box is a transition, repainting three is a flicker. It can only be measured
  **once the popup is on screen** — a hidden pane is `display: none` and every
  offset reads 0 — so `paint` runs on open and on resize and must be idempotent.
- **Stepper** (`< value >`, zoom and cursor) — **showing one position at a time
  is the point**: you cannot see what the next one is until you land on it,
  which is why cursor is a stepper and difficulty is not. It wraps at both ends,
  so there is no dead arrow.
- **Slider** (brightness, temperature) — the one native element, because a range
  input is a range input. It listens on `input`, not `change`, so the page
  responds as the knob moves.

### What each one does

- **Appearance** — light/dark, the only honest preference. See **Dark**.
- **Brightness** — `--dim` on a full-page black layer, **capped at 0.88**. A page
  you can make genuinely black is a trap, not a joke.
- **Temperature** — a −100..100 slider whose track is a blue→white→red gradient.
  Cold snows (`620ms` between flakes at the first hint, `45ms` at the end — the
  ramp is what makes dragging it feel like weather rather than like switching
  something on), then frosts the edges from 60% on, then at >92% sets
  `data-frozen`, which pauses every animation on the page. **A frozen page never
  fires `animationend`**, so flakes are also swept on a timeout or they would
  never clean themselves up. Hot warms the room (`--heat`, a wash blended
  `multiply` on light and `screen` on dark, over the fire rather than under it)
  and then lights **the PlayStation Doom fire** on `#fire-layer`: the canonical
  37-colour palette, 5 screen pixels per fire pixel, `image-rendering: pixelated`.
  **Intensity is how hot the bottom row is held**, nothing else — turning it down
  makes the flames die out lower on their own, which is what the original did and
  is much better than cropping or fading a full-height fire. **The alpha ramp goes
  opaque within three steps** (`index * 110`): a gentle ramp leaves the low,
  dark-red indices half-transparent, and dark red at 25% over a white page is
  grey, so the flames read as smoke.
- **Low power mode** — greyscale plus everything crawling (5s animations, 0.9s
  transitions) plus a battery readout draining ~1% per 900ms. The `filter` goes
  on `<html>` because `body`'s is taken by CRT. Falling things are exempt: their
  timing is the joke. It **stops at 1%, never 0** — a page that has run out of
  battery and carried on is a worse joke than one that is permanently about to.
- **Zoom** — `zoom` on `.top, .tiles` only, never the root, so the panel you
  would use to undo it does not shrink with everything else.
- **Cursor** — seven positions; four draw their own picture and hide the real
  one (`invisible` hides it and draws nothing, `trail` and `default` keep it).
  `CURSORS` holds the hotspot as a fraction of the drawn size, because the
  height is unknown until the image loads. **Master hand's sprite points left**,
  so its hotspot is the leftmost fingertip, and it lags deliberately (`lag: 0.14`).
  **Flipped rotates `body` and the drawn cursor lives inside it**: a cursor
  placed at (a, b) appears at (W−a, H−b), so the coordinates are pre-inverted and
  the sprite gets an extra half-turn to come back up the right way — which costs
  no accuracy, because the origin is the hotspot.
- **Cookies** — rain, with **gravity acceleration, not constant velocity**
  (constant reads as drifting), and the switch returns to off once the last one
  lands. Emoji, so there is nothing to fetch. Scheduled even under reduced
  motion, where none are drawn, so the switch behaves the same either way.
- **CRT** — three layers plus a `filter` on the picture itself, because a tube is
  grainy, not just scanlined. The flicker is **not a smooth pulse**; a tube's
  brightness wanders.
- **Gravity** — off does not remove the tiles, it *floats* them. **The lift is on
  the two `.tilerow`s, not the ten tiles**, and by the distance the *top* row
  needs: lifting each tile to the ceiling individually puts six and four at the
  same height, interleaved into one heap, and strands `.rowlabel`, which is
  absolutely positioned against a row that never moved. The drift and tilt stay
  per-tile, and each gets a **negative animation delay** so ten tiles bob
  independently rather than pulsing as one object.
- **Flipped** — the transform goes on `body`. See the cursor note above.
- **Difficulty** — easy grows the tiles and leans them *toward* the cursor, hard
  shoves them away; **the sign is the entire difference**. Everything that
  measures a tile has to be redone when they physically move.
- **Screensaver** — enters immediately, and **any key or mouse move exits** back
  to exactly where you were. **The click that started it is itself an event**:
  without swallowing the mouseup, the very next mousemove closes it before
  anybody sees it and the switch looks broken.
- **Restore factory settings** — three presses that only change the label
  (`Are you sure?` → `really` → `absolutely`), then the real one: `#curtain`
  drops the screen to black, `restart.mp3` plays, storage is wiped and every
  control repainted from defaults, curtain up. **It does not reload** — a reload
  cuts the sound off.

### Things that must not move

- **The settings tile never dodges and gravity floats rather than throws.** The
  panel is the way back from every one of these; a setting you cannot reach the
  panel to undo is a locked door, not a joke. Same reason brightness stops at
  0.88 and `invisible` still leaves the arrows visible.

### The About panel

Ten rows, in the shape of a device's About screen. Four are the server's, from
**`/api/version` in `app.py`** (short commit, commit count, committer date,
`site/` byte total, and the Python/Flask string) — that endpoint shells out to
git once and caches, and returns live uptime on every call. The rest are the
client's: `Session` (counted from page load, which is always far larger than the
server's uptime), `Storage Used` (what this site has actually put on your
machine — the settings and nothing else, repainted on every write, so it grows
as you touch controls and drops to nothing when reset clears them), `Region`,
`Display`, `Browser`. **`Last Updated` is the exact instant in the visitor's own
zone**, which is what makes `Region` above it do some work. Uptime counts
*forward* from the one reading the server gave rather than being re-fetched.
Browser detection order matters: Edge and Opera both contain "Chrome", so the
most specific claimant is tested first.

### Assets (`site/assets/settings/`)

- `cookies.mp3` — the two binaural halves of one effect from Chinmay's sound
  library merged into a single stereo file: the left channel of the `_l_ear`
  render plus the right channel of the `_r_ear` one. They are a matched pair,
  not two sounds, so summing all four channels collapses the image instead of
  building it.
- `restart.mp3` — the Windows restart sound, for the factory reset.
- `dvd.png` — the favicon guy as an **alpha mask**, used as a CSS `mask-image`
  on a solid-coloured box: the screensaver changes colour on every bounce, and a
  `filter` cannot do that because the drawing is black and black has no hue to
  rotate. Its ground is thresholded to fully transparent and the generator
  watermark cropped off, or both show as a faint box on the black.
- `masterhand.png` — the Smash Bros sprite, background removed by flood-filling
  from the border and keeping the largest connected component (a colour
  threshold cannot work: the glove is white), then flipped to point left.
- `crosshair.svg`, `arrow.svg` — the two drawn cursors.

`prefers-reduced-motion` stops the cookies, the bob, the snow and the CRT
flicker. **The state each control sets is untouched** — only the animation.

## Dark

`html[data-theme="dark"]` and **nothing in that block is anything but `:root`** —
it redefines tokens and no selectors, so a rule added anywhere below inherits
the theme for free as long as it paints in a `var()`. First visit is
light whatever the OS says (`prefers-color-scheme` is not read anywhere); dark
is only ever the stored value of the Appearance control.

- **Every colour on the page is a token now**, including the semi-transparent
  ones: `rgba(0, 0, 0, 0.12)` is a hairline on white and invisible on #101114,
  so `--hair`, `--wash`, `--wash-2`, `--faint` and `--thumb` all exist. Four
  literals are deliberately left: the modal backdrop and its shadow (a dimming
  layer over whatever is behind it), the blurred `.fit-frame` well, Spotify's
  green and the black triangle on it.
- **The tile accents are lifted, not inverted.** Poker's navy, ttr's brown,
  kot's purple and `--music`/`--settings` (literally `#000000`) were picked to
  read against white and are an invisible modal border on dark. They keep their
  hue and gain lightness, so a modal is still recognisably its own colour.
- **Nine of the ten tile icons already work on dark** — they are drawn with
  white fills. The resume is the one exception: pure black line art on a
  *transparent* page, so it gets `filter: invert(1)` in dark and nothing else
  does. A blanket invert wrecks the coloured ones.
- `color-scheme` is set on both, so the scrollbar and the pre-paint ground the
  browser draws match the parts the stylesheet owns.

## The font

The page is set entirely in xkcd Script, so how it loads *is* how the page loads.
It used to flash: every visitor, on every visit, saw a moment of Comic Sans before
it snapped into the right face. The fixes below are layered —
if you touch one, know what the other two are doing.

- **The font was never cached.** `send_from_directory` defaults to
  `Cache-Control: no-cache`, which means "revalidate every time", so a returning
  visitor still paid a round trip to be told a 182KB file had not changed — and
  the page was drawn in the fallback until that 304 landed. `app.py` now serves
  anything under `fonts/` with a year's `max-age` (`_max_age()`), which is the
  single biggest part of the fix and the only one that helps repeat visits.
  **Nothing else on the site is cached like that**, deliberately: `index.html`
  under the same rule would take a year to update.
- **`font-display: block`, not `swap`.** `swap` is an instruction to paint the
  wrong font first. `block` holds the text invisible instead and paints once.
  `optional` is the trap: it never swaps in late, so one slow first load leaves
  the whole page in Comic Sans until a reload.
- **The characters this page uses are inlined; the full font is a fallback.**
  The rest of this list was not enough on a phone: a first visit over cellular
  still waited on 139KB with the text held invisible, so the tile labels
  vanished for a second while their icons were already drawn. The page's own
  text needs ~100 glyphs (printable ASCII plus `× ‑ – — ‹ › ★`), which subset
  to **29KB**, and that sits in the first `@font-face` as a base64 `data:` URI
  with a matching `unicode-range` - so the font is there at first paint and the
  file is never fetched. The second `@font-face` is the full file with the
  *complement* range, so an accented artist name from Spotify still gets
  the real face (lazily, under `block`). The old `<link rel="preload">` is gone
  on purpose: it would fetch 139KB the page no longer needs. **If you add a
  character outside the range** it still renders, it just costs the full
  download; to fold it in, widen both ranges and rebuild:
  `python3 -m fontTools.subset site/fonts/xkcd-script.woff2 --unicodes=<range>
  --flavor=woff2 --layout-features='*' --output-file=page.woff2`, then base64
  it into the `src`. Tested by serving the page with `/fonts/` hanging forever:
  it renders correctly and never requests it.

`.woff2` is the same font 23% smaller (182KB → 139KB); the `.woff` stays
beside it as the second `src` and is what `accounts/`, `ers/` and `kot/` still
use — **those three are still on `swap` and still ask for the `.woff`**, so they
flash the way this page used to. `drive/` is already `block`, for its own reason.

## Being found

- **`site/sitemap.xml` lists the landing page and nothing else**, which is now
  simply the truth rather than a policy: it briefly listed all twelve reachable
  pages, those pages were unlinked, Chinmay did not want them found, and in Aug
  2026 they were deleted outright instead of hidden. `robots.txt` disallows
  nothing any more for the same reason - a 404 says it better than a rule about a
  page that is not there. The sitemap is hand-kept, so `tests/test_seo.py`
  resolves every URL in it against the tree, fails on a rename, and fails if it
  ever lists something robots.txt disallows.
- **The four games cannot be in that sitemap and do not need to be.** A sitemap
  may only list URLs on its own host, so a `drive.cgovind.com` entry would
  invalidate the file. They are found the better way: the landing page links to
  all four, and Drive serves its own sitemap from its own host, generated from
  the track pool.
- **The `<h1>` is the welcome line; "hey!" is a `<p>`** (2026-08-17). They render
  exactly as before — the stylesheet's bare `h1` rule became `.hey` and both it
  and `.welcome` now state the `margin`/`font-weight` the browser default used to
  supply, so neither depends on which tag it happens to be. The swap is only for
  search: the `<h1>` is the heading weighed most, and this page's was a greeting
  containing neither Chinmay's name nor anything anybody types, while the name
  sat in the `<p>` one element below it.
- **Every `.modal` carries `data-nosnippet`, and that is the whole point of it**
  (2026-08-27). The `<meta name="description">` is a suggestion; Google writes
  the snippet it likes, and the one it settled on for `cgovind.com` was half the
  description plus *"I am a software lead for Penn Electric Racing"* - lifted out
  of `#modal-racing`, which nobody sees until they click the tile. The eleven
  modals are the only text on the page Chinmay is not choosing to put in a
  snippet, so they are all fenced rather than just the racing one; fence one and
  the next rewrite pulls from `#modal-whale` instead. It costs nothing else:
  `data-nosnippet` hides text from the snippet only, the modals are still
  crawled, indexed and ranked.
- **The description names Chinmay, not the domain.** It was "Welcome to
  cgovind.com!", which spent the first and most-read words of the snippet on a
  string already printed directly above it as the title.
- **`image` in the JSON-LD is the favicon guy, and it is aimed at the result
  thumbnail.** Google was illustrating the result with `assets/icons/kot.png` -
  the crowned green monster - because that heuristic picks a prominent `<img>`
  off the page and the twenty tile icons are the prominent images here. `image`
  on the `Person` plus the `og:image` that already pointed there are the two
  signals available; **neither is binding**, Google may keep choosing a tile. The
  only guarantee is `max-image-preview:none`, which removes the thumbnail
  altogether rather than replacing it, so it is deliberately not set.
- **`alternateName: "cgovind"` is in the JSON-LD** because the page never says
  that string as a name — only as the domain, the HackerOne handle and the email
  prefix — and "cgovind" is a query Chinmay expects to land here.
- **`<link rel="canonical">` on the landing page is the www fix.**
  `www.cgovind.com` and `cgovind.com` both answer 200 with no redirect between
  them, so a crawler sees two whole copies of the site. Doing it properly is an
  nginx redirect and **the deploy never touches nginx**, so the canonical settles
  which address is real without a hand-applied config change, and stays right if
  a redirect is ever added.
- **`chinmaygovind.github.io` now redirects here** (2026-08-14). It was live,
  ranking for Chinmay's name, and never mentioned this domain, which was the
  biggest single reason searching his name did not land on `cgovind.com`. It is
  a different repo: GitHub Pages serves its **`gh-pages` branch**, published
  from `public/` by `npm run deploy`, so the redirect had to be committed to
  both or the next deploy there would put the old site back. Pages cannot serve
  a 301, so it is a canonical plus a zero-delay meta refresh plus a
  `location.replace`. Its old pages are left on disk and dropped from the index
  with robots.txt — **but its root is deliberately still crawlable**, because a
  crawler that cannot fetch the redirect cannot follow it either.

## Conventions / gotchas

- **Links are relative** and assume `site/`-as-root; keep new ones that way. The
  only absolute paths left are `site/404.html`'s four `/audio/...` sounds, which
  are absolute so the game works whatever URL served it.
- **Nothing on `/` links to another page on this host, except the courses modal's links.** Every tile opens a modal
  or points off-site (the game subdomains, the resume PDF, YouTube, PennToday).
  That was already true before the unlinked tree was deleted, and it is why
  deleting it cost nothing.
  **The one exception is the "log in" link in the top-right corner** (Dec
  2026), which goes to `/accounts/signin?next=/`. It is absolutely positioned
  outside `.top`, so the header's grid is untouched. It is a person icon
  and "log in"; an inline script asks `/accounts/me.json` who is logged in and
  swaps in their username and a link to their profile. `.json` keeps that
  request out of the visit log, and with no accounts app it stays "log in".
- This site was lifted from `chinmaygovind.github.io/public`. Dead
  Create-React-App references (`%PUBLIC_URL%`, `logo192.png`, `manifest.json`)
  were removed then; the rest of the inheritance went in Aug 2026.
