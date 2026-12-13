// メニュー表（印刷用）の組み立て。商品一覧をカテゴリごとにまとめ、
// コンソールの「メニュー表を作る」とAI窓口（GET .../shop/menu-sheet）で共通に使う。
// 売り切れ・非表示（available: false）の商品は載せない。
function buildMenuSheet(siteName, items) {
  const visible = (Array.isArray(items) ? items : []).filter((i) => i && i.available !== false);
  const byCategory = new Map();
  for (const item of visible) {
    const category = typeof item.category === "string" && item.category.trim() ? item.category.trim() : "メニュー";
    if (!byCategory.has(category)) byCategory.set(category, []);
    byCategory.get(category).push({
      id: item.id,
      name: item.name || "",
      price: typeof item.price === "number" ? item.price : 0,
      imageUrl: item.imageUrl || "",
      category,
    });
  }
  const categories = [...byCategory.entries()].map(([category, list]) => ({ category, items: list }));
  return {
    siteName: siteName || "",
    title: `${siteName || ""} メニュー`.trim(),
    itemCount: visible.length,
    categories,
  };
}

module.exports = { buildMenuSheet };
