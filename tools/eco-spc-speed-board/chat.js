(() => {
  const panel = chrome.runtime.getURL('panel.html'),
    origin = new URL(panel).origin;
  const worker = chrome.runtime.getURL('background.js');
  const visible = (el) =>
    Boolean(el?.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
  const clean = (text) =>
    String(text ?? '')
      .replace(/[\u200e\u200f\u2066-\u2069]/g, '')
      .normalize('NFC')
      .trim();
  const msg = (text) => clean(text).replaceAll('*', '').replace(/\s+/g, ' ');
  const main = () => document.querySelector('#main') || document.querySelector('[role="main"]');
  let dock, toggle, baseline;
  function setBoard(expanded) {
    if (!dock?.isConnected) {
      if (!document.getElementById('pane-side')) return;
      toggle?.remove();
      dock = document.createElement('iframe');
      dock.id = 'eco-spc-dock';
      dock.title = 'ECO SPC Speed Board';
      dock.src = panel;
      toggle = document.createElement('button');
      toggle.id = 'eco-spc-open';
      toggle.type = 'button';
      toggle.textContent = '‹';
      toggle.setAttribute('aria-label', 'Open ECO SPC Speed Board');
      toggle.onclick = () => setBoard(true);
      document.body.append(dock, toggle);
    }
    dock.hidden = !expanded;
    toggle.hidden = expanded;
    document.body.classList.toggle('eco-spc-dock-open', expanded);
    dock.contentWindow?.postMessage({ type: 'eco-spc-visibility', expanded }, origin);
  }
  function ready() {
    if (!document.getElementById('pane-side')) return;
    observer.disconnect();
    setBoard(!dock?.hidden);
    // WhatsApp can rebuild its shell. Restore a removed panel without
    // opening another ECO tab, expanding a collapsed board or replaying actions.
    observer.observe(document.body, { childList: true });
  }
  const observer = new MutationObserver(() => {
    if (dock?.isConnected && toggle?.isConnected) return;
    if (!chrome.runtime?.id) return observer.disconnect();
    if (dock?.isConnected) {
      document.body.append(toggle);
      return;
    }
    if (!document.getElementById('pane-side')) {
      observer.observe(document.body, { childList: true, subtree: true });
      return;
    }
    ready();
  });
  observer.observe(document.body, { subtree: true, childList: true });
  ready();
  window.addEventListener('message', (event) => {
    if (event.origin !== origin || event.source !== dock?.contentWindow) return;
    if (event.data === 'eco-spc-close') setBoard(false);
    if (event.data?.type === 'eco-spc-warning' && ['', 'update', 'offline'].includes(event.data.level)) {
      const level = event.data.level;
      toggle.dataset.warning = level;
      toggle.textContent = level ? '!' : '‹';
      toggle.title =
        level === 'update'
          ? 'SPEED BOARD UPDATE REQUIRED'
          : level === 'offline'
            ? 'SPEED BOARD CHECK UNAVAILABLE'
            : '';
    }
  });

  function title() {
    const root = main();
    if (!root?.querySelector('header')) return '';
    const names = [
      ...new Set(
        [
          ...root.querySelectorAll(
            'header [data-testid="conversation-info-header-chat-title"], header span[dir="auto"][title]',
          ),
        ]
          .filter(visible)
          .map((el) => clean(el.title || el.textContent))
          .filter(Boolean),
      ),
    ];
    const boxes = [
      ...root.querySelectorAll('[contenteditable="true"][aria-label^="Type a message to "]'),
    ].filter(visible);
    if (boxes.length === 1) {
      const name = clean(boxes[0].getAttribute('aria-label')).replace(/^Type a message to (?:group )?/, '');
      return !names.length || names.includes(name) ? name : '';
    }
    return names.length === 1 ? names[0] : '';
  }
  function chatKind(name) {
    const labels = [
      ...(main()?.querySelectorAll(
        'footer [contenteditable="true"][aria-label], header [aria-label],header [title]',
      ) || []),
    ]
      .filter(visible)
      .map((el) => clean(el.getAttribute('aria-label') || el.title));
    if (
      labels.some(
        (l) => l === 'Type a message to group ' + name || /^(?:Group info|群組資訊|群组信息)$/i.test(l),
      )
    )
      return 'group';
    if (
      labels.some(
        (l) => l === 'Type a message to ' + name || /^(?:Contact info|聯絡人資料|联系人信息)$/i.test(l),
      )
    )
      return 'contact';
    return '';
  }
  function rows(name) {
    const matches = [
      ...document.querySelectorAll(
        '#pane-side [dir="auto"][title], #pane-side [data-testid="cell-frame-title"] [title]',
      ),
    ]
      .filter((el) => visible(el) && clean(el.title) === name)
      .map((el) =>
        el.closest(
          '[role="row"],[role="listitem"],[data-testid="cell-frame-container"],[role="gridcell"][tabindex]',
        ),
      )
      .filter(visible);
    return [...new Set(matches)].filter(
      (row) => !matches.some((other) => other !== row && other.contains(row)),
    );
  }
  function composer(name, expectedKind) {
    if (title() !== name || (expectedKind && chatKind(name) !== expectedKind)) return null;
    const boxes = [
      ...(main()?.querySelectorAll(
        'footer [contenteditable="true"],[contenteditable="true"][aria-label^="Type a message to"]',
      ) || []),
    ]
      .filter(visible)
      .filter((el) => {
        const label = clean(el.getAttribute('aria-label'));
        return (
          !label ||
          ['Type a message', 'Type a message to ' + name, 'Type a message to group ' + name].includes(label)
        );
      });
    return boxes.length === 1 ? boxes[0] : null;
  }
  function searchBox() {
    const boxes = [...document.querySelectorAll('#side [contenteditable="true"][role="textbox"],#side input')]
      .filter(visible)
      .filter((el) =>
        /search/i.test(
          [
            el.getAttribute('aria-label'),
            el.getAttribute('placeholder'),
            el.title,
            el.getAttribute('data-tab') === '3' ? 'search' : '',
          ].join(' '),
        ),
      );
    return boxes.length === 1 ? boxes[0] : null;
  }
  const inputText = (el) => clean(el?.value ?? el?.innerText);
  // WhatsApp's input wrapper and Send button can be siblings inside the footer.
  function controls(box) {
    return (
      box.closest('footer') || box.closest('[data-testid="conversation-compose-box-input"]')?.parentElement
    );
  }
  function plainComposer(box) {
    const footer = controls(box);
    return (
      footer &&
      ![
        ...footer.querySelectorAll(
          '[data-testid="quoted-message"],[data-testid="quoted-message-preview"],[data-testid="compose-quoted-message"],[data-testid="edit-message-preview"],[aria-label="Cancel reply"],[aria-label="Cancel edit"]',
        ),
      ].some(visible)
    );
  }
  // Contenteditable paragraph wrappers may expose extra blank lines through innerText.
  const draftText = (value) =>
    clean(value)
      .replace(/\r\n?/g, '\n')
      .replace(/\u00a0/g, ' ')
      .replace(/\n{2,}/g, '\n');
  function sendTarget(box) {
    const scope = controls(box);
    if (!scope) return false;
    const buttons = [
      ...scope.querySelectorAll('button,[role="button"],[data-testid="compose-btn-send"],[tabindex="0"]'),
    ].filter((el) => {
      if (!visible(el) || el.contains(box)) return false;
      const label = clean(el.getAttribute('aria-label') || el.title);
      if (label) return /^(?:send|傳送|发送)$/i.test(label);
      if (el.matches('[data-testid="compose-btn-send"]')) return true;
      const icon = el.querySelector('[data-icon="send"],[data-icon="wds-ic-send-filled"]');
      return icon?.closest('button,[role="button"],[tabindex="0"]') === el;
    });
    if (
      buttons.length !== 1 ||
      buttons[0].matches(':disabled,[aria-disabled="true"]') ||
      buttons[0].closest('button:disabled,[aria-disabled="true"]')
    )
      return false;
    return pointFor(buttons[0]);
  }
  function outgoing(message) {
    const nodes = [...(main()?.querySelectorAll('.message-out, [data-id^="true_"]') || [])];
    return nodes
      .filter((n) => !nodes.some((parent) => parent !== n && parent.contains(n)))
      .filter((n) => {
        const bodies = n.querySelectorAll(
          '[data-testid="msg-text"], .selectable-text, [data-pre-plain-text]',
        );
        return [...bodies].some((el) => msg(el.innerText) === msg(message));
      })
      .map(
        (row) =>
          row.getAttribute('data-id') ||
          row.querySelector('[data-id^="true_"]')?.getAttribute('data-id') ||
          row,
      );
  }
  function pointFor(element) {
    if (!visible(element)) return false;
    const rect = element.getBoundingClientRect();
    const x = rect.left + rect.width / 2,
      y = rect.top + rect.height / 2;
    return element.contains(document.elementFromPoint(x, y)) ? { x, y } : false;
  }
  function locate(name, expectedKind, searched, point = false) {
    if (!searched) return composer(name, expectedKind) ? 'open' : 'blocked';
    if (inputText(searchBox()) !== name) return 'blocked';
    const matches = rows(name);
    if (matches.length !== 1) return 'blocked';
    if (title() === name) return composer(name, expectedKind) ? 'open' : 'blocked';
    const cell = matches[0].querySelector('[role="gridcell"]') || matches[0];
    if (!point) return 'found';
    cell.scrollIntoView({ block: 'nearest' });
    return pointFor(cell);
  }
  function inspect(input) {
    const { step, name, expectedKind, message } = input;
    if (step === 'current') return { name: title(), kind: chatKind(title()) };
    if (step === 'unread') {
      const counts = {};
      for (const name of [...new Set(input.names || [])].slice(0, 100)) {
        const matches = rows(name);
        if (matches.length !== 1) continue;
        const badge = [
          ...matches[0].querySelectorAll('[aria-label*="unread" i],[data-testid*="unread"]'),
        ].find(visible);
        const count = (badge?.getAttribute('aria-label') || badge?.textContent || '').match(/\d+/);
        if (count) counts[name] = count[0];
      }
      return counts;
    }
    if (typeof name !== 'string' || !name.length) return false;
    if (step === 'locate') return locate(name, expectedKind, input.searched);
    if (step === 'row-point') return locate(name, expectedKind, input.searched, true);
    if (step === 'focus-search') {
      const search = searchBox();
      if (!search || inputText(search)) return false;
      search.focus();
      return document.activeElement === search;
    }
    if (step === 'clear-search') {
      const search = searchBox();
      if (!search || inputText(search) !== name) return false;
      search.focus();
      if (search instanceof HTMLInputElement) search.select();
      else {
        const range = document.createRange();
        range.selectNodeContents(search);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      }
      return document.execCommand('delete');
    }
    if (step === 'search-result') {
      if (inputText(searchBox()) !== name) return 'none';
      const count = rows(name).length;
      return count > 1 ? 'many' : count ? 'one' : 'none';
    }
    const box = composer(name, expectedKind);
    if (!box) return false;
    if (step === 'is-open') return true;
    if (step === 'focus-composer') {
      box.focus();
      if (document.activeElement !== box || composer(name, expectedKind) !== box) return false;
      // Keep a restored draft intact. An empty paragraph ends in a placeholder break.
      let end = box;
      while (end.lastChild && end.lastChild.nodeName !== 'BR' && end.lastChild.contentEditable !== 'false')
        end = end.lastChild;
      const range = document.createRange();
      if (end.lastChild?.nodeName === 'BR') {
        range.setStartBefore(end.lastChild);
        range.collapse(true);
      } else {
        range.selectNodeContents(end);
        range.collapse(false);
      }
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return box.contains(selection.anchorNode);
    }
    if (step === 'empty') return plainComposer(box) && !inputText(box);
    if (step === 'focus-empty' || step === 'paste-reply') {
      if (!plainComposer(box) || inputText(box)) return false;
      box.focus();
      if (document.activeElement !== box || composer(name, expectedKind) !== box ||
          !plainComposer(box) || inputText(box)) return false;
      if (step === 'focus-empty') return true;
      // As in Dispatcher, let the rich editor handle one plain-text paste.
      // Native multiline typing can leave just the first enquiry in a reused chat.
      if (!message || expectedKind !== 'group') return false;
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', message);
      box.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
      return true;
    }
    if (step === 'matches') return plainComposer(box) && draftText(inputText(box)) === draftText(message);
    if (step === 'send-point') {
      if (!message || !plainComposer(box) || draftText(inputText(box)) !== draftText(message)) return false;
      const point = sendTarget(box);
      if (point) baseline = { name, message, nodes: new Set(outgoing(message)) };
      return point;
    }
    if (step === 'sent')
      return (
        baseline?.name === name &&
        baseline.message === message &&
        !inputText(box) &&
        outgoing(message).some((node) => !baseline.nodes.has(node))
      );
    return false;
  }
  chrome.runtime.onMessage.addListener((input, sender, respond) => {
    if (sender.id !== chrome.runtime.id || sender.tab || (sender.url && sender.url !== worker)) return;
    if (input?.action === 'toggle-board') {
      setBoard(!dock || dock.hidden);
      return;
    }
    if (input?.action === 'board-chat') respond(inspect(input));
  });
})();
