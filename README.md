# Grimoire Table

A digital table for D&D 2024 (2024 Player's Handbook) campaigns: build rules-legal
characters, roll physics-based 3D dice with the party in real time, manage a shared
party inventory and gold, and give the DM a private notes space — all as a static
site you can host for free on GitHub Pages.

No build step. No framework. Plain HTML/CSS/JS modules + Firebase.

## What's inside

**Character creation & sheet**
- Guided 2024 builder: Class → Background → Species → Abilities → Skills & Languages → Features → Spells → Equipment → Details → Review. Every option comes from `data/*.json` (built from the 2024 Player's Handbook — all 12 classes and 48 subclasses with level 1–20 features, 10 species with lineages/ancestries, 16 backgrounds, 75 feats, 391 spells, the full equipment list), and each step checks the choices it needs: species lineage + spellcasting ability, Human skill/Origin feat, background tool, origin-feat picks (Skilled, Magic Initiate, Musician, Crafter), Fighting Style, Divine/Primal Order, Eldritch Invocation, Expertise, Weapon Mastery, cantrips, prepared spells and the Wizard spellbook.
- Start at any level 1–20 (fixed or rolled HP): a Level Choices step asks for the subclass and each Ability Score Improvement or feat (Epic Boon at 19), and skill/expertise/invocation/weapon-mastery/cantrip/prepared-spell/spellbook counts scale with the starting level. Details include personality traits, ideals, bonds, flaws, lifestyle and full appearance.
- An unfinished character is kept as a draft in the browser, so a refresh doesn't lose progress. Clickable step pills jump back to any step.
- Starting equipment (class option A/B/C + background option A/B) goes into your inventory: packs become a backpack with their contents inside, and armor you're trained with is equipped.
- Tabbed sheet — **Core** (abilities/saves/skills with passive scores), **Actions** (unarmed strike, equipped weapon attacks, toggleable class resources), **Spells** (slot tracking incl. Warlock Pact Magic, prepared-spell list, a spell picker), **Feats & Traits** (origin feat with sub-choices, level-gated species traits, class features, subclass, multiclassing, weapon mastery), **Inventory** (currency, weight/value, containers), **Description**.
- Click AC or HP in the Vitals panel for a full breakdown (armor/Dex/shield/manual adjustments; hit dice and a "spend a Hit Die" heal action).
- Short Rest / Long Rest buttons that recharge the right resources and spell slots automatically.
- Right-click any d20 modifier (ability check, save, skill) for a quick Advantage/Disadvantage roll, or to set a manual override.
- XP tracker (PHB 2024 thresholds) and a **Level Up** dialog: choose which class gains the level (multiclassing checks the 13+ prerequisites), average or rolled HP, subclass at its level, Ability Score Improvement or a feat (prerequisites checked; Epic Boon at 19), and Fighting Style for Paladin/Ranger.
- Vitals panel in the style of D&D Beyond: quick Damage / Heal / Temp HP (temp absorbs first, massive damage and damage at 0 HP handled), death saving throws at 0 HP, the 2024 conditions, Exhaustion levels (−2 to D20 Tests and −5 ft. speed per level, applied to rolls automatically), Concentration tracking (set when you cast, with the DC prompt when you take damage), speed and passive Perception.
- Actions tab: an attack table (weapons, unarmed strike, attack/damage spells with to-hit or save DC) and your features sorted into Actions / Bonus Actions / Reactions with their limited-use trackers, plus filters. Fighting Styles (Archery, Dueling, Thrown Weapon Fighting) apply to attack and damage.
- Inventory shop: add or **buy** gear, weapons, armor and ammo (coins are deducted with change), packs arrive as a backpack with their contents, and 346 magic items from the 2024 DMG can be added — magic weapons and armor are built on the base item you choose (e.g. Longsword +2), with attunement (max 3), charges, Potions of Healing you can drink, and AC/save bonuses (Cloak/Ring of Protection, Bracers of Defense) applied automatically.
- Subclass spells (Domain, Oath, Circle, Patron, Sorcery, Fey Wanderer/Gloom Stalker) are shown as always prepared and don't count against your limit.
- Spells tab: per-class cantrip / prepared limits, a searchable spell list with full descriptions, Wizard spellbook, species and Magic Initiate spells with their free once-per-Long-Rest casts, and Cast buttons that spend a slot (pick the level to upcast) and roll attack, damage (cantrips scale at 5/11/17) or healing.

**Campaigns**
- DM creates a campaign, gets a 6-character invite code; players join with it and attach a character.
- **Game Table** — 3D physics dice tray (d4–d100, custom dice-count builder, Adv/Dis, free-text notation), shared real-time log.
- **Party** — tabbed view of every party member's full sheet.
- **Party Loot** — a shared inventory and 5-coin currency pool anyone can send items/gold to or take from.
- **DM Notes** — private to the DM.
- **Story** (DM) and **Journal** (players) — a story planner. *Sessions*: plan the next session from a prep template (strong start, scenes, secrets & clues, locations, NPCs, encounters, treasure), then write the recap; tick which quests it moved forward. *Story arcs*: arcs broken into quests or beats with a status (Not started / In progress / Done / Failed), a progress bar, reordering, details and loose threads. *Lore*: locations, factions, NPCs, items, history, deities, creatures and secrets with summaries, Markdown details, tags, search and kind filters. Anything marked 👁 shared (a session's recap, an arc, a quest, a lore entry) appears read-only in the players' Journal tab, live; the rest stays DM-only. ✦ buttons ask the AI assistant to help plan a session, polish a recap or expand a lore entry. Stored in `campaigns/{id}/story/{id}`; needs the `story` rule in `firestore.rules`.
- Characters can quit a campaign and join another anytime from the sidebar's **⋮** menu (also where character deletion lives).
- **Demo Mode** — no Firebase needed to try everything: data lives in `localStorage` + `BroadcastChannel`, and each browser tab has its own sign-in, so a second tab can be a second player in real time.

**DM tools**
- **NPCs** — lightweight roster entries (name + portrait; class/species/background are optional, so an NPC can be a fully-statted spellcaster or just "a regular person"). Each NPC gets the same inventory, notes, and stat tools as a player character.
- **Full sheet access** — as DM, you can edit and roll for *any* character in your campaign, not just NPCs. Players can still edit their own characters too.
- **Social** — a relationship web between NPCs and/or player characters, with a \u201312 to +12 affinity score and freeform notes per relationship.
- **Combat tracker** — start combat with any mix of party + NPCs, roll initiative for NPCs directly, or send a roll request that pops up a modal on the right player's screen (wherever they are in the app) showing their bonus. Turn order shows portraits; Action/Bonus Action/Reaction/Movement toggle per turn and auto-clear on End Turn. Attacking and moving on the VTT auto-mark Action/Movement used.
- **Map Workshop** — upload map backgrounds and build a folder-organized library of reusable furniture/props, each optionally flagged as Half/Three-Quarters/Total Cover.
- **VTT** — a grid-based 2D tabletop per map: left-click to select/drag your own token (players) or any token/object (DM), right-drag to pan, a ruler in feet, square/circle/cone (equilateral) AoE markers, a fog-of-war brush and eraser for the DM (one merged layer, stored at `maps/{mapId}/fogs/mask`). Grouped toolbar with keyboard shortcuts (V select, R ruler, S/C/T AoE, G fog, E reveal, F fullscreen, 0 fit); fullscreen keeps menus, pickers, toasts and dice on top. Cover AC bonuses apply and clear automatically as tokens cross a cover object's footprint.
  - **Dim light**: the Dim brush (D) paints areas players can still see, but darkened and blurred, for distance, shadow or poor lighting; painting it over fog turns that fog into dim, Reveal clears both, Reveal dim (X) clears only dim, and Clear asks which to clear. A Dim strength slider (shown with the dim brushes) sets how dark it looks to players on each map; the default leaves the map about two thirds as bright. Stored beside the fog mask (`maps/{mapId}/fogs/dim`).
  - **Loot**: when a monster dies the DM sees what its stat block says it carries plus the DMG Individual Treasure and Treasure Hoard tables for its CR (row highlighted), with Roll or Average buttons; coins are editable, items can be added from the catalog or removed, and clicking an item shows its description. Nothing is rolled automatically.
  - **Hidden by default**: monsters and NPCs the DM places start hidden from players (faded with a dashed ring for the DM) until shown from the right-click menu, the creature panel, or the Encounter button's "Reveal and add them". **Fog all** covers the whole map so the DM can reveal it bit by bit.
  - **Sheets hidden by default**: players clicking a monster or NPC see only its name until the DM shows its sheet (type, health, conditions and effects) from ✎ / Name & what players see….
  - **Names and secrets**: right-click a monster or NPC → Name & what players see… to rename it and choose whether players see its real name (or an alias such as "Hooded Figure"), its picture, and its type/health/conditions. The alias is what appears on the map, in the shared roll log and in the initiative order; the DM always sees the real name.
  - **Initiative in the VTT**: the Initiative button (I) docks the whole Combat tab over the map, so turns, initiative, the order and End Combat work without leaving the VTT.
  - **Monster sheet**: ability scores with save buttons, rollable skills, senses and gear, then traits, actions, bonus actions, reactions and legendary actions as collapsible entries with their attack, damage and save DC buttons. Recharge abilities are marked used and roll to come back at the start of the monster's turn; X/Day abilities and legendary actions have use pips (legendary ones reset each turn).
  - **Shared creatures**: right-click a creature (or a selection) → Give control… to let chosen players run it fully: move it, its HP, conditions, effects, rolls and grapples, its outline colour, and end its turn. A PC or NPC is shared through its character (`sharedWith`), so its whole sheet opens for them, including in their VTT side panel. Players right-click a creature they run for its panel, sheet, Grapple a creature…, letting go, and Outline colour…. Needs the tokens and characters rules in `firestore.rules`.
  - **Outline colour**: the DM, and players for creatures they run, can colour a token's ring (Ally, Enemy, Neutral, more, or any colour) to show who stands where.
  - **Moving things**: with Snap on (the default; toolbar # Snap or N, remembered per browser) tokens snap to whole squares (half squares for Tiny); off, they land on quarter squares. AoE shapes snap too, and hold Alt to place a shape freely. Tokens can go past the map's edge (negative squares), where a faint grid continues; fog only covers the map itself. Squares and circles show a dot at the point they spread from. Drag a box on empty map to select several. Hold Shift and nothing moves: Shift+drag adds another box of tokens to the selection (it can start on a token), so you can gather tokens from different areas, and Shift+click adds or removes one token. Then drag one of them (without Shift) to move them all, or right-click for group actions (hide, initiative, front/back, remove). Tokens stack: smaller creatures stand on top of larger ones and the last one dropped is on top; clicking a spot with several tokens lists them so you can pick one (a drag there then moves the one you picked), and right-clicking a stack does the same for the DM's menu. Square and cone AoEs rotate with their handle or [ ].
  - **Edit Map** (VTT toolbar, or Edit in Map Workshop): rename a map, replace or remove its picture, set its size, and change the grid live with a slider or exact pixels, or by saying how many squares wide the picture is. Tokens resize with the grid; on a map with a picture they stay on the same spot in it, on a blank map they keep their squares. Saves as you go, atomically, so players follow along.
  - **Map stages** (Edit Map → Stages): other pictures of the same map (flooded, on fire, at night). Showing a stage swaps the picture for everyone while tokens, fog, grid and size stay put; switch quickly from the stage menu in the VTT toolbar. The original picture becomes stage 1. Stages are DM-only in Firestore (`maps/{mapId}/stages`), so players only ever see the stage being shown.
  - **Map windows** (DM): the ⧉ Windows button in the VTT toolbar, or the ⧉ button beside a map in the map list (or right-click it), opens that map in a floating window over the main one: a live view with its tokens, fog and dim light. Drag windows by the title bar, resize from the corner, minimise them, or ⇄ swap one with the main map. Up to 4 at once; they and the main map are remembered per campaign in the browser. Right-click a token in a window to hide/show it or move it to the main map or any other map; with several tokens selected in the window (drag a box, or Shift), the menu acts on all of them, in formation, grapples included. A player whose character is moved this way (or any way) follows it to the new map, and their view centres on their token whenever it lands off their screen.
- **Homebrew** (sidebar → Homebrew): anyone, player or DM, can make monsters, spells, magic items, feats, species and backgrounds, from scratch or by copying an official one (New homebrew → Copy an official…, or Copy to my homebrew on a compendium magic item); a copy keeps the parts the form doesn't show, such as species lineage choices, feat benefits, monster art and treasure. Each lives in its creator's library and is Private (only them), Campaign (the campaigns they tick can use it) or Public (anyone signed in finds it under Public homebrew and can copy it; it can be shared with campaigns too). Character creation offers your own library plus what's shared in your campaigns; sheets, the compendium (Source: Homebrew) and the VTT monster picker (Official / Homebrew filter) include it too. Creators can Hide an entry: it's no longer offered for new picks, but characters and tokens already using it keep working. A character keeps a copy of the homebrew it uses (`character.homebrew`), so its sheet works for the DM and party even for an entry in someone's private library. A DM placing their own homebrew monster in the VTT shares it with that campaign automatically. Storage: `homebrew/{id}` (creator only) and `campaigns/{id}/homebrew/{id}` (shared copies).
  - **Sharing a player character**: "Give control…" on a PC token lets other players play that character too (an absent friend's PC): they can move its token on any map and use its whole sheet, and a switcher in their VTT sidebar flips between their own character and shared ones. Stored as `sharedWith` on the character; the owner always keeps control.
  - **Damage of several types** (Flame Strike, Ice Storm, a monster's "Slashing plus Fire") is rolled as one roll: one total, with each type's dice shown. Rolls in the 3D popup play one after another in order.
  - **Monsters** (🐉 button) are placed straight from the Monster Manual — pick a count and optionally place them hidden. Every monster has default token art from the CC0 [Dungeon Crawl Stone Soup tiles](https://opengameart.org/content/dungeon-crawl-32x32-tiles) (`assets/monster-tokens/`; closest-match creatures, swappable per campaign with 🖼). They live on the map only (`kind: "monster"` tokens carry their own `stats`), so removing the token removes the monster; use NPCs → "From Monster Catalog" for named recurring foes.
  - **Creature panel** (click any creature): HP with Damage/Heal/Temp where the damage type applies resistance, immunity and vulnerability (species resistances included for PCs); massive damage, death saves and Concentration DCs; the 14 conditions + Exhaustion with their effects spelled out (Unconscious adds Prone, Incapacitated ends Concentration and grapples, condition immunities block); editable resistances/immunities/vulnerabilities/condition immunities; monster saving throws (auto-fail Str/Dex when Paralyzed/Stunned/…, Disadvantage on Dex when Restrained) and attacks that pick Advantage/Disadvantage from conditions and apply the Exhaustion penalty; private rolls for the DM.
  - **Automation**: Speed-0 conditions (Grappled, Paralyzed, Petrified, Restrained, Unconscious) lock a token and say why. Grappling asks who the grappler is, pulls the target within 5 ft, and the target then follows the grappler (dashed tether); the grappler can drag it to any angle around itself, always touching. A grapple ends when the grappler is incapacitated, drops, or leaves the map without it; moving the grappler to another map brings what it holds along, still grappled. Players can grapple with creatures they run, including someone else's character (the DM's screen then adds the Grappled condition). Frightened and Charmed name their source, and a Frightened creature can't willingly move closer to it.
  - **Status effects** beyond the 14 conditions, on the creature panel and the sheet: spells (Bless, Bane, Haste, Slow, Shield of Faith, Shield, Barkskin, Blur, Faerie Fire, Guiding Bolt, Hex, Hunter's Mark, Stoneskin, Enlarge/Reduce, Aid, Heroism, Freedom of Movement, Death Ward, Silence, Sanctuary, Protection from Evil and Good, Mirror Image, Confusion), actions (Raging, Reckless, Dodging, Dashing, Disengaged, Half and Three-Quarters Cover, Surprised), hazards (Burning, Suffocating), and custom ones. They apply automatically to AC, Speed, attack and save rolls, damage taken, condition immunities, HP and token size, count down at the start of the creature's turn, and run turn effects like Burning damage. The toolbar shows whose turn it is, with End Turn.
  - **Loot**: when a monster drops to 0 HP the DM sees its loot — its Gear plus DMG Individual Treasure coins by CR, with a "Roll hoard" for monsters whose Monster Manual Treasure tag is Arcana/Armaments/Implements/Relics/Any (magic items rolled by CR rarity and theme) — and can send it all to Party Loot.
  - Tokens show condition badges, HP bars (DM; PCs for everyone), a dead marker and the current turn. Right-click (DM): hide/show for players, the six creature sizes (Tiny → Gargantuan), grapple, initiative, move to another map. ⚔ Encounter puts every visible creature on the map into initiative (monsters roll automatically).
  - NPCs can be hidden from the roster (and the VTT's add-token list) or deleted.
  - *Fog first:* players see the map fully fogged until that map's saved fog has loaded, so reloading, switching maps or a sync update never reveals what's underneath.
  - *Caching:* decoded map backgrounds and token portraits, round token sprites, each map's last fog and each map's pan/zoom are cached in memory for the session. With Firebase, Firestore's offline cache (IndexedDB) makes reloads instant and queues changes made while offline.
  - *Sync:* the toolbar badge shows Synced / Syncing / Offline (with the number of queued changes). A token you just moved keeps its new spot while the server catches up, and each AoE shape is its own document (`maps/{mapId}/aoeShapes/{shapeId}`), so two people editing at once no longer overwrite each other.
- **AI assistants** (sidebar → AI Assistants, and the 💬 button in the bottom-right corner of every page): each user adds their own AI models as a named list (Claude, OpenAI GPT, Google Gemini, OpenRouter, Open WebUI, Ollama, LM Studio, Groq, Mistral, DeepSeek, xAI, or any OpenAI-compatible server), picks a default and switches between them in the chat. "Load models" lists what a key can use and "Test" checks it.
  - The chat sees what you have open when "Share what's on screen" is on: your character sheet, the campaign (party, NPCs for the DM, the story planner, or for players only what the DM shared) and the VTT map with its creatures (players only see what they can see).
  - **Library search**: assistants call search tools over the app's rules data (spells, monsters, magic items, feats, classes and features, species, backgrounds, equipment, class options, homebrew) and the full text of the rulebooks (PHB 2024, DMG 2024, MM 2025, Xanathar's, Tasha's), open whole entries or book pages, and cite book and page. Models without tool calling get the top search hits added to the question automatically. The book text is built from the PDFs in `docs/` by `scripts/rules-build/build_books.py` into `data/books/`, which is **gitignored like the PDFs**, so it is never published with the site; on another device (or the deployed site) anyone can add a book they own with "Import a book PDF" on the AI Assistants page, which reads it in the browser and keeps it in that browser only (IndexedDB).
  - **Making things**: the assistant can draft homebrew (monster, spell, item, feat, species, background; opens in the editor to review), and for the DM NPCs, battle maps (drawn as SVG and turned into a map), story arcs with quests, lore entries, session plans, and monsters placed on the open VTT map. Each shows as a card and nothing is created until you press its button.
  - API keys stay in that browser's `localStorage` (per account) and calls go straight from the browser to the provider; nothing is stored in Firestore. Local servers (Ollama, LM Studio, Open WebUI) must allow this site's origin (CORS). Claude uses Anthropic's official SDK (loaded from esm.sh) with streaming, prompt caching, and server-side fallbacks for the models that support them.
- **No Firebase Storage needed** — portraits, map backgrounds, and component art are compressed client-side and stored as base64 directly in Firestore documents (see `js/image-utils.js`), since Storage typically isn't part of a free-tier setup.



## Item Compendium

The sidebar's **Item Compendium** lists every magic item from the 2024 DMG and every weapon, armor, piece of gear, tool and ammunition from the 2024 PHB, with search and filters; each opens to its description (weapons include their properties and mastery). Gear and tool text comes from the PHB via `scripts/rules-build/equipment_text.py`.

## 1. Run it locally first (Demo Mode, zero setup)

```bash
npx serve .
# or: python3 -m http.server 8080
```

Open the printed URL, enter a name, and you're in. Open a second tab with a
different name to see campaigns/rolls/party loot sync live.

## 2. Turn on Firebase (production mode)

Create a project at [console.firebase.google.com](https://console.firebase.google.com):

| Firebase console section | What to enable |
|---|---|
| **Build → Authentication → Sign-in method** | Enable the **Google** provider |
| **Build → Firestore Database** | **Create database** (production mode) |
| **Authentication → Settings → Authorized domains** | Add your GitHub Pages domain, e.g. `yourname.github.io` |

In **Project settings → General → Your apps**, add a **Web app** and copy the
generated config into `js/firebase-config.js`, replacing the `YOUR_...`
placeholders. The app detects a real config automatically and leaves Demo Mode.

### Firestore security rules

Paste `firestore.rules` into **Firestore Database → Rules** and publish. Players
can only edit their own characters and inventory; the DM can adjust HP/XP for the
party; DM Notes are DM-only; `rules_*` collections are public read-only.

### Rules data (optional Firestore seeding)

The app reads the rules from the bundled `data/*.json` files (cached by the browser, no
Firestore reads). Seeding Firestore is only needed if you switch `RULES_SOURCE` in
`js/data-loader.js` to `"firestore"`. To rebuild the JSON from your own copy of the 2024
Player's Handbook, Dungeon Master's Guide and Monster Manual (monster treasure tags), put the PDFs in `docs/` and run `scripts/rules-build/build.sh`.

#### Seed the rulebook data into Firestore

`js/firebase-config.js` is your **public web config** — safe to commit, but it can
only do what a signed-in user is allowed to do under your security rules. Seeding
reference data (classes, species, spells, etc.) is a trusted server-side action, so
it uses the separate **Admin SDK** instead:

1. Firebase console → **Project settings → Service accounts → Generate new private key**.
   Save the downloaded file as `scripts/service-account.json` (already `.gitignore`d — never commit it).
2. `cd scripts && npm install`
3. `node import-rules-data.js`

This seeds `rules_species`, `rules_classes`, `rules_backgrounds`, `rules_skills`,
`rules_feats`, `rules_spells`, `rules_class_features`, and `rules_meta`
(alignments + the weapons/armor/ammo/gear catalog). It's idempotent — rerun it
anytime after editing `data/*.json` to push updates; documents are keyed by each
item's own `id`, so nothing duplicates.

## 3. Deploy to GitHub Pages

**Option A — GitHub Actions (included, obfuscates `js/` before publishing):**
1. Push this whole folder to a new GitHub repo (root of the repo) — this includes `.github/workflows/deploy.yml`.
2. Repo **Settings → Pages → Build and deployment → Source**: "GitHub Actions".
3. Push to `main`; the workflow copies the site to `dist/`, runs `javascript-obfuscator` on `dist/js`, and deploys `dist/`. `scripts/` (the Admin SDK folder) is excluded from what gets published.

**Option B — plain branch deploy (no obfuscation):**
1. Push this whole folder to a new GitHub repo.
2. Repo **Settings → Pages → Build and deployment → Source**: "Deploy from a branch".
3. Branch `main`, folder `/ (root)`. Save.

Use one option or the other, not both. Either way you'll be live at
`https://<username>.github.io/<repo-name>/` shortly after. Everything uses
relative paths and `import.meta.url` for data loading, so a project sub-path
needs no config changes.

### Migrating to a new Firebase project later

`scripts/` is intentionally separate from the app itself so it's easy to point
at a different project: update `js/firebase-config.js` with the new project's
web config, publish `firestore.rules` in the new project's console, download a
service account key for it into `scripts/service-account.json`, and run
`node import-rules-data.js` again. Live campaign data (maps, NPCs, combat
state, etc.) doesn't need seeding — it starts empty and is created through the
app as you play, same as a fresh project.

## Data model (Firestore collections)

```
campaigns/{campaignId}
  name, dmUid, dmName, inviteCode, memberUids[], memberNames{uid: name}, partyCurrency{cp,sp,ep,gp,pp}
  campaigns/{campaignId}/log/{entryId}            -- rolls + chat, append-only
  campaigns/{campaignId}/notes/{noteId}           -- DM-only
  campaigns/{campaignId}/story/{entryId}          -- story planner: type 'session'|'arc'|'quest'|'lore';
                                                      revealed:true ones are readable by players
  campaigns/{campaignId}/partyInventory/{itemId}  -- shared loot pool
  campaigns/{campaignId}/relationships/{relId}    -- DM-only social web (affinity between PCs/NPCs)
  campaigns/{campaignId}/combat/state             -- single doc: active, round, currentTurnIndex,
                                                      combatants[], pendingRollRequest
  campaigns/{campaignId}/maps/{mapId}             -- name, backgroundBase64, gridPx, widthPx, heightPx
    campaigns/{campaignId}/maps/{mapId}/tokens/{tokenId}
                                                   -- kind:'pc'|'npc'|'component', refId, x, y, w, h,
                                                      imageBase64, isCover, coverType
  campaigns/{campaignId}/componentFolders/{id}    -- { name }
  campaigns/{campaignId}/componentLibrary/{id}    -- reusable furniture: name, imageBase64, folderId,
                                                      defaultW, defaultH, isCover, coverType

characters/{characterId}
  ownerUid, name, isNpc, portraitBase64, classes[{classId, level, subclassId}], speciesId, backgroundId,
  alignment, xp, abilityScores{}, abilityOverrides{}, skillOverrides{}, savingThrowOverrides{},
  skillProficiencies[], skillExpertise[], savingThrowProficiencies[], hp{current,max,temp},
  hitDiceUsed, acAdjustments[], currency{cp,sp,ep,gp,pp}, resourcesUsed{}, weaponMasteries[],
  featChoices{}, spellsPrepared[], spellSlotsUsed{}, pactSlotsUsed, appearance{}, personality,
  campaignId, currentMapId, notes
  characters/{characterId}/inventory/{itemId}     -- personal items (weapon/armor/ammo/gear)

rules_species/{id}, rules_classes/{id}, rules_backgrounds/{id}, rules_skills/{id},
rules_feats/{id}, rules_spells/{id}, rules_class_features/{id}   -- one doc per entry
rules_meta/alignments   { list: [...] }
rules_meta/equipment    { weapons: [...], armor: [...], ammo: [...], gear: [...] }
```

NPCs live in the same `characters` collection as player characters (with
`isNpc: true` and `ownerUid` set to the DM), which is what lets a DM edit,
roll for, and give inventory to an NPC using the exact same sheet UI a player
gets — no separate NPC system to keep in sync.

## Replacing / extending the rules data

`data/*.json` is starter data hand-extracted from the 2024 Player's Handbook —
core class traits, species traits with level-gating, background triads, the full
weapons/armor/ammunition tables, origin feats, a curated ~40-spell starter list,
and a curated set of class features/resources (Rage, Second Wind, Sneak Attack,
Cunning Action, and similar). It's plain flat JSON specifically so you can extend
it — full spell lists, every subclass's features, more feats — without touching
app code. Edit the JSON, then rerun `node scripts/import-rules-data.js` to push it
to Firestore. Every view reads through `js/data-loader.js`, so any shape you add
is just there to use.

## How the dice roller stays fair and in sync

Every roll's actual result comes from `crypto.getRandomValues` on the rolling
player's device (`js/dice/roll-logic.js`) — never from the physics engine — so
results are trustworthy and reproducible in the log. The 3D tumble
(`js/dice/dice-tray.js`, three.js + cannon-es) is a synced *cosmetic* animation:
the roll broadcasts with a shared seed, and every client plays the same-looking
tumble before revealing the already-decided number.

## Known limitations / roadmap

This is a deep v1 covering character sheets, campaigns, and now DM/VTT tools —
not a full commercial VTT. Deliberately simplified:

- **Spells**: a curated ~40-spell starter list, not the full 2024 spellbook. The
  "known vs. prepared" distinction between classes (Wizard prepares from a
  spellbook, Sorcerer "knows" a fixed list, etc.) is unified into one
  `spellsPrepared` list per character for simplicity.
- **Class features**: a curated set of iconic, mostly level 1–5 features per
  class (enough to demonstrate the resource-tracking system), not the complete
  20-level feature progression for all 12 classes and 48 subclasses. Subclass
  *choice* is tracked; subclass *feature text* isn't yet itemized.
  Weapon Mastery properties are shown for reference; their unique mechanical
  effects (Vex, Sap, Graze, etc.) aren't automated — apply them manually.
- **Multiclass HP**: approximated using your first class's Hit Die scaled by
  total level, rather than summing each class's own Hit Die per level (the
  fully correct multiclass HP rule). Proficiency bonus, spell slots, and
  ability math are all total-level-correct.
- **Action economy**: Attacking and moving on the VTT auto-clear Action/Movement
  for whoever's turn it is; everything else (bonus actions, reactions, using a
  skill, Dash) is a manual toggle, since whether a given skill check "counts"
  as your action is genuinely DM/context-dependent, not something to guess at.
- **Cover** is bounding-box overlap between a token and a cover-flagged
  component on the same map — a practical approximation, not true line-of-sight
  raycasting. It reads correctly for "standing behind the crate" and misreads
  for anything requiring an actual sightline calculation.
- **Token movement sync** writes on drop, not continuously mid-drag — other
  viewers see a token jump to its new spot rather than glide, which avoids
  write-spamming Firestore during a drag.
- **AoE shapes** (rectangle/circle) on the VTT are a local, temporary visual
  aid for the person who drew them — not broadcast to other clients, and don't
  auto-detect which tokens fall inside.
- **Images live in Firestore, not Storage**: portraits/maps/components are
  compressed client-side (`js/image-utils.js`) to fit Firestore's per-document
  size limit. Map backgrounds in particular will look noticeably more
  compressed than a native VTT product with real object storage — that's the
  deliberate trade-off for staying on a Storage-free setup.
- **AC** from armor is formula-driven (base + Dex cap + shield); it doesn't yet
  read a Strength requirement into a Speed penalty.
- Feats beyond Skilled's skill choice don't yet have their own configurable
  sub-options (e.g., Magic Initiate's specific cantrip picks) — track those in
  Notes for now.

The code is modular by design (`js/rules-engine.js` for math, `data/*.json` for
content, one file per sheet tab under `js/sheet/`) so all of the above are
additive, not rewrites.
