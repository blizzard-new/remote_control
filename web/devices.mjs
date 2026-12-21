const legacyStorage = "rc-paired-devices-v1";
export async function devices(token, action = "list", item = {}) {
  if (window.PhoneDevices)
    return JSON.parse(window.PhoneDevices.update(action, JSON.stringify(item)));
  if (token) {
    const response = await fetch("/api/paired", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Host-Token": token },
      body: JSON.stringify({ action, item }),
    });
    if (!response.ok && response.status !== 404 && response.status !== 405)
      throw Error("無法儲存配對裝置。");
    if (response.ok) return response.json();
  }
  if (action === "self") return null;
  let list = JSON.parse(localStorage.getItem(legacyStorage) || "[]");
  if (action === "identify" || action === "console") {
    const index = list.findIndex(
      (p) =>
        p.listen === item.listen &&
        p.dial === item.dial &&
        p.address === item.address,
    );
    if (index < 0) throw Error("找不到配對紀錄。");
    if (action === "console") {
      if (list[index].platform !== "Windows") throw Error("找不到 Windows 配對紀錄。");
      list[index].console = item.console;
    } else {
      list[index] = { ...list[index], name: item.name, platform: item.platform };
      if (item.platform !== "Windows") delete list[index].console;
    }
    localStorage.setItem(legacyStorage, JSON.stringify(list));
  } else if (action === "save" || action === "forget") {
    const old = list.find(p => p.listen === item.listen);
    list = list.filter((p) => p.listen !== item.listen);
    if (action === "save") {
      if (list.length >= 16) throw Error("請先解除舊裝置的配對。");
      const copy = { ...item };
      delete copy.console;
      if (item.platform === "Windows" && old?.dial === item.dial && old.address === item.address && old.console)
        copy.console = old.console;
      list.push(copy);
    }
    localStorage.setItem(legacyStorage, JSON.stringify(list));
  }
  return list;
}
