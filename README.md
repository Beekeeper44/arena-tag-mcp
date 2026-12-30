# arena-tag-mcp

Two ways in, same engine, same Neon run log:

- **TAG-BOT screen** at `https://<project>.vercel.app/`: sign in with email + password (same accounts as ev-bot when `DATABASE_URL` is ev-bot's Neon database), type a request, see the matching slabs, deselect any, **Confirm tags**, then Undo if needed. Saved prompts are shared by everyone who signs in.
- **Claude connector** at `/api/mcp?key=<MCP_ACCESS_KEY>`: the same actions from a Claude chat.

Every search on the screen queries question 4131 fresh (no cache) using its own filters: each name you type goes into the player filter (then set, then parallel if nothing matches), AC/cert numbers go into the number filters, so only matching cards come back. Confirm re-runs those same searches before writing.

MCP server for bulk-tagging warehouse cards in Arena admin from plain directions typed in Claude.

**Recipe:** preview (draft) → stage (approval #1, freeze snapshot) → go live (approval #2, write) → verify / undo.
Every step is recorded in Neon with who asked, who staged and who approved.

## Data path

| Hop | How |
|---|---|
| Find cards | Metabase question 4131 via `/api/card/4131/query/json`, using its own `{{ }}` filters (not capped at 2,000 rows) |
| Write tag | `PATCH {ADMIN_API_URL}/cards/{ITEM_ID}` with body `{"tag":"x"}` or `{"tag":null}` |
| Admin auth | Server mints a SuperTokens session for `ADMIN_SESSION_USER_ID`, sends `Cookie: sAccessToken`, `rid: anti-csrf`, `st-auth-mode: cookie`, `Origin`, and revokes the session after each run |
| Verify | Re-queries 4131 by tag and checks each written `ITEM_ID` |

**Several names in one request:** `player_name`, `set_name`, `parallel_name` and `grade` accept a list (e.g. `["Pikachu","Charizard","Umbreon"]`). Question 4131 takes one value per filter, so the server runs one query per value (max 50 per request, e.g. 25 names × 2 sets) and merges the results by ITEM_ID. Any name that matched nothing is returned in `no_cards_found_for` so Claude can flag it before staging.

A card holds **one** tag. Setting a tag replaces the current one. Previous tags are frozen at stage time, so undo restores them exactly. `mode: skip_tagged` leaves already-tagged cards alone.

## Tools

| Tool | Writes to admin? |
|---|---|
| `find_cards` | No |
| `preview_tag_run` | No |
| `stage_tag_run` | No (freezes the list in Neon) |
| `go_live_tag_run` | **Yes** (unless `DRY_RUN=true`) |
| `undo_tag_run` | **Yes** |
| `verify_tag_run`, `get_tag_run`, `list_tag_runs`, `get_settings`, `check_admin_auth` | No |

## Setup

1. **Neon:** create a database and copy its connection string. Tables create themselves on first call.
2. **Vercel:** create a new project from this folder (push to GitHub and import, or `npx vercel`). Add every var in `.env.example`. Leave `DRY_RUN=true`.
3. **Deploy.** The endpoint is `https://<project>.vercel.app/api/mcp?key=<MCP_ACCESS_KEY>`.
4. **Test with MCP Inspector:** run `npx @modelcontextprotocol/inspector`, choose transport "Streamable HTTP", and paste the URL. Then run, in order:
   - `get_settings`: confirms env loaded and `dry_run: true`
   - `find_cards` with `{"filters":{"player_name":"Chourio"}}`: compare to 4131 in Metabase
   - `check_admin_auth` with any ITEM_ID: must return `status: 200`
   - `preview_tag_run` → `stage_tag_run` → `go_live_tag_run`: should end in `dry_run_completed`
5. **Claude:** Settings → Connectors → Add custom connector → paste the full URL including `?key=`.
6. **Go live:** set `DRY_RUN=false` and redeploy. Tag 5–10 cards with `test_pack`, check them in admin, run `undo_tag_run`, and confirm they revert. Then raise `MAX_ITEMS_PER_RUN`.

## If `check_admin_auth` fails

- **401 / "try refresh token":** admin isn't accepting the minted session. Admin sessions carry email-verification and MFA claims (`st-ev`, `st-mfa`), and a minted session may need them. `ADMIN_SESSION_EXTRA_PAYLOAD` can add them, but that marks a session as MFA-complete without MFA. Decide deliberately whether that's acceptable before using it.
- **403:** the user in `ADMIN_SESSION_USER_ID` lacks permission.
- **Network or core error:** the SuperTokens URI or key is wrong.

## Security

- `SUPERTOKENS_API_KEY` can create a session for any user. Limit who can see this Vercel project.
- The `?key=` URL is the only gate on the endpoint. Treat the full URL as a secret, and rotate `MCP_ACCESS_KEY` if it leaks.
- Only one kind of write exists (the tag PATCH). Runs execute once (atomic claim), expire after `RUN_EXPIRY_HOURS`, and are capped at `MAX_ITEMS_PER_RUN`.

## Using it in Claude

> Tag all Wembanyama Prizm Ruby Wave PSA 10s between $200 and $1,000 as sd_wemby_grail. Skip cards that already have a tag.

Claude previews and shows the count. You confirm the number, and it stages. You say go live, and it writes and reports. Later: "verify run r_…" or "undo run r_…".

## People

Accounts live in Neon table `ev_users`, the same table ev-bot uses. Point `DATABASE_URL` at ev-bot's database and everyone's ev-bot login works here; roles are shared too.

Everyone signed in has full access (search, tag, undo). **admin** also gets the Users tab. Same roles as ev-bot: `member` and `admin`.

- **Add a person:** Users → Add person → send the invite link (works once, 48 hours).
- **Admin login:** each person can be linked to their own Arena admin login (found from their email, or "link by email" / "paste ID"). Linked people's tags are written as them in admin; unlinked people write through `ADMIN_SESSION_USER_ID` (their name is still on every run). "test" checks admin accepts the login; a 403 mentioning MFA means set `ADMIN_SESSION_MFA_DONE=true`.
- **New database:** set `SETUP_CODE`, open the app, create the first admin, then delete `SETUP_CODE`.

## Watches

The Cards / Watches toggle switches the source. Watches read Metabase question **45046** (`WATCH_METABASE_CARD_ID`). 45046's SQL ends in `LIMIT 5000` (newest first), so TAG-BOT never pulls it unfiltered when it can avoid it: every word typed is sent through 45046's own filters (Tag, Brand, Model; numbers through PO #, Order #, Reference #), which run inside the SQL before the limit, and the results are merged. The request is then matched against the real values in it: brand (and nicknames like AP, Patek, speedy), model, reference number, dial color, year, condition, value range and current tag. Columns are found by name (BRAND, MODEL, REFERENCE, DIAL_COLOR, SERIAL, YEAR, CONDITION, ESTIMATED_VALUE, TAG, any *_PICTURE_URL / IMAGE column, and the item id as ITEM_ID).

Watch tags are written with `PATCH {ADMIN_API_URL}{WATCH_TAG_PATH}` and body `{"tag": ...}`. Until `WATCH_TAG_PATH` is set, watch runs only work as dry runs. **↻ Refresh from admin** on the Watches tile reads each watch's tag and status with `GET {ADMIN_API_URL}{WATCH_TAG_PATH}`, so it also needs `WATCH_TAG_PATH`. Runs record `kind` (card / watch) so undo uses the right path.

## Searching by tag

Type tag names to find what has them, on Cards or Watches: `sd_rookie_grail`, or several, `sd_rookie_grail, sd_wemby_grail`. Matching is exact (sd_grail does not match sd_grail_2). With only tag names typed, the screen opens on **Remove tag**; switch to **Add tag** to retag them. Combine with other filters: `wembanyama tagged sd_rookie_grail as sd_wemby_grail`, `remove tags vip_ship and sd_watch_grail`. Tags that nothing has are listed as "Nothing found for …".

## No limits on searching

- Every search value runs as its own Metabase query (8 at a time); there is no cap on how many.
- Every match is returned to the screen (it shows 240 at a time with "show more"; all matches stay selected).
- Words that aren't a player, set or parallel are also tried as a **tag** on Cards (and as Tag / Brand / Model on Watches), so plain tags like `vookum` work.
- Caps on writes: `MAX_ITEMS_PER_RUN` (default 1000) for tagging and Not accepted / Pending rescan; `MAX_ARCHIVE_PER_RUN` (default 200) for Archive. Change them in Vercel. Keep tag runs under ~1,000 so they finish inside Vercel's 5-minute limit.
- A watch search with nothing to send through a filter (e.g. only "blue dial over $40k") pulls 45046 whole, which its SQL caps at 5,000; the screen says so. Removing `LIMIT 5000` from 45046 fixes that case too.

## Arena Club tile (orders)

Type or paste any number of order numbers (commas, spaces or one per line). Each runs through the Order Number filter of question **45739** "Arena Club Orders Raw" (`ARENA_METABASE_CARD_ID` overrides), so there's no row limit. The orange box lists each order: card count, how many are graded 7.5 or lower, overall-check failures, and a link to the order (`ORDER_URL` column, or `ARENA_ORDER_URL` with `{order}`). Click an order to see only its cards; click again for all. Card borders come from the **Overall Check** question **15214** (`ARENA_CHECK_CARD_ID` overrides), searched by the same order numbers and matched to cards by 8AC number (or the card link): green for ✅PASS, red for ❌FAIL, uncolored if the card isn't in the check. Tiles show centering / corners / edges / surface; the popup shows Overall vs Expected. The 7.5-or-lower count comes from the grade. With no ORDER_URL column, the order link comes from CARD_URL (…/orders/<id>/cards/<id>). Tagging and undo work like Cards (same admin save).

### Grade editor (Arena Club)

Every Arena Club card shows Centering, Corners, Edges, Surface and Overall as boxes you type in right on the card (clicking a box doesn't select or deselect the card), with "overall = expected" on failing cards. Change any of them on any number of cards, then **Save grades (N cards)**. Only changed fields are sent: `PATCH /cards/{id}` `{ "centering": 9, "overall": 8.5 }` (field names `ARENA_FIELD_CENTERING`, `_CORNERS`, `_EDGES`, `_SURFACE`, `ARENA_OVERALL_FIELD`), as the signed-in person's admin login. Grades are 0–10 in half steps (0 counts). Each save is a logged run (action `grades`); undo from Recent runs puts the previous values back. Dry run works the same as for tags.

After grades are saved (and after an undo), TAG-BOT rebuilds the images exactly like the admin review page: `GET /cards/{id}` → `PATCH /cards/generate_label_images` (whole card) → the returned label and print-label links go on the card as `https://assets.arenaclub.com/...?ixlib=react-9.7.0` (from `storage.googleapis.com/arenaxlab/...`), with `frontV2LabelPictureUrl` / `backV2LabelPictureUrl` set to the label and `labelVersion`, trimmed pictures untouched → `PATCH /cards/generate_slab_images` with that card (returns the slab links) → `PATCH /cards/{id}` with the new label, V2 label, print label and slab links (`ARENA_SAVE_IMAGE_LINKS=false` skips this last save). If a step fails, the grade save still stands and the screen lists the cards to open in admin. `ARENA_REGENERATE_IMAGES=false` turns all of this off.

### Approve (make live)

Next to the save button, **Approve (make live)** (on by default, remembered per browser) does what **Approve** on the admin review page does, after the grades are saved and the label and slab are rebuilt: `POST /grades/review` with a new grade record — `status: "approved"`, `kind: "review"`, the grades, `gradingReport`, every picture link (slab also as V2 slab), the card's details (from the card and the card's last review grade), and who reviewed it: `graderId` from `GET /users/{admin user id}/grader`, `gradingTaskId` = the card's `review` task from `GET /grading_tasks?...&where=card_id={id}`, `name` = the TAG-BOT user, `userId` = their linked admin login. With it off, saves wait for Approve on the review page. Undo of an approved save restores the old grades, rebuilds the images and approves the old grades again. The approving login needs review permission in admin (a grader record).

Clicking **Save & approve** (or **Save grades to admin**) opens a confirm popup — "Do you wish to approve these N cards to admin?" — listing each card and its grade changes (old → new). If the tag box has a tag, the popup offers **Also tag these cards as <tag>** (on by default): after the grades are saved and approved, the same cards are tagged with a normal tag run (logged, undoable on its own).

**How grade changes are written (matches the admin review page):** TAG-BOT does not PATCH grades onto `/cards/{id}` (admin returns a server error for that). For each card it loads the card, puts the new grades on it, rebuilds the label (`generate_label_images`) and the slab (`generate_slab_images`) from that card, then approves with `POST /grades/review` carrying the new grades and the new label/slab links. A grade change is therefore always an approval, exactly like the review page. Undo approves the previous grades the same way.

The approval body is exactly the field list the review page sends (captured from a real Approve; 65 fields), filled from the card as it stands with the new grades and the new label/slab, plus reviewer (`graderId`, `name`, `userId`), the card's review task, and real `startedAt` / `finishedAt` / `duration`. After approving, TAG-BOT reloads the card and checks the new grades are on it; if not, the card is reported as "approved, but admin didn't apply the new grades" instead of saved.

### Live grades (Arena Club)

Metabase reads a copy of admin's data that updates on a delay, so right after a card is regraded or made Authentic in admin, 45739 can still show the old grade. After every Arena Club search TAG-BOT also asks admin directly (`GET /cards/{id}`, as the signed-in person's admin login) for each card's overall, subgrades, slab picture and tag, and updates the tiles. Overall 0 = Authentic (all grades as admin has them, "AUTHENTIC" instead of PASS/FAIL); a 0 subgrade on a graded card means "not overridden" in admin, so the measured value stays. The line under the search box says how many cards were updated this way.

## Archive (Archived At)

The **Archive** action on the Archived, Precision Labeling and Arena Club tiles makes the same calls as admin's **Archived At → Set / Unset** button (captured from a real Set). It's built in, so `ARCHIVE_STATUS_WRITE` isn't needed for it.

| Step | Call |
|---|---|
| Read card | `GET /cards/{id}`: previous `archivedAt`, `isInMarketplace`, `status` are saved on the run for undo |
| Set: log | `POST /v2/operation-logs { cardId, kind: "archive", note, startedAt, finishedAt, version: 1 }`. The note is picked with pills: `<499`/`500+`, `FS`/`BS`, issue type, e.g. `<499 FS Sticker` |
| Set: card | `PATCH /cards/{id} { archivedAt: <now>, isInMarketplace: false }`; admin then shows status `archived` |
| Unset | `PATCH /cards/{id} { archivedAt: null }` |
| Undo | puts back `archivedAt`, `isInMarketplace` and, if it changed, `status` |

Every PATCH is checked against the card admin sends back. If the log isn't saved, the card isn't touched. `ARCHIVE_LOG_PATH` overrides `/v2/operation-logs`.

- **Combine changes:** pick Apply or Remove in any of the three groups (Not accepted, Pending rescan, Archive), in any mix. One confirm runs them in order (Not accepted → Pending rescan → Archive); if one fails, the ones after it don't run. Each gets its own Undo.
- **Bulk:** select one card or many (up to the run limit). Each card gets its own row of note pills, pre-filled from its archive log; with several selected, **Set all** pills fill every card at once and any single card can be changed after. Cards already archived in admin are shown and skipped. Each card gets its own log entry and Archived At write; undo covers the whole batch.
- Before Set, TAG-BOT asks the two questions admin asks in pop-ups as checkboxes: *I've emailed the customer* once for the batch, and *removed from box N* for each card admin still has in a box (`boxId`). Both are logged on the run. Archiving doesn't clear `boxId` in admin, the same as admin's own Set.

## Pending rescan (Rescan Requested At)

**Pending rescan** works like Archive and makes the same calls as admin's **Rescan Requested At → Set / Unset** (captured from a real Set). It's built in, so `ARCHIVE_STATUS_WRITE` isn't needed for it.

| Step | Call |
|---|---|
| Read card | `GET /cards/{id}`: previous `rescanRequestedAt` and `status` saved for undo |
| Set: log | `POST /v2/operation-logs { cardId, kind: "note", note: "Manually set rescanRequestedAt  <note>", startedAt, finishedAt, version: 1 }` |
| Set: card | `PATCH /cards/{id} { rescanRequestedAt: <now> }` |
| Unset | `PATCH /cards/{id} { rescanRequestedAt: null }` |

One card or a batch (up to `MAX_ARCHIVE_PER_RUN`), with the same note pills and **Set all** as Archive. No customer-email or box confirmation.

## Corners → none (Arena Club tile)

**③ Remove subgrades task → Corners** (Grades row) sets every corner annotation to `none` on the selected cards, the same way as editing a corner on the grading page and clicking Approve (captured from admin):

| Step | Call |
|---|---|
| Grader | `GET /users/{adminUserId}/grader` → the signed-in person's grader id |
| Corners | `GET /grading_tasks?where=card_id={cardId}` → the 4 `kind:"corner"` tasks; current labels come from each corner's newest approved / override grade |
| Override | `POST /grades/corner { kind:"review", status:"reviewer_override", labels (severity "none"), side, cardId, gradingTaskId, picture ids, graderId, userId, name, expectedAccuracy:null }` |
| Approve | `PATCH /grades/corner/{id} { status:"approved", labels, notes:[{kind:"secondary", note:"Corner Auto Approved"}] }` |
| Images | `PATCH /cards/generate_label_images`, `/cards/generate_slab_images` (once per card) |

All four corners get an approved override under the TAG-BOT user's name, even ones already at none. The admin API doesn't recalculate the Corners subgrade from the new annotations (the admin page does that itself), so set Corners with the grade editor if it should change. Dry run reads and reports only. Undo (Recent runs) overrides each corner back to its previous labels. Limit: `MAX_ARCHIVE_PER_RUN` cards (8 admin calls per card).

## Grades row (Arena Club tile)

Above Change status, in run order: **① Remove subgrades task** (corners Review Override → none), **② Clear subgrades** (pick which, → 0), **③ Clear overall** (→ 0). **Apply to admin (N)** fills 0 into the selected cards' overall and the picked subgrades, then opens the usual Save & approve confirm (label + slab rebuilt, approved, undo from Recent runs). ③ Remove subgrades task (amber row): **Corners** runs the corner Review Override → none below, after any zeros are saved; Centering / Edges / Surface show "(soon)" until their Review Override is captured.

### Edges → none

① Remove subgrades task → **Edges** overrides all four edges (top / bottom / left / right), approved under the TAG-BOT user's name (captured from admin's edge Review Override):

| Step | Call |
|---|---|
| Edges | from the same `GET /grading_tasks?where=card_id=…` (`kind:"edge"`); `linePadding`, `cardOffset`, `cardSize` copied from the reviewed grade |
| Override | `POST /grades/edge { grade: { kind:"review", status:"reviewer_override", labels: [], side, cardId, gradingTaskId, picture ids, graderId, userId, name, linePadding, cardOffset, cardSize }, croppedAt: null }` |
| Approve | `PATCH /grades/edge/{id} { status:"approved", labels: [], notes:[{note:"Edge Auto Approved"}] }` (if that body isn't accepted, it's sent wrapped in `grade`) |

An edge's "none" is no annotations (`labels: []`). Undo puts each edge's annotations back.

### Surface → none

① Remove subgrades task → **Surface** overrides front and back surface under the TAG-BOT user's name (captured from admin's surface Review Override). It's **one step**: `POST /grades/surface { grade: { kind:"review", status:"reviewer_override", labels: [], side, cardId, gradingTaskId, pictureId, graderId, userId, name, cardSize, score fields, notes:[{kind:"review", note:""}] }, croppedAt: null }`. There's no approve PATCH; admin's own surface overrides stay at `reviewer_override`. Undo puts each side's annotations back.

