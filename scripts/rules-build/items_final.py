# Magic items (DMG 2024): headings found by their "Type, Rarity (Requires Attunement)"
# line, names cleaned by items_names.py plus the explicit fixes below.
import re, json, collections, items_names as N, clean, textfix
FIX = {
 "Ammunition +1, +2, of +3": "Ammunition, +1, +2, or +3", "And Location": "Amulet of Proof against Detection and Location",
 "Reproaching Shield": "Arrow-Catching Shield", "Axe of the Dwarves Colors": "Axe of the Dwarvish Lords", "Bawa Yaoa's Dancing Broom": "Baba Yaga's Dancing Broom",
 "Back of Beans": "Bag of Beans", "Daern of Enor": "Dagger of Venom", "Daern Ysgard Amulet": "Dark Shard Amulet", "Drifiglobe": "Driftglobe",
 "Dust of Sneezing and Holding": "Dust of Sneezing and Choking", "Epreeti Bottle": "Efreeti Bottle", "Ersatz Elven": "Ersatz Eye",
 "Figurine of Wondrous": "Figurine of Wondrous Power", "Ofjumping Boat": "Folding Boat", "Green of Seeing": "Gem of Seeing", "Hat Eye": "Hag Eye",
 "War of Vermin": "Hat of Vermin", "Heward's Handy Caverns": "Heward's Handy Haversack", "Heward's Handy Spice": "Heward's Handy Spice Pouch",
 "Horn Ofsilent Alarm": "Horn of Silent Alarm", "Horseshoes Ofa Zephyr": "Horseshoes of a Zephyr", "Instrument Ofillusions": "Instrument of Illusions",
 "Ring Ofjumping": "Ring of Jumping", "Ring Ofx-ray Vision": "Ring of X-ray Vision", "Tron Flask": "Iron Flask", "Lute of Thunderous Jumping": "Lute of Thunderous Thumping",
 "Manta of Bottle Health": "Manual of Bodily Health", "Manual of Quickness of": "Manual of Quickness of Action", "Nine Flies Stalker": "Nine Lives Stealer",
 "Nolzur's Marvelous Points": "Nolzur's Marvelous Pigments", "Poi of Etherealness": "Oil of Etherealness", "Horse of Dwarvenkind": "Orb of Dragonkind",
 "Horse of Time": "Orb of Time", "Potion of Clairvopance": "Potion of Clairvoyance", "Rod of Tyrant Summoning": "Ring of Djinni Summoning",
 "Ring of Elemental Com-": "Ring of Elemental Command", "Rope of Security": "Rod of Security", "Rope of the Space Deep": "Rod of the Pact Keeper",
 "Shield +1, +2, of +3": "Shield, +1, +2, or +3", "Stars of Healing": "Staff of Healing", "Stars of Striding": "Staff of Striking",
 "Sra of Warning Secrets": "Staff of Swarming Insects", "Stone of Gops Luck Blackstone": "Stone of Good Luck (Luckstone)", "Sword of Has": "Sword of Kas",
 "Talking Bottle": "Talking Doll", "Wand of Ruins": "Wand of Orcus", "Wand of the War Mace +1, +2, of +3": "Wand of the War Mage, +1, +2, or +3",
 "Wand of Weeks": "Wand of Web", "Weapon +1, +2, of +3": "Weapon, +1, +2, or +3", "Well of Many Wraps": "Well of Many Worlds",
 "Belt of Dwarvenkind": "Belt of Dwarvenkind", "Moonstruck Sword": "Moon-Touched Sword", "Armor #1, +2, of +3": "Armor, +1, +2, or +3", "Crystal Ball": "Crystal Ball",
}
ELEMENTALS = ["Bowl of Commanding Water Elementals", "Brazier of Commanding Fire Elementals", "Stone of Controlling Earth Elementals"]
# Headings the name cleaner would snap to the wrong item
RAW_FIX = {"ARMOR OF VULNERABILITY": "Armor of Vulnerability", "SMOLDERING ARMOR": "Smoldering Armor", "SPELLGUARD SHIELD": "Spellguard Shield"}
# Items only the layout text finds (the other scan scrambles their headings)
LAYOUT_ONLY = {"Smoldering Armor", "Spellguard Shield"}
# Words printed under a picture that the scan doesn't have
ENDINGS = {"Gloves of Thievery": (r"\+5 bonus to Dexterity$", "+5 bonus to Dexterity (Sleight of Hand) checks.")}

