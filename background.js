/* Shows the number of replacements made on the current tab as a badge. */
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!msg || msg.type !== 'ptr-count' || !sender.tab) return;
  const text = msg.count > 0 ? (msg.count > 999 ? '999+' : String(msg.count)) : '';
  chrome.action.setBadgeText({ tabId: sender.tab.id, text });
  chrome.action.setBadgeBackgroundColor({ tabId: sender.tab.id, color: '#2563eb' });
});

chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason === 'install') {
    const data = await chrome.storage.local.get(['rules', 'settings']);
    if (!data.settings) await chrome.storage.local.set({ settings: { enabled: true } });
    if (!data.rules) await chrome.storage.local.set({ rules: [] });
  }
});
