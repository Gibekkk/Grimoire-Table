# Finds every magic item heading in the DMG text by its "Type, Rarity (Requires
# Attunement)" line. The scan is read two ways, and each gets something wrong:
#   txt/dmg-items.txt         (bbox_cols.py) reliable columns, but words inside a line
#                             can come out of order around drop caps, quotes and pictures
#   txt/dmg-items-layout.txt  (layout_cols.py) words in order, but pages with
#                             full-width tables mix the columns
# Both are searched (after the repairs below) and written out as
#   items_hits.json / txt/dmg-items-fixed.txt and
#   items_hits_layout.json / txt/dmg-items-layout-fixed.txt;
# items_final.py builds each item from both and keeps the cleaner description.
import re, json

TYPES = r"(Wondrous Item|Armor|Weapon|Potion|Ring|Rod|Scroll|Staff|Wand)"
# "Weapon (Mace). Rare": the scan sometimes reads the comma as a period
TYPE = re.compile(TYPES + r"\s*(\([^)]*\))?\s*[,.]\s*[‘'\x22]?\s*(Common|Uncommon|Rare|Very Rare|Legendary|Artifact|Varies|Rarity Vari\w*)(.*)$", re.I)
START = re.compile(r"^\s*" + TYPES + r"\s*[(,.]", re.I)
# A table row or range ("51-60", "1d100") between a heading and its type line,
NOT_NAME = re.compile(r"[\d\s\-–]+|\d*d\d+|[a-z].*")  # (a line starting in lowercase is text)

def load(path):
    # The scan puts a stray quote, bar or brace before some lines ("‘Armor (Shield), ...",
    # "| This rod has ..."), which hid those headings
    return [re.sub(r"^\s*[|‘'`{]+\s*(?=[A-Z])", "", l) for l in open(path).read().split('\n')]

def finder(lines):
    def find(seq, start=0):
        """Index of the first line where the stripped lines `seq` appear in a row (blank lines skipped)."""
        for i in range(start, len(lines)):
            j, k = i, 0
            while k < len(seq) and j < len(lines):
                s = lines[j].strip()
                if not s: j += 1; continue
                if s != seq[k]: break
                j += 1; k += 1
            if k == len(seq): return i
        raise SystemExit(f"items_raw: text to repair not found: {seq}")
    return find

def rod_of_lordly_might(lines):
    # Its first sentence sits above its type line, under a garbled heading
    find = finder(lines)
    r = find(["This rod has a flanged head, and it functions as a", "Rod, Legendary (Requires Attunement)"])
    nz = [i for i in range(r, r + 6) if lines[i].strip()][:2]
    lines[nz[0]], lines[nz[1]] = lines[nz[1]], lines[nz[0]]
    lines.insert(nz[0], "ROD OF LORDLY MIGHT")

def detect(lines):
    hits = []
    for i, l in enumerate(lines):
        if not START.match(l): continue
        joined, j = l.strip(), i
        # a long base-item list can wrap the type line before the rarity
        m = TYPE.match(joined)
        while (joined.count('(') > joined.count(')') or not m or re.search(r"\bVery$", joined)) and j < i + 6:
            j += 1
            if j < len(lines) and lines[j].strip() and not lines[j].startswith('@@'):
                joined += ' ' + lines[j].strip()
                m = TYPE.match(joined)
        if not m: continue
        # the item name is the nearest text line above (skipping page markers and table rows)
        name = None
        for j in range(i - 1, max(i - 6, -1), -1):
            s = re.sub(r"\s+", " ", lines[j]).strip()
            if s and not s.startswith('@@') and not NOT_NAME.fullmatch(s):
                name = s; break
        # "Type (x). Rarity" -> the comma form items_final.py parses
        hits.append(dict(i=i, name=name, typeline=re.sub(r"^" + TYPES + r"(\s*\([^)]*\))?\s*\.\s*", r"\1\2, ", joined, flags=re.I)))
    return hits

# --- Bounding-box text ---
lines = load('txt/dmg-items.txt')
find = finder(lines)
# The Apparatus of Kwalish lever table spilled into Armor of Invulnerability, with the
# Axe of the Dwarvish Lords picture caption after it
s = find(["Down"], find(["ARMOR OF INVULNERABILITY"]))
find(["The rear hatch closes and seals,"], s)
lines[s:find(["Metal Shell. You can take a Magic action to give"], s)] = [""]
rod_of_lordly_might(lines)
open('txt/dmg-items-fixed.txt', 'w').write('\n'.join(lines))
hits = detect(lines)
json.dump(hits, open('items_hits.json', 'w'), indent=1)

# --- Layout text ---
lines = load('txt/dmg-items-layout.txt')
rod_of_lordly_might(lines)
open('txt/dmg-items-layout-fixed.txt', 'w').write('\n'.join(lines))
lhits = detect(lines)
json.dump(lhits, open('items_hits_layout.json', 'w'), indent=1)
print(len(hits), "item headings,", len(lhits), "in the layout text")
