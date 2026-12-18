# Page Text Replacer (Chrome Extension, Manifest V3)

Find and replace text or HTML on any web page. Rules are saved and applied automatically every time a matching page loads, including content that loads later (single-page apps, infinite scroll).

## Install

1. Unzip this folder.
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode** (top right).
4. Select **Load unpacked** and choose the `page-replacer` folder.
5. Pin the extension from the puzzle-piece menu.

## Use

- **Popup (toolbar icon):** quick-add a rule for this site, this page, or all sites; toggle rules active on the current page; pause everything with the master switch.
- **Manage all rules (options page):** full editor with live preview, duplicate, delete, and JSON import/export.

## Rule options

| Option | Description |
|---|---|
| Run on URLs | Empty = all sites. `example.com` = URL contains text. `*://*.example.com/*` = wildcard. `/^https:\/\/app\./` = regex. Multiple patterns allowed (comma or new line). |
| Replace in | **Display only** (recommended for masking names): changes what is shown — text, tab title, dropdown options, input and search-box values, link URLs on hover, tooltips and placeholders — while typing, searching, form submits and link clicks keep using the real values. **Change page HTML**: really rewrites link URLs and attributes (links go to the new address); the replacement may contain tags. |
| CSS selector | HTML mode only, optional. Limits changes to matching elements; empty means the whole page. |
| Two-way | Display mode, non-regex rules. Text you type or paste as the replacement (e.g. `acme-ess`) is converted to the original (`test-ess`) in the field's real value, so search boxes and chatbots receive the original while the screen keeps showing the replacement. |
| Regex | Enables regular expressions; use `$1`, `$2`, `$&` in the replacement. |
| Match case / Whole word | Standard find options. |

## Notes

- Rules are stored in `chrome.storage.local` on this browser profile. Use Export/Import to move them between machines.
- Changes apply to open tabs immediately; reload a page to undo replacements already made.
- Input fields and search boxes are masked with a click-through overlay drawn over the field; the field's real value is never changed, so React/Angular comboboxes, search and forms keep working with the real data.
- All edits are made in place, so page JavaScript, event listeners, frameworks (React, Angular, Vue) and links keep working:
  - Text is changed through the existing text nodes.
  - Attributes such as `href` and `src` are updated on the existing elements.
  - Inline handlers (`onclick` and similar), `<script>` and `<style>` are never modified.
  - Markup is re-parsed only when a Find pattern spans tags (contains `<` or `>`), and only on the smallest element containing the match.
- If a site ever misbehaves, use **Pause on this site** in the popup.
- The badge on the icon shows how many replacements were made on the current tab.

## Files

| File | Purpose |
|---|---|
| `manifest.json` | Extension definition |
| `common.js` | Shared matching, regex and storage helpers |
| `content.js` | Applies rules to pages and watches for new content |
| `background.js` | Updates the toolbar badge |
| `popup.html/js` | Toolbar popup |
| `options.html/js` | Rule manager |
| `styles.css` | Shared styling (light and dark mode) |
