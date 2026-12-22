// Shared between the isolated content script and the fixed debugger expressions.
function whatsappPage() {
  const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();
  const groupKey = value => clean(String(value ?? '').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')).normalize('NFC').toLowerCase();
  const messageKey = value => clean(String(value ?? '').replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069*]/g, ''));
  const visible = element => {
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility === 'visible';
  };
  const point = element => {
    if (!visible(element)) return null;
    const rect = element.getBoundingClientRect();
    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
    const hit = document.elementFromPoint(x, y);
    return element.contains(hit) ? { x, y } : null;
  };
  const main = () => document.querySelector('#main') || document.querySelector('[role="main"]');
  const search = () => {
    const candidates = [...document.querySelectorAll('#side [role="textbox"][contenteditable="true"], #side input[aria-label]')]
      .filter(element => visible(element) && /^(?:search\b|$)/i.test(element.getAttribute('aria-label') || ''));
    return candidates.length === 1 ? candidates[0] : null;
  };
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
      .filter(element => visible(element) && !element.closest('[role="textbox"],[role="search"],[contenteditable="true"]') &&
        groupKey(element.getAttribute('title') || element.textContent) === expected)
      .map(element => element.closest('[role="row"],[role="listitem"],[data-testid="cell-frame-container"],[role="gridcell"][tabindex]'))
      .filter(row => row && pane.contains(row) && visible(row));
    return [...new Set(rows)].filter(row => !rows.some(other => other !== row && other.contains(row)));
  }
  function outgoing(group, message, requireTick = false) {
    if (!composer(group)) return [];
    const rows = [...main().querySelectorAll('[data-testid="msg-container"], .message-out, [data-id^="true_"]')];
    return rows.filter(row => {
      const labels = [...row.querySelectorAll('[aria-label]')].map(element => clean(element.getAttribute('aria-label')).toLowerCase());
      const owns = row.closest('.message-out,[data-id^="true_"]') || labels.some(label => /^(you|你|您):?$/.test(label));
      if (!visible(row) || !owns) return false;
      const acknowledged = labels.some(label => /^(?:\d{1,2}:\d{2}\s*(?:[ap]m)?\s*)?(sent|delivered|read|已发送|已傳送|已送达|已送達|已读|已讀)$/.test(label)) ||
        row.querySelector('[data-icon="msg-check"],[data-icon="msg-dblcheck"],[data-icon="msg-dblcheck-ack"],[data-icon="wds-ic-read"],[data-testid="msg-check"],[aria-label="wds-ic-read"]');
      if (requireTick && !acknowledged) return false;
      // A later amendment can remove the final grade. Never accept a prefix of the earlier message.
      const bodies = row.querySelectorAll('[data-testid="msg-text"], .selectable-text, [data-pre-plain-text]');
      const expected = messageKey(message);
      if (!bodies.length) {
        const line = messageKey(row.innerText);
        return line === expected || line.replace(/\s+\d{1,2}:\d{2}(?:\s*[ap]m)?$/i, '') === expected;
      }
      return [...bodies].some(body =>
        !body.closest('[data-testid="quoted-message"], [data-testid="quoted-msg"]') &&
        messageKey(body.innerText) === expected);
    });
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
    ready: () => { const element = search(); return Boolean(element && !clean(element.innerText || element.value)); },
    matchingOutgoing: (group, message) => outgoing(group, message).length > 0,
    groupOpen: name => Boolean(composer(name)),
    acknowledged: (group, message) => outgoing(group, message, true).length > 0,
    focusSearch: () => {
      const element = search();
      return Boolean(element && !clean(element.innerText || element.value) && selectText(element));
    },
    clearSearch: group => {
      const element = search();
      return Boolean(element && groupKey(element.innerText || element.value) === groupKey(group) && selectText(element));
    },
    openGroup: name => {
      const element = search();
      if (!element) return null;
      if (groupKey(element.innerText || element.value) !== groupKey(name)) return 'changed';
      const rows = groupRows(name);
      if (rows.length > 1) return 'duplicate';
      if (!rows.length) return null;
      rows[0].scrollIntoView({ block: 'nearest' });
      return point(rows[0]);
    },
    focusEmptyComposer: name => {
      const element = composer(name);
      return Boolean(element && plainComposer(element) && !clean(element.innerText || element.textContent) && selectText(element));
    },
    clearOwnDraft: (name, message) => {
      const element = composer(name);
      return Boolean(element && clean(element.innerText || element.textContent) === clean(message) && selectText(element));
    },
    submission: (name, message) => {
      const element = composer(name);
      if (!element || !plainComposer(element) || messageKey(element.innerText || element.textContent) !== messageKey(message) || outgoing(name, message).length) return null;
      const rect = element.getBoundingClientRect();
      const controls = element.closest('footer') || main();
      const buttons = [...controls.querySelectorAll('button[aria-label="Send"],[role="button"][aria-label="Send"],[data-testid="compose-btn-send"],[data-icon="wds-ic-send-filled"],[data-icon="send"]')]
        .map(icon => icon.closest('button,[role="button"]') || icon.closest('[data-testid="compose-btn-send"]'))
        .filter(button => button && !button.closest('button:disabled,[aria-disabled="true"]') && visible(button));
      const targets = [...new Set(buttons)].filter(button => {
        const bounds = button.getBoundingClientRect();
        return bounds.bottom >= rect.top - 20 && bounds.top <= rect.bottom + 40 && bounds.left >= rect.right - 180;
      });
      if (targets.length !== 1) return null;
      return point(targets[0]);
    },
  };
}