# Scan slips common enough to fix everywhere: "1d3" read as "143", dice run into the next
# word, words run together, a line-end hyphen read as "~", the final period read as a comma
SCAN_FIXES = [
    (r"\b(regains|regain|roll|rolls|rolling) 14(3|4|6|8|10|12|20|100)\b", r"\1 1d\2"),
    (r"\b14(3|4|6|8|10|12|20|100)(?= (?:expended|charges|days|hours|minutes|rounds))", r"1d\1"),
    (r"\b(\d+d\d+)(?=[A-Za-z])", r"\1 "),
    (r"(\w)~ (\w)", r"\1\2"), (r"(\w)~\n(\w)", r"\1\2"),
    (r"\bitis\b", "it is"), (r"\bifit\b", "if it"), (r"\bIfit\b", "If it"), (r"\bofit\b", "of it"), (r"\bofits\b", "of its"),
    (r"\bofa\b", "of a"), (r"\bofthe\b", "of the"), (r"\bona\b", "on a"), (r"\bOna\b", "On a"), (r"\btoa\b", "to a"), (r"\bIfa\b", "If a"), (r"\bifa\b", "if a"),
    (r"\bIfthere\b", "If there"), (r"\bIfeither\b", "If either"), (r"\bhappensif\b", "happens if"), (r"\bofyou\b", "of you"), (r"\bofair\b", "of air"),
    (r"\bThour\b", "1 hour"), (r"\bLhour\b", "1 hour"), (r"\bI-foot\b", "1-foot"), (r"\bspelleasting\b", "spellcasting"), (r"\bSpelicaster\b", "Spellcaster"),
    (r"(^|\n)‘", r"\1"), (r"(?<=\s)‘(?=[A-Z])", ""),
]
# Where text wraps around a picture the scan drops the hyphen: "suscepti ble",
# "Annihila tion", "In tell igence". Rejoin pieces that only make a word together.
def join_splits(desc):
    def ok(w): return w.lower() in DICT
    toks = re.split(r"(\s+)", desc)
    out, i = [], 0
    while i < len(toks):
        w = toks[i]
        if w.strip() and re.fullmatch(r"[A-Za-z]+", w):
            for n in (3, 2):  # a word in three pieces, then two
                parts = toks[i:i + 2 * n - 1:2]
                gaps = toks[i + 1:i + 2 * n - 1:2]
                tail = re.search(r"[.,;:)]*$", parts[-1]).group(0) if parts else ""
                if tail: parts = parts[:-1] + [parts[-1][:-len(tail)]]
                if len(parts) == n and all(re.fullmatch(r"[A-Za-z]+", p) for p in parts) and all(g == " " for g in gaps):
                    joined = "".join(parts) + tail
                    if ok(joined) and not all(ok(p) for p in parts) and all(len(p) > 1 for p in parts):
                        out.append(joined); i += 2 * n - 1; break
            else:
                out.append(w); i += 1
            continue
        out.append(w); i += 1
    return "".join(out)

def tidy(desc):
    desc = join_splits(desc)
    for a, b in SCAN_FIXES: desc = re.sub(a, b, desc)
    return re.sub(r",\s*$", ".", desc)

def slug(n): return re.sub(r"[^a-z0-9]+", "-", n.lower().replace("'", "")).strip('-')

def name_of(raw, el):
    up = re.sub(r"\s+", " ", raw or "").strip().upper()
    if up == 'ELEMENTALS': return ELEMENTALS[el[0]], el.__setitem__(0, el[0] + 1)
    if up in RAW_FIX: return RAW_FIX[up], None
    n = N.clean_name(raw or "")
    return FIX.get(n, n), None

