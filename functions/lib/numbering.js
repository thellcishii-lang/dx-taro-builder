// 画像・PDF一覧の番号付け。フォルダは作ると自動で A、B、C… と記号が付き、
// 中の画像・PDFには 1 から順に数字が付いて「A-1」「A-2」と呼べる。
// フォルダに入っていない（未分類）ものは、ただの数字「1」「2」。
// 番号は一覧（サイト用／店舗用、画像／PDF）ごとに別々に数える。
// ユーザーが画面で見た番号をそのままAIに言える（「A-1の写真を使って」）ための仕組みで、
// 一覧APIが label（A-1 / 3）・number・folderCode を返す。
// フォルダ記号は作成時に保存する（code）。名前を変えても記号は変わらない。
// 画像を上書き編集すると枝番が付く: A-5 → A-5-1 → A-5-2（editBranch に回数を保存）。
// 新しい画像として保存したものは新しい番号になる。
// 記号が無い既存フォルダは、作られた順に空いている記号を割り当てて返す。

// 0→A, 25→Z, 26→AA, 27→AB …（表計算の列名と同じ）
function folderCodeForIndex(index) {
  let n = index;
  let code = "";
  do {
    code = String.fromCharCode(65 + (n % 26)) + code;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return code;
}

function isFolderCode(v) {
  return typeof v === "string" && /^[A-Z]+$/.test(v);
}

// 次に付ける記号。使われている記号の次のもの（削除された記号は再利用しない。
// Aを消して新しく作っても、古いA-1と混ざらないようにするため）。
function nextFolderCode(usedCodes) {
  let max = -1;
  for (const code of usedCodes || []) {
    if (!isFolderCode(code)) continue;
    let n = 0;
    for (const ch of code) n = n * 26 + (ch.charCodeAt(0) - 64);
    if (n - 1 > max) max = n - 1;
  }
  return folderCodeForIndex(max + 1);
}

function compareCodes(a, b) {
  const x = a || "", y = b || "";
  return x.length - y.length || x.localeCompare(y);
}

function byCreated(a, b) {
  return String(a.createdAt || "").localeCompare(String(b.createdAt || ""))
    || String(a.id || "").localeCompare(String(b.id || ""));
}

// フォルダ一覧に実効記号（code）を付ける。保存済み code があればそれを使い、
// 無いものは一覧（scope）ごとに作られた順へ、空いている記号を割り当てる。
// 同じ scope で code が重なっていたら、後のものに空き記号を振り直す。
function assignFolderCodes(folders) {
  const list = (folders || []).map((f) => ({ ...f }));
  const scopes = [...new Set(list.map((f) => f.scope || "site"))];
  for (const scope of scopes) {
    const inScope = list.filter((f) => (f.scope || "site") === scope).sort(byCreated);
    const used = new Set();
    for (const f of inScope) {
      if (isFolderCode(f.code) && !used.has(f.code)) used.add(f.code);
      else f.code = null;
    }
    for (const f of inScope) {
      if (!f.code) {
        // 既存フォルダへの割り当ては空きを埋める（A、Bと順に並ぶように）
        let i = 0;
        while (used.has(folderCodeForIndex(i))) i++;
        f.code = folderCodeForIndex(i);
        used.add(f.code);
      }
    }
  }
  return list;
}

// アイテム（画像・PDF）に number / folderCode / label を付ける。
// 番号は scope × フォルダ（未分類は folderId なし）ごとに、古い順に 1 から。
// 並び順も番号順にそろえる（未分類の数字 → A-1… → B-1…）。
function assignLabels(items, folders) {
  const coded = assignFolderCodes(folders);
  const folderById = new Map(coded.map((f) => [f.id, f]));
  const groups = new Map();
  const list = (items || []).map((item) => ({ ...item }));
  for (const item of list) {
    const folder = item.folderId ? folderById.get(item.folderId) : null;
    // 消えたフォルダ・別一覧のフォルダを指していたら未分類として数える
    const valid = folder && (folder.scope || "site") === (item.scope || "site") ? folder : null;
    item.folderCode = valid ? valid.code : null;
    const key = `${item.scope || "site"}|${valid ? valid.id : ""}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  for (const group of groups.values()) {
    group.sort(byCreated);
    group.forEach((item, i) => {
      item.number = i + 1;
      const branch = Number.isInteger(item.editBranch) && item.editBranch > 0 ? item.editBranch : 0;
      item.editBranch = branch;
      const base = item.folderCode ? `${item.folderCode}-${item.number}` : String(item.number);
      item.label = branch ? `${base}-${branch}` : base;
    });
  }
  list.sort((a, b) =>
    String(a.scope || "site").localeCompare(String(b.scope || "site"))
    || compareCodes(a.folderCode, b.folderCode)
    || a.number - b.number);
  coded.sort((a, b) =>
    String(a.scope || "site").localeCompare(String(b.scope || "site"))
    || compareCodes(a.code, b.code));
  return { items: list, folders: coded };
}

module.exports = { folderCodeForIndex, isFolderCode, nextFolderCode, compareCodes, assignFolderCodes, assignLabels };
