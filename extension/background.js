const api = globalThis.browser ?? chrome;
const PAGE = "index.html";
const REPLY_TIMEOUT_MS = 1000;
const OPENING_WINDOW_MS = 5000;

// A tab created moments ago, whose page may not be listening yet.
let opening = null;

// Focus the finder if it's already open instead of opening another tab. Open
// finder pages report their own tab (see app.js), so no "tabs" permission is
// needed to find it.
api.action.onClicked.addListener(async () => {
  const tab = (await askOpenFinder()) ??
    (opening && Date.now() - opening.at < OPENING_WINDOW_MS ? opening.tab : null);
  if (tab) {
    try {
      await api.tabs.update(tab.id, { active: true });
      await api.windows.update(tab.windowId, { focused: true });
      return;
    } catch (e) {
      // The tab or window went away; open a fresh one.
    }
  }
  try {
    opening = { tab: await api.tabs.create({ url: api.runtime.getURL(PAGE) }), at: Date.now() };
  } catch (e) {
    console.error("Could not open the finder:", e);
  }
});

async function askOpenFinder() {
  try {
    const reply = await Promise.race([
      api.runtime.sendMessage({ type: "finder:locate" }),
      new Promise((resolve) => setTimeout(resolve, REPLY_TIMEOUT_MS, null)),
    ]);
    return reply?.tabId === undefined ? null : { id: reply.tabId, windowId: reply.windowId };
  } catch {
    return null; // no finder page is open ("Receiving end does not exist")
  }
}
