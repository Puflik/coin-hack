// Переходы по ссылкам внутри старого SPA на уже перенесённые экраны.
function openNextPage() {
  const path = location.hash.split("?")[0];
  if (["#/wallet", "#/wallet/send", "#/wallet/receive", "#/wallet/scan"].includes(path)) location.replace(location.hash.slice(1));
  if (path === "#/activity") location.replace("/wallet/history");
  if (path.startsWith("#/activity/")) location.replace("/wallet/history/" + path.slice(11));
  if (["#/events", "#/catalog", "#/catalog/cart", "#/orders", "#/qr"].includes(path)) location.replace(path.slice(1));
  if (path.startsWith("#/managed-events/")) location.replace(path.replace("#/managed-events/", "/events/"));
  if (path.startsWith("#/catalog/product/")) location.replace(path.replace("#/catalog/product/", "/catalog/"));
  if (/^#\/orders\/[a-f0-9-]{36}$/i.test(path)) location.replace(path.slice(1));
  if (["#/profile", "#/support", "#/about", "#/inbox"].includes(path)) location.replace(location.hash.slice(1));
  if (path === "#/") location.replace("/");
  if (path === "#/join" || path === "#/login") location.replace(path.slice(1));
}
window.addEventListener("hashchange", openNextPage);
openNextPage();
