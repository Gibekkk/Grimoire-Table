# Full-text index of the rulebook PDFs in docs/ for the AI assistant's book search.
# Writes data/books/index.json (the list) and data/books/<id>.json (page texts).
# data/books/ is gitignored like the PDFs themselves: the books' text stays on this
# machine and is not published with the site. The app uses it when it's present.
#
#   cd scripts/rules-build && python3 build_books.py            # all books
#   python3 build_books.py phb                                  # just one
# Needs: poppler-utils (pdftotext), python3.
import json, os, re, subprocess, sys, concurrent.futures as cf
import bbox_cols

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT = os.path.join(ROOT, "data", "books")
BOOKS = [
    ("phb", "Player's Handbook (2024)", "PHB", "Players Handbook (2024).pdf"),
    ("dmg", "Dungeon Master's Guide (2024)", "DMG", "Dungeon Master's Guide (2024).pdf"),
    ("mm", "Monster Manual (2025)", "MM", "Monster Manual (2025).pdf"),
    ("xge", "Xanathar's Guide to Everything", "XGE", "Xanathar_s Guide to Everything.pdf"),
    ("tce", "Tasha's Cauldron of Everything", "TCE", "Tasha_s Cauldron of Everything.pdf"),
]

def pages_of(pdf):
    out = subprocess.run(["pdfinfo", pdf], capture_output=True, text=True).stdout
    return int(re.search(r"Pages:\s+(\d+)", out).group(1))

def clean(t):
    t = t.split("\n", 2)[-1] if t.startswith("\n@@PAGE") else t
    t = t.replace("\n@@COL\n", "\n\n")
    t = re.sub(r"(\w)-\n(\w)", r"\1\2", t)          # words split over lines
    t = re.sub(r"[ \t]+", " ", t)
    t = re.sub(r"\n{3,}", "\n\n", t)
    return t.strip()

def build(book):
    bid, title, short, file = book
    pdf = os.path.join(ROOT, "docs", file)
    if not os.path.exists(pdf):
        print(f"skip {bid}: {file} not found"); return None
    n = pages_of(pdf)
    with cf.ThreadPoolExecutor(8) as ex:
        texts = list(ex.map(lambda p: clean(bbox_cols.page_text(pdf, p)), range(1, n + 1)))
    pages = [{"p": i + 1, "text": t} for i, t in enumerate(texts) if len(t) > 40]
    with open(os.path.join(OUT, f"{bid}.json"), "w") as f:
        json.dump({"id": bid, "title": title, "short": short, "pages": pages}, f, ensure_ascii=False, separators=(",", ":"))
    chars = sum(len(p["text"]) for p in pages)
    print(f"{bid}: {len(pages)}/{n} pages, {chars // 1000}k chars")
    return {"id": bid, "title": title, "short": short, "file": f"{bid}.json", "pages": len(pages)}

if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    want = set(sys.argv[1:])
    idx_path = os.path.join(OUT, "index.json")
    index = {b["id"]: b for b in json.load(open(idx_path))["books"]} if os.path.exists(idx_path) else {}
    for b in BOOKS:
        if want and b[0] not in want: continue
        r = build(b)
        if r: index[r["id"]] = r
    order = [b[0] for b in BOOKS]
    json.dump({"books": sorted(index.values(), key=lambda b: order.index(b["id"]) if b["id"] in order else 99)}, open(idx_path, "w"), indent=1)