# Picture captions come out of the scan as nonsense ("Hasner oF Twunoeanorrs",
# "Bac oF Mowoine"): mixed-case words with no real lowercase words or punctuation
def is_caption(line):
    s = line.strip()
    if not s: return False
    if re.search(r"\b(oF|OF)\b", s) and not s.isupper(): return True
    if re.search(r"[\d.,:;!?()]", s): return False
    toks = re.findall(r"[A-Za-z’']+", s)
    if not toks: return False
    real_lower = [w for w in toks if w.islower() and len(w) >= 3 and w not in ("or", "of")]
    # ...and at least one made-up word (a lone "When" is a real line broken off by the scan)
    return not real_lower and len(s) < 60 and any(junk_word(w) for w in toks)

# ...and lines that are mostly words found in neither the dictionary nor the books
DICT = set(w.strip().lower() for w in open('/usr/share/dict/words') if w.strip().isalpha())
SEEN = collections.Counter(re.findall(r"[a-z]+", (open('txt/phb-cols.txt').read() + open('txt/dmg-full.txt').read()).lower()))
def junk_word(w):
    w = re.sub(r"[’']s$|n[’']t$", "", w.lower())
    return len(w) > 1 and w not in DICT and SEEN[w] < 4
# a caption in brackets on its own line ("(Tavoenr)", "Govems (Ion)") or at a line's end
def scrub(line):
    s = line.strip()
    if len(s) < 40 and re.fullmatch(r"[“”\"©\s]*(\w+\s+)?\([^)]*\)?\s*", s): 
        inner = re.findall(r"[A-Za-z]+", s)
        if inner and not any(w.islower() and len(w) > 2 and w in DICT for w in inner): return ""
    return re.sub(r"\s+\w+\s+\(([A-Za-z]+)\)\s*$", lambda m: "" if junk_word(m.group(1)) or len(m.group(1)) <= 4 else m.group(0), line)
def is_gibberish(line):
    toks = re.findall(r"[A-Za-z][A-Za-z’']*", line)
    junk = sum(junk_word(w) for w in toks)
    return junk >= 2 and junk * 2 >= len(toks) or (len(toks) == 1 and junk == 1 and not re.search(r"[.,;:)]$", line.strip()))

def body_of(t, hits, k):
    """Type line and the raw body lines of hit k."""
    hit = hits[k]
    tl = hit['typeline']; i = hit['i'] + 1
    # skip the physical lines already folded into the type line
    extra = tl.count(' ') - t[hit['i']].strip().count(' ')
    while extra > 0 and i < len(t):
        if t[i].strip(): extra -= t[i].strip().count(' ') + 1
        i += 1
    while i < len(t) and not t[i].strip(): i += 1
    while i < len(t) and (tl.count('(') > tl.count(')') or re.match(r"\s*\(\+?\d\)|\s*(Rare|Very Rare|Legendary|Uncommon)\b", t[i])):
        tl += ' ' + t[i].strip(); i += 1
        while i < len(t) and not t[i].strip(): i += 1
    end = hits[k + 1]['i'] - 1 if k + 1 < len(hits) else min(len(t), i + 80)
    # the next item's heading (and any table rows between it and its type line)
    j = end - 1
    while j > i and (not t[j].strip() or re.fullmatch(r"[\d\s\-–]+|\d*d\d+", t[j].strip())): j -= 1
    if k + 1 < len(hits) and t[j].strip() and re.sub(r"\s+", " ", t[j]).strip() == hits[k + 1]['name']: end = j
    body = [l for l in t[i:end] if not l.startswith('@@') and not re.fullmatch(r"\s*\d{1,3}\s*", l) and not re.search(r"CHAPTER\s*7|MAGIC ITEMS A", l.replace(' ', ''), re.I)]
    # a wide table on the other column can share a line: keep this column's part
    body = [re.split(r"\s{8,}", l.strip())[0] for l in body]
    body = [scrub(l) for l in body]
    body = [l for l in body if l.strip() and not is_caption(l) and not is_gibberish(l)]
    # drop trailing heading lines that belong to the next item
    while body and body[-1].strip().isupper() and len(body[-1].strip()) < 50: body.pop()
    return tl, body

