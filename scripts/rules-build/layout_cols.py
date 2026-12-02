# Two-column text from `pdftotext -layout` output: each page's right column is found
# where many lines start a new run of text after a wide gap, and the page is rewritten
# as its left column, then its right column. Keeps the words of each line in reading
# order, which the bounding-box reader (bbox_cols.py) gets wrong around drop caps,
# opening quotes and pictures.
#   python3 layout_cols.py txt/dmg-full.txt FIRST LAST out.txt
import re, sys, collections
src, first, last, out = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
pages = open(src).read().split('\f')

def split_page(page):
    lines = page.split('\n')
    # candidate column starts: a character after 3+ spaces, in the middle of the page
    starts = collections.Counter()
    for l in lines:
        for m in re.finditer(r"(?<=   )\S", l):
            if 35 <= m.start() <= 90: starts[m.start()] += 1
    if not starts: return lines, []
    # the right column's left edge wobbles by a character or two: take the best 5-wide window
    best = max(range(35, 91), key=lambda x: sum(starts[x + d] for d in range(5)))
    edge = best - 1
    left, right = [], []
    for l in lines:
        # split where the right column begins: the last 2+ space gap at or before the edge
        cut = None
        for m in re.finditer(r" {2,}(?=\S)", l):
            if m.end() >= edge - 3 and m.end() <= edge + 8: cut = m.end(); break
        if cut is None:
            if len(l) > edge and l[:edge].strip() == "": cut = 0      # only the right column
            elif len(l.rstrip()) <= edge + 8: cut = len(l)           # only the left column
            else: cut = len(l)                                        # one wide line (a table)
        left.append(l[:cut].rstrip()); right.append(l[cut:].strip())
    return [l.strip() for l in left], right

with open(out, 'w') as f:
    for p in range(first, last + 1):
        L, R = split_page(pages[p - 1])
        f.write(f"\n@@PAGE {p}\n" + "\n".join(L) + "\n@@COL\n" + "\n".join(R))
print("wrote", out)
