// Runs only in the extension’s isolated WhatsApp Web content script.
function whatsappPage() {
  const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();
  const groupKey = value => clean(String(value ?? '').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')).normalize('NFC').toLowerCase();
  const messageKey = value => clean(String(value ?? '').replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069*]/g, ''));
  // A collapsed line break could merge two vessels into a single enquiry.
  // Keep the line boundaries in addition to the full-message comparison.
  const lines = value => String(value).split(/\r\n?|\n/).map(messageKey).filter(Boolean);
  function matchesDraft(element, message) {
    const text = element.innerText || element.textContent;
    if (messageKey(text) !== messageKey(message)) return false;
    const actual = lines(text), expected = lines(message);
    return actual.length === expected.length && actual.every((line, i) => line === expected[i]);
  }
  const visible = element => {
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility === 'visible';
  };
  const centre = element => {
    if (!visible(element)) return null;
    const rect = element.getBoundingClientRect();
    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
    return { x, y, hit: document.elementFromPoint(x, y) };
  };
  const point = element => {
    const target = centre(element);
    return target && element.contains(target.hit) ? { x: target.x, y: target.y } : null;
  };
  const main = () => document.querySelector('#main') || document.querySelector('[role="main"]');
  const search = () => {
    const candidates = [...document.querySelectorAll('#side [role="textbox"][contenteditable="true"], #side input[aria-label]')]
      .filter(element => visible(element) && /^(?:search\b|$)/i.test(element.getAttribute('aria-label') || ''));
    return candidates.length === 1 ? candidates[0] : null;
  };
  const fieldText = element => element.value ?? element.innerText;
  const shown = selector => [...document.querySelectorAll(selector)].filter(visible);
  const recentCalls = /^view recent calls, or start a new one with up to 32 people\.?(?:\s*×)?$/;
  // Leave passive calling tips untouched. Polling and pre-send checks share this rule.
  function callingTip(dialog) {
    if (dialog.closest('#pane-side,[data-id],.message-in,.message-out,[contenteditable="true"]') ||
        dialog.querySelector('a,input,textarea,select,form,[contenteditable="true"],[role="textbox"],[role="link"]')) return false;
    const text = groupKey(dialog.innerText);
    if (!recentCalls.test(text) && !/^now you can make voice and video calls on whatsapp web\.?(?:\s*×)?$/.test(text)) return false;
    const controls = dialog.querySelectorAll('button,[role="button"]');
    if (!controls.length) return true;
    if (controls.length !== 1) return false;
    const [close] = controls;
    const label = groupKey(close.getAttribute('aria-label') || close.title || close.innerText);
    return label ? /^(close|dismiss|×)$/.test(label) :
      Boolean(close.querySelector('[data-icon="x"],[data-icon="wds-ic-x"]'));
  }
  // Only search uses direct focus under this tip. Never click through a
  // covering element or relax the hit tests for chat rows or Send.
  function canFocusSearch(element) {
    const hit = centre(element)?.hit;
    if (element.contains(hit)) return true;
    const tip = hit?.closest('[role="dialog"],[role="tooltip"]');
    return Boolean(tip && recentCalls.test(groupKey(tip.innerText)) && callingTip(tip));
  }
  function blocked() {
    if (!navigator.onLine || shown('dialog[open],[role="alertdialog"],[aria-modal="true"],[data-testid="media-editor"],[data-testid="media-preview"],[data-testid="attachment-preview"],[aria-label="Cancel reply"],[aria-label="Cancel edit"]').length) return true;
    const dialogs = shown('[role="dialog"]');
    if (dialogs.length && (dialogs.length !== 1 || !callingTip(dialogs[0]))) return true;
    return shown('#side [role="alert"],#side [role="status"],#side [data-testid*="alert"]').some(element =>
      /^(?:computer not connected|phone not connected|connecting\b|waiting for network|no internet connection|whatsapp is open in another window)/i.test(clean(element.innerText)));
  }
  // Only the isolated content script keeps these references. No query or chat
  // text is sent to the worker or stored on disk.
  function screen() {
    const element = search();
    if (!element || blocked()) return null;
    const menus = shown('[role="menu"]');
    let toggle;
    if (menus.length) {
      // Close only the exact open WhatsApp menu through its own toggle.
      const [menu] = menus;
      if (menus.length !== 1 || !menu.id || menu.querySelector('input,textarea,[contenteditable="true"]')) return null;
      const buttons = shown('#side header [aria-label="Menu"][aria-expanded="true"],#main header [aria-label="Menu"][aria-expanded="true"]')
        .filter(button => button.getAttribute('aria-controls') === menu.id && button.matches('button,[role="button"]'));
      if (buttons.length !== 1) return null;
      toggle = buttons[0];
    }
    const value = fieldText(element);
    // Never treat an unknown editable, in-chat search or contact field as disposable.
    if (clean(value) && !/^search(?: or start a new chat| chats)?$/i.test(clean(element.getAttribute('aria-label')))) return null;
    return { element, value, toggle, menu: menus[0] };
  }
  function sameScreen(first, next) {
    return Boolean(first && next && first.element === next.element && first.value === next.value &&
      first.toggle === next.toggle && first.menu === next.menu);
  }
  function prepareScreen(expected) {
    if (!sameScreen(expected, screen())) return false;
    if (expected.toggle) {
      expected.toggle.click();
      if (!sameScreen({ ...expected, toggle: undefined, menu: undefined }, screen())) return false;
    }
    const { element, value } = expected;
    if (!clean(value)) return true;
    return Boolean(canFocusSearch(element) && clearField(element, value, search));
  }
  // Recheck ownership and delete synchronously. A later Backspace could land
  // in a different field if focus moves between browser commands.
  function clearField(element, value, locate) {
    if (blocked() || shown('[role="menu"]').length || !selectText(element) || locate() !== element ||
        fieldText(element) !== value || document.activeElement !== element) return false;
    return document.execCommand('delete') && !clean(fieldText(element));
  }
  function composer(group) {
    const expected = groupKey('Type a message to group ' + group);
    const candidates = [...main()?.querySelectorAll('[contenteditable="true"][aria-label]') ?? []]
      .filter(element => groupKey(element.getAttribute('aria-label')) === expected && visible(element));
    return candidates.length === 1 ? candidates[0] : null;
  }
  function plainComposer(element) {
    const controls = element.closest('footer') || element.parentElement;
    return controls && ![...controls.querySelectorAll(
      '[data-testid="quoted-message"],[data-testid="quoted-message-preview"],[data-testid="compose-quoted-message"],[data-testid="edit-message-preview"],[aria-label="Cancel reply"],[aria-label="Cancel edit"]'
    )].some(visible);
  }
  function groupRows(name) {
    const pane = document.querySelector('#pane-side') || document.querySelector('#side');
    if (!pane) return [];
    const expected = groupKey(name);
    const rows = [...pane.querySelectorAll('span[title], div[title], [dir="auto"]')]
      .filter(element => groupKey(element.getAttribute('title') || element.textContent) === expected &&
        !element.closest('[role="textbox"],[role="search"],[contenteditable="true"]') && visible(element))
      .map(element => element.closest('[role="row"],[role="listitem"],[data-testid="cell-frame-container"],[role="gridcell"][tabindex]'))
      .filter(row => row && pane.contains(row) && visible(row));
    return [...new Set(rows)].filter(row => !rows.some(other => other !== row && other.contains(row)));
  }
  // A resend can have the same text as an earlier send. Snapshot row identities
  // just before the click, including pending messages that may get a tick later.
  let beforeClick;
  function messageRows() {
    const rows = main().querySelectorAll('[data-testid="msg-container"], .message-out, [data-id^="true_"]');
    return [...new Set([...rows].map(row => row.closest('[data-id^="true_"]') || row.closest('.message-out') || row))];
  }
  // Some versions put the identifier on the wrapper of the labelled bubble.
  const messageId = row => row.closest('[data-id]')?.dataset.id;
  const quoted = '[data-testid="quoted-message"], [data-testid="quoted-msg"]';
  // Long batches can have a tick while their last lines are hidden. Expand
  // only the new outgoing bubble, once. A preview never counts as a receipt.
  function expandReceipt(row, button, expected) {
    if (beforeClick.expanded || !button.matches('[role="button"]') || clean(button.innerText) !== 'Read more' ||
        button.closest(quoted + ',a,[aria-disabled="true"]') || button.querySelector('a,button,[role="button"]') ||
        blocked() || shown('[role="menu"]').length || !point(button)) return;
    const body = button.previousElementSibling;
    if (!body?.matches('.selectable-text') || !visible(body)) return;
    const preview = messageKey(body.innerText);
    if (!preview.endsWith('…') || preview.length < 2 || preview.length > expected.length ||
        !expected.startsWith(preview.slice(0, -1))) return;
    beforeClick.expanded = messageId(row) || row;
    button.click();
  }
  function bodies(row) {
    const nodes = row.querySelectorAll('[data-testid="msg-text"], .selectable-text, [data-pre-plain-text]');
    if (nodes.length) return [...nodes].filter(node => !node.closest(quoted)).map(node => messageKey(node.innerText));
    const line = messageKey(row.innerText);
    return [line, line.replace(/\s+\d{1,2}:\d{2}(?:\s*[ap]m)?$/i, '')];
  }
  function outgoing(row) {
    if (!visible(row) || row.closest(quoted)) return false;
    return row.matches('.message-out,[data-id^="true_"]') || [...row.querySelectorAll('[aria-label]')].some(
      node => !node.closest(quoted) && /^(you|你|您):?$/i.test(clean(node.getAttribute('aria-label'))));
  }
  function hasTick(row) {
    const icons = '[data-icon="msg-check"],[data-icon="msg-dblcheck"],[data-icon="msg-dblcheck-ack"],[data-icon="wds-ic-read"],[data-testid="msg-check"],[aria-label="wds-ic-read"]';
    return [...row.querySelectorAll(icons + ',[aria-label]')].some(node =>
      !node.closest(quoted + ',[hidden],[aria-hidden="true"] [aria-label]') &&
      (node.matches(icons) || /^(?:\d{1,2}:\d{2}\s*(?:[ap]m)?\s*)?(sent|delivered|read|已发送|已傳送|已送达|已送達|已读|已讀)$/i.test(clean(node.getAttribute('aria-label')))));
  }
  function exactRow(id) {
    const candidates = messageRows().filter(row => messageId(row) === id && outgoing(row));
    return candidates.length === 1 ? candidates[0] : null;
  }
  // Read only. After a disconnect never infer identity from text or position.
  function checkReceipt(group, id) {
    if (!id || !composer(group)) return null;
    const row = exactRow(id);
    if (!row || row.querySelector('[data-testid="caption-read-more-button"]')) return null;
    const failed = [...row.querySelectorAll('[data-icon="msg-error"],[data-testid="msg-error"],[aria-label="Failed to send"]')]
      .some(icon => !icon.closest(quoted));
    return { tick: hasTick(row), failed, bodies: bodies(row) };
  }
  function acknowledged(group, message) {
    if (!beforeClick || !composer(group)) return false;
    const rows = messageRows();
    const row = beforeClick.pinned ? exactRow(beforeClick.pinned) : rows.reverse().find(outgoing);
    if (!row) return false;
    const id = messageId(row);
    if (beforeClick.nodes.has(row) || (id ? beforeClick.ids.has(id) : rows.length <= beforeClick.count)) return false;
    if (beforeClick.expanded && beforeClick.expanded !== (id || row)) return false;
    const expected = messageKey(message);
    const more = row.querySelectorAll('[data-testid="caption-read-more-button"]');
    if (more.length) {
      if (more.length === 1) expandReceipt(row, more[0], expected);
      return false;
    }
    if (!bodies(row).includes(expected)) return false;
    if (hasTick(row)) return true;
    if (id && id.startsWith('true_') && id.length <= 512 && exactRow(id) === row) {
      beforeClick.pinned = id;
      return { id, expected };
    }
    return false;
  }
  function selectText(element) {
    element.focus();
    if (document.activeElement !== element) return false;
    if (element instanceof HTMLInputElement) element.select();
    else {
      const range = document.createRange();
      range.selectNodeContents(element);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    }
    return true;
  }
  return {
    screen, sameScreen, prepareScreen,
    matchingDraft: (name, message) => {
      const element = composer(name);
      return Boolean(element && messageKey(element.innerText || element.textContent) === messageKey(message));
    },
    groupOpen: name => Boolean(composer(name)),
    acknowledged, checkReceipt,
    clearReceipt: () => { beforeClick = undefined; },
    startSearch: name => {
      const current = screen();
      return Boolean(current && !current.menu && !clean(current.value) && canFocusSearch(current.element) &&
        selectText(current.element) && sameScreen(current, screen()) && document.execCommand('insertText', false, name));
    },
    clearSearch: group => {
      const element = search();
      return Boolean(element && fieldText(element) === group && clearField(element, group, search));
    },
    openGroup: (name, select = false) => {
      if (blocked() || shown('[role="menu"]').length) return null;
      const element = search();
      if (!element) return null;
      if (groupKey(element.innerText || element.value) !== groupKey(name)) return 'changed';
      const rows = groupRows(name);
      if (rows.length > 1) return 'duplicate';
      if (!rows.length) return null;
      rows[0].scrollIntoView({ block: 'nearest' });
      const target = point(rows[0]);
      if (!target) return null;
      if (select) {
        // Open the verified row itself. A reflow cannot redirect a coordinate click.
        const hit = document.elementFromPoint(target.x, target.y);
        if (!rows[0].contains(hit)) return null;
        hit.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, buttons: 1 }));
        hit.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
        if (hit.isConnected && rows[0].contains(hit) && groupRows(name)[0] === rows[0]) hit.click();
      }
      return true;
    },
    focusEmptyComposer: name => {
      const element = composer(name);
      return Boolean(element && !blocked() && !shown('[role="menu"]').length && plainComposer(element) &&
        !clean(element.innerText || element.textContent) && selectText(element));
    },
    stage: (name, message) => {
      const element = composer(name);
      if (!element || blocked() || shown('[role="menu"]').length || !plainComposer(element) ||
          document.activeElement !== element || clean(fieldText(element))) return false;
      if (!/[\r\n]/.test(message)) return document.execCommand('insertText', false, message);
      // WhatsApp's rich editor can drop line breaks on insertText. Give its
      // paste handler plain text without reading or changing the clipboard.
      // Never insert twice. Only the rendered, verified draft can be reserved.
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', message);
      element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
      return true;
    },
    clearOwnDraft: (name, message) => {
      const element = composer(name);
      const locate = () => composer(name) === element && plainComposer(element) ? element : null;
      if (!element || !locate() || blocked() || shown('[role="menu"]').length) return false;
      // A failed paste may have inserted nothing. Never touch partial or foreign text.
      return !clean(fieldText(element)) || (fieldText(element) === message && clearField(element, message, locate));
    },
    submission: (name, message, deadline) => {
      const element = composer(name);
      if (!element || blocked() || shown('[role="menu"]').length || !plainComposer(element) || !matchesDraft(element, message)) return null;
      const rect = element.getBoundingClientRect();
      const controls = element.closest('footer') || main();
      const buttons = [...controls.querySelectorAll('button[aria-label="Send"],[role="button"][aria-label="Send"],[data-testid="compose-btn-send"],[data-icon="wds-ic-send-filled"],[data-icon="send"]')]
        .map(icon => icon.closest('button,[role="button"]') || icon.closest('[data-testid="compose-btn-send"]'))
        .filter(button => button && !button.closest('button:disabled,[aria-disabled="true"]') && visible(button));
      const targets = [...new Set(buttons)].filter(button => {
        const bounds = button.getBoundingClientRect();
        return bounds.bottom >= rect.top - 20 && bounds.top <= rect.bottom + 40 && bounds.left >= rect.right - 180;
      });
      if (targets.length !== 1 || !point(targets[0])) return null;
      if (deadline !== undefined) {
        const rows = messageRows();
        beforeClick = { nodes: new WeakSet(rows), ids: new Set(rows.map(messageId).filter(Boolean)), count: rows.length };
        if (!Number.isFinite(deadline) || Date.now() >= deadline) return null;
        targets[0].click();
      }
      return true;
    },
  };
}