# Choosing between the two scans. Word pairs inside one printed line are always in order
# in the raw layout text, so in-line pairs are checked against that; the pairs across
# line breaks are checked against the other scan. The bounding-box scan fails inside
# lines (and splits lines into out-of-order pieces), the layout scan fails across lines
# (columns mixed on pages with wide tables). The description with fewer misses wins.
def words(s): return re.findall(r"[a-z0-9]+", s.lower())
def inline_pairs(lines): return [p for l in lines for w in [words(l)] for p in zip(w, w[1:])]
def join_pairs(lines):
    out = []
    for a, b in zip(lines, lines[1:]):
        wa, wb = words(a), words(b)
        if wa and wb: out.append((wa[-1], wb[0]))
    return out
def all_pairs(t):
    lines = [l for l in t if l.strip() and not l.startswith('@@')]
    lines = [re.split(r"\s{8,}", l.strip())[0] for l in lines]
    return set(inline_pairs(lines)) | set(join_pairs(lines))
# words cut in two at a column edge ("suscepti ble", "pas ses")
def split_words(lines):
    pairs = inline_pairs(lines) + join_pairs(lines)
    return sum((a + b) in DICT and (a not in DICT or b not in DICT) for a, b in pairs) / max(1, len(pairs))
def miss(pairs, ref):
    # pieces of a split word don't count either way (both scans split the same words)
    pairs = [p for p in pairs if not ((p[0] + p[1]) in DICT and (p[0] not in DICT or p[1] not in DICT))]
    return sum(p not in ref for p in pairs) / max(1, len(pairs))

tb = open('txt/dmg-items-fixed.txt').read().split('\n'); hb = json.load(open('items_hits.json'))
tl_ = open('txt/dmg-items-layout-fixed.txt').read().split('\n'); hl = json.load(open('items_hits_layout.json'))
ref_b, ref_l = all_pairs(tb), all_pairs(tl_)
ref_line = set()
for l in open('txt/dmg-full.txt').read().split('\n'):
    for seg in re.split(r"\s{3,}", l):
        w = words(seg); ref_line.update(zip(w, w[1:]))
el = [0]
bbox = [(name_of(h['name'], el)[0], k) for k, h in enumerate(hb)]
el = [0]
layout = {}
for k, h in enumerate(hl):
    n = name_of(h['name'], el)[0]
    layout.setdefault(n, k)