## Card tags (multi-tag)

Cards hold several tags now (admin's **Edit Tags**). TAG-BOT writes card tags the same way, captured from admin:

- **Add tag:** `POST /admin/v1/items/bulk-tag { ids: ["card_<id>"], add: ["<tag>", ...] }`. Adds the tag(s) and keeps the card's other tags. Type several in the tag box separated by commas; start a tag with `*` to add it as required (`*no_pack`), exactly as admin sends it.
- **Remove tag:** `POST /admin/v1/items/bulk-tag { ids: [...], remove: ["<tag>"] }`. Takes off just that tag.
- **Undo:** an add is undone by removing that tag (skipped on cards that already had it); a remove is undone by adding it back.

The response is `{ updatedCount, unchangedCount, failures }`; any failure marks the card failed. Set `TAG_API=legacy` to go back to the old single-tag `PATCH /cards/{id} { tag }`. Watches still use `WATCH_TAG_PATH` (one tag).

## Arena Club Customer tile

Same tile and tools as **Arena Club** (order search, overall check, grade editor, Grades row, status changes, tags), but it searches **customer** orders through Metabase question **47455** (Arena Club Customer; `ARENA_CUSTOMER_CARD_ID` overrides it) instead of 45739. It needs the same Order Number filter. The Overall Check (15214) is shared.

### Tag box workflow (cards)

One tag box for **Add tag** and **Remove tag**: type tags (Enter or comma makes a pill), pick Add or Remove, then **Apply to admin** / **Remove in admin** for the selected cards. The cards, your selection and the typed tags all stay on screen afterwards, so you can add or remove again straight away. Remove with typed tags sends `remove: [...]` for just those tags (cards without them are left alone); undo adds them back.

### Watches: search by any field

Name a field and its value, in any order and combination: `dial black`, `bracelet textile`, `gender male`, `box original`, `papers no` (or `no papers`), `case 40mm`, `movement automatic`, `condition like new`. Same field twice = either; different fields = all. These combine with brand / model / ref / price as before, e.g. `rolex sea-dweller dial black bracelet steel no papers`.

### Users (TAG-BOT accounts)

Everyone signed in sees the **Users** tab (who has access, role, on/off). Only **admins** can add people, change member/admin, send invite links, link admin logins and switch people on/off. alan@arenaclub.com and austin.crawford@arenaclub.com are always admins; `ADMIN_EMAILS` in Vercel (comma-separated) adds more. Those accounts are admins whatever their saved role, so an admin can always get back in.

## Crop tile

Same tile and tools as **Arena Club** (order search, grades, status, tags), searching Metabase question **48181** ("crop"; `ARENA_CROP_CARD_ID` overrides). Adds an **Approve crop** row: approve the front + back crop tasks on the selected cards. Approve = admin's Verify crop → Approve: `PATCH /grades/crop/{scan grade id}` on each crop task's scan grade (front_scan / back_scan) with `{ status:"approved", notes:[{kind:"secondary", …}] }` under the TAG-BOT user's name. Sent 6 cards at a time with progress, one retry, and a failed list.

### Orders pill (Crop tile)

Under the tiles, **Orders · Metabase 48181** lists every order in the Crop question, grouped by order: earliest **due date** first (any column with "DUE" in its name; red = past due, orange = within 3 days), card count and card statuses. **↻ Refresh** re-reads 48181 (orders, due dates, card counts, crop marks) and keeps your picks. Click to pick, Shift+click for a range, **Select all**, then **Copy** (just the order numbers, one per line; or drag over the order numbers like normal text and Cmd/Ctrl+C) or **Search N orders** (fills the prompt and searches them all at once). The prompt also takes several orders pasted in any form: commas, spaces or one per line.
- **Crop column** in the Orders list: **✓ TAG-BOT** when Approve crop ran on the order (hover for who, when and how many cards; recorded automatically after each live run), and a **manual** tick for orders cropped by hand. Both are saved for the whole team (table `crop_marks`).

### Photo checks (Crop tile)

- **Shape:** each photo should be 2.5 × 3.5 (width/height ≈ 0.714, ±4%). Otherwise it's flagged "not 2.5 × 3.5" with the reason (sideways / top-bottom cut / side cut).
- **Whole card in frame:** the server (`photo-check`, `lib/photo.ts`, jpeg-js) measures the background space on each side of the photo. The scanner bed is near-black or near-white; a side counts as having space only if its outer edge is that bed colour. A busy edge (card art) or a plain edge in another colour (e.g. a navy card border) is the card itself at the edge. Less than 0.4% on a side = "card runs into the … edge (may be cut off)", or "cut off on the … (shifted in the photo)" when the opposite side has over 3%; sides more than 5% apart = "off-centre". A good scan has a thin even margin all round. Only Arena photo addresses are read (storage.googleapis.com, assets.arenaclub.com); results are cached.
- Flags show as a red badge on the tile and a red note under the photo in the card popup (with pixel size, inches at 300 DPI and the margin on each side).
- **Two levels:** **red "⚠ card cut off?"** = card runs into an edge, is shifted and cut, or is more than 5% off-centre. **Light amber "⚠ check edges"** = the whole card is in, but a side has under 0.8% space or the sides are 2.5–5% uneven (close call). The scanner background can be white on some sides and black on others (lid + shadow); both count as space.
- **Crop tightness:** a good crop hugs the card. More than 2.5% scanner background on any side = FAIL ("too much background … crop not tight"); 1.5–2.5% = CHECK. (A card whose own border is black on a black scanner bed counts its border as background, which also pushes a loose crop to FAIL.)
- A side whose plain edge colour no other side shares (e.g. black on one side, white on the other three) is treated as the card's own dark border/art reaching the edge, not scanner background: it doesn't count towards "too much background" or off-centre.
- **Dark scanner bed showing:** black background on 3–4 sides of the card = FAIL ("crop takes in the scanner bed"); on 2 sides = CHECK. A good crop shows only a thin white edge, or none.
- **Tight trims pass:** if all four rounded card corners show (background in each corner, card along the edges next to it), the whole card is in the photo, so a crop right to the card's edges is a PASS even with no space around it. A cut-off card has at least one square corner.
- **Corners on tight crops:** all four rounded corners showing = PASS. Two or three showing (e.g. the top corners squared off) = CHECK "no rounded corner at the top-left / top-right: card may be clipped there". On a tight crop the dark edges are the card itself, so the background / off-centre rules are skipped.
- The check lives in `lib/photo-core.js`, shared by the server and the demo page. After editing it, run `node scripts/sync-photo-core.mjs` to copy it into `public/tagbot.html`.
- **Thin white edge:** when the card's own four rounded corners show just inside a thin margin, the whole card is in, so very little space (even under 0.4%) is a PASS.
- **Top vs bottom corners:** if the card's corners are square on one side (e.g. top) but rounded on the other, and the card sits against an edge with space on the opposite side, it's cut off there: FAIL, naming the missing corners. Square corners with the card touching all four edges evenly = CHECK.
- **Thin dark strip on one side:** if it ends at a clean line of another colour (e.g. a grey card border), it's real scanner bed/shadow and counts; if the dark carries on into the card, it's the card's own dark edge and is ignored.
- **Top vs bottom corners (with space around):** square corners on one side while the opposite side's corners are rounded = "card cut off at the top" (or bottom / left / right): FAIL.
- **Crop already done?** After a Crop search, TAG-BOT reads each card's front + back crop tasks from admin (`crop-status`) and shows **approved crop** (both), **approved front** / **approved back** (one side), or **crop to do** on the tile, whoever approved them. The Crop row shows "N approved · N to do" with **Select just the N to do**. Approve crop also skips sides already approved.
- **Customer** column in the Orders list (Metabase 48181 `Customer Name`).
- **Front / back picks (card popup, Crop tile):** under each photo a **✓ Approve front / Skip front** (and back) button; keys **V** = front, **N** = back (**C** / **B** zoom front / back, **M** whole card). Approve crop then approves only the picked sides for that card (cards with both skipped are left out of the crop step). Tiles show **approve front only / back only / crop: skip**, and the confirm lists the counts.
- **After Apply to admin (Crop tile):** TAG-BOT re-reads the cards from admin, the crop status of every card on screen, and (if the Orders list is open) Metabase 48181. Orders whose cards on screen all have their crop approved show **✓ all approved** (or **N/M approved**) from admin, even before Metabase catches up.
- When a Crop search for an order comes back with no cards (48181 has dropped it, crop done), that order is taken off the Orders list straight away. **↻ Refresh from admin** on the Crop tile does the same from admin: it re-reads each card's crop and takes orders whose cards are all approved off the list, then re-reads 48181 and kept off on refresh ("N done … taken off"), even if the full list hasn't caught up yet.
- **Only crop to do · Front to do · Back to do** (Crop tile, under Select all / Clear). Tiles say "approved front · back to do" / "approved back · front to do"; the Crop row breaks the count down (both approved · neither · back to do · front to do). **Only crop to do**: shows only cards whose crop isn't fully approved in admin (to do, or one side only), with the count, and selects just those.
- Photo checks (2.5 × 3.5 shape, PASS / CHECK / FAIL frames and words) run on the **Crop tile only**; Arena Club, Arena Club Customer and the other tiles show photos plainly.
- **Edge glow (popup and C / B zoom):** PASS shows green bars on all four sides, placed exactly like the red / yellow ones; a FAIL with no named side shows red on all four. Tile frames sit outside the photo with a gap, so nothing overlaps the card. the photo check reports which sides are cut (`cutSides`). Those sides get a red bar with a glow just outside the photo (yellow for CHECK), never on top of it, and a label naming them with arrows, e.g. "↓ Bottom cut off", "↑ Top + ← left cut off", "All 4 sides cut off". FAILs without a side (dark scanner bed, loose crop) keep the full red frame.
- **Black pieces rule (current verdict):** a side FAILs when its outermost band (0.4% deep) is mostly black/dark-grey and the band 2–3.5% in is not (≤30% black, ≥20 points less): black at the very edge that isn't part of the card. It also FAILs when that side's two corners are square while the opposite side's are rounded. Black at the edge on a card that is dark just inside too = CHECK. Nothing found = PASS. On today's 9 real photos: all 5 FAILs caught on the right side; dark Topps Chrome Black cards (McDaniels) still come out wrong.
- The C / B zoom never crops the photo: the white box sizes to the picture, which fits the window with room for the label and glow.
- **Dark line along an edge:** a side also FAILs when, along at least 60% of it, the outermost pixels are a dark line (luminance under 110 and 70+ darker than the card just inside), e.g. a scanner shadow line down the left of a card back. Fainter 1px lines (like a light grey scan edge) are ignored.
- **Dark bits along an edge:** a side FAILs when, along at least 30% of it, the outermost pixels are very dark (luminance under 80, 60+ darker than the card just inside): scanner bed showing in strips or pieces. A uniform mid-grey scan line is ignored.
- **Missing card border:** a side FAILs when it is dark right to the edge while the other three sides show a light card border (e.g. a white-bordered card whose top band runs off the photo).
- **Hover box (popup and C / B zoom):** hovering a photo shows a separate 4× box (a 400×240 rectangle, wider than tall, so more of an edge fits) next to the pointer, with a white square on the photo marking what's magnified.  The square centres on the pointer and can run past the photo edge, so the full edge and the space beyond it are always visible (it lines up with the photo as drawn, inside the padding). The photo itself never moves or crops. The box label names the spot (e.g. "bottom-right") and, on the Crop tile, adds the cut side when the pointer is on it ("↓ bottom cut off"). It flips to the other side of the pointer near the window edge and disappears when the pointer leaves.
- **Frame line at the edge (dark cards):** a side FAILs when, along at least half of it, a light frame line sits within ~1.6% of the edge with dark on both sides of it (e.g. a Prizm front whose dark outer border runs off the top and bottom). Limit: a dark card scanned on a black bed whose own cut edge shows as a bright line could trip this.
- **Popup keys on the last card:** Next is disabled on the last card, so focus now falls back to Prev (or the popup itself) instead of the page, and any key pressed while focus is on the page body is passed to the open popup. C / B / V / N / M / Space / arrows work without clicking first.
- **Orders list loads faster:** the Orders list now asks Metabase for one row per order + card status (Snowflake groups question 48181 by `Order Number` / `Card Status`, with the earliest `Due Date` and the `Customer Name`), so a few hundred small rows come back instead of every card with its photo URLs (7,700+ rows). If the question lacks those columns, the API key can't run native queries, or the grouped result hits 2,000 rows, it falls back to reading every row as before.
- **Readable errors:** when the host itself answers with an error object (e.g. a time-out), the message now shows its text and status code instead of "[object Object]".
- **"Admin rejected TAG-BOT's login (403 invalid claim)":** admin's SuperTokens turned down the session TAG-BOT mints, because a claim it now requires is missing (the message names it: `st-mfa` = MFA done, `st-ev` = email verified, or a role). Every admin write fails until that's sorted (crop approve, tags, grades); nothing is changed. Fix on the admin side (an allowance for TAG-BOT's service sessions) or, deliberately, via `ADMIN_SESSION_MFA_DONE` / `ADMIN_SESSION_EXTRA_PAYLOAD` (see the 401 note above for the trade-off). Failure reasons under the progress bar now show up to 180 characters, with the full text on hover.
- **Admin session claims (same as ev-bot / ORDER CHECK / Merge):** each session TAG-BOT mints for admin now carries the admin user's SuperTokens roles and permissions (`st-role`, `st-perm`, read from SuperTokens core) and, when `ADMIN_SESSION_MFA_DONE=true`, "MFA done" (`st-mfa` with each sign-in factor's time). Admin answers 403 "invalid claim" without them. Set `ADMIN_SESSION_MFA_DONE=true` in Vercel (all environments) and redeploy. `SUPERTOKENS_USER_ROLES=false` turns the roles part off.
- **403 "invalid claim … arena-admin-tenant":** admin only accepts sessions in its own tenant, `arena-admin` (the `tId` in an admin access token). TAG-BOT now mints sessions there by default (same fix as ev-bot). If `ADMIN_SESSION_TENANT_ID` is set in Vercel to anything else (e.g. `public`), change it to `arena-admin` or delete it, then redeploy and **test** in Users. Keep `ADMIN_SESSION_MFA_DONE=true`.
- **Empty Orders list on the Crop tile:** when Metabase 48181 returns no cards, the Orders list now says "Nothing waiting on crop right now" instead of the misleading "no due date column" note. (Late Dec 2026: crop tasks on new raw cards are being approved within about a minute of being created, so the done/queued queue is often empty.)
- **Tab icon and name:** the tab is named just "TAG-BOT" and shows the TAG-BOT robot (white robot on a clear background) instead of the default globe. It's embedded in `public/tagbot.html` (32 and 64 px, plus a 180 px Apple touch icon), with copies in `app/icon.png` and `app/apple-icon.png` for Next.js.
- **Build guard against stray ev-bot files:** `tsconfig.json` skips ev-bot-only files (`lib/cardladder.ts`, `copies.ts`, `evage.ts`, `evrange.ts`, `orders.ts`, `paste.ts`, `tagfilter.ts`, `target.ts`, `tasks.ts`, `title.ts`, and the `sql` / `tests` folders) if they ever get uploaded into this repo, so the build doesn't break. They're not part of TAG-BOT and can be deleted from GitHub.