items, picked = [], {"bbox": 0, "layout": 0}
chosen = [(n, "bbox", k) for n, k in bbox] + [(n, "layout", layout[n]) for n in sorted(LAYOUT_ONLY) if n in layout and n not in dict(bbox)]
for name, src, k in chosen:
    if src == "bbox":
        tl, body = body_of(tb, hb, k)
        if name in layout:
            tl2, body2 = body_of(tl_, hl, layout[name])
            bad_b = miss(inline_pairs(body), ref_line) + miss(join_pairs(body), ref_l)
            # a drop cap's opening quote landing mid-line ("this magic ‘When weapon") is a sure sign
            bad_b += sum(bool(re.search(r"\w\s+‘[A-Z]", l)) for l in body) / max(1, len(body))
            bad_l = miss(inline_pairs(body2), ref_line) + miss(join_pairs(body2), ref_b)
            bad_b += 5 * split_words(body); bad_l += 5 * split_words(body2)
            if bad_l + 0.02 < bad_b: body, src = body2, "layout"
    else:
        tl, body = body_of(tl_, hl, k)
    picked[src] += 1
    desc = textfix.fix(clean.clean('\n'.join(body)))
    desc = re.sub(r"\n{2,}", "\n", desc).strip()
    if name in ENDINGS: desc = re.sub(ENDINGS[name][0], ENDINGS[name][1], desc)
    desc = tidy(desc)
    m = re.match(r"(Wondrous Item|Armor|Weapon|Potion|Ring|Rod|Scroll|Staff|Wand)\s*(\(([^)]*)\))?\s*,\s*(.*)$", tl, re.I)
    itype, sub, rest = (m.group(1).title(), m.group(3), m.group(4)) if m else ("Wondrous Item", None, tl)
    rest = rest.lstrip("‘'\" ")
    rar = re.match(r"(Rarity Vari\w*|Varies|Common|Uncommon|Very Rare|Rare|Legendary|Artifact)", rest, re.I)
    rarity = "Varies" if (not rar or rar.group(1).lower().startswith(("rarity", "vari"))) else rar.group(1).title()
    if re.search(r"\(\+1\).*\(\+?2\)|or Very Rare|, or ", rest.split("(Requires")[0]): rarity = "Varies"
    att = re.search(r"Requires Attunement(?:\s*(?:by|with)\s*([^)]*))?", rest, re.I)
    charges = re.search(r"has (\d+|\w+) charges", desc)
    flat = desc.replace('\n', ' ')
    bonus = re.search(r"\+(\d)\s+bonus to (?:attack (?:rolls )?and damage rolls|Armor Class|AC)", flat)
    acb = re.search(r"\+(\d)\s+bonus to (?:Armor Class|AC)", flat)
    saveb = re.search(r"\+(\d)\s+bonus to (?:Armor Class and )?saving throws", flat)
    atkb = re.search(r"\+(\d)\s+bonus to attack (?:rolls )?and damage rolls", flat)
    sents = re.split(r"(?<=[.!?])\s", desc.replace('\n', ' '))
    items.append(dict(id=slug(name), name=name, type=itype, subtype=(sub or "").strip() or None, rarity=rarity,
        attunement=bool(att), attunementBy=(att.group(1).strip(" .") if att and att.group(1) else None),
        charges=charges.group(1) if charges else None, bonus=int(bonus.group(1)) if bonus else None,
        acBonus=int(acb.group(1)) if acb and itype not in ("Armor",) else None, saveBonus=int(saveb.group(1)) if saveb else None,
        attackBonus=int(atkb.group(1)) if atkb else None, variable=bool(re.search(r"\+1, \+2, or \+3", name)),
        summary=" ".join(sents[:2])[:300], description=desc, source="DMG 2024"))
# Potions of Healing are one entry with a table in the DMG; split into the four potions
for it in list(items):
    if 'healing' in it['name'].lower() and it['type'] == 'Potion' and 'depends on the potion' in it['description'].replace('\n', ' '):
        items.remove(it)
        for nm, dice, rar, cost in [("Potion of Healing", "2d4+2", "Common", 50), ("Potion of Greater Healing", "4d4+4", "Uncommon", 100), ("Potion of Superior Healing", "8d4+8", "Rare", 1000), ("Potion of Supreme Healing", "10d4+20", "Very Rare", 10000)]:
            items.append(dict(id=slug(nm), name=nm, type="Potion", subtype=None, rarity=rar, attunement=False, attunementBy=None, charges=None, bonus=None, healDice=dice,
                summary=f"You regain {dice} Hit Points when you drink this potion.", description=f"You regain {dice} Hit Points when you drink this potion. Whatever its potency, the potion's red liquid glimmers when agitated.", source="DMG 2024"))
items.sort(key=lambda i: i['name'])
seen = {}
for it in items:
    if it['id'] in seen: it['id'] += '-2'
    seen[it['id']] = 1
json.dump(items, open('../../data/magic-items.json', 'w'), indent=0, ensure_ascii=False)
import collections
print("descriptions from", picked); print(len(items), collections.Counter(i['rarity'] for i in items), collections.Counter(i['type'] for i in items))
print(sum(1 for i in items if len(i['description']) < 60), [i['name'] for i in items if len(i['description']) < 60][:10])
