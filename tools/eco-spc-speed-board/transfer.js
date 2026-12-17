import { defaultOpening, uuid } from './model.js';

// Keep the transfer local to this trader. Never copy enquiries, acknowledgements or session data.
export function portableSettings(account, source) {
  const invalid = () => { throw Error('INVALID SPEED BOARD BACKUP'); };
  if (!uuid.test(account) || !Array.isArray(source?.chats) || source.chats.length > 100 ||
      typeof source.opening !== 'string' || source.opening.length > 600 ||
      typeof source.useTemplate !== 'boolean') invalid();
  const seen = new Set();
  const chats = source.chats.map(chat => {
    const { name, label, group, kind = '' } = chat ?? {};
    if (![name, label].every(value => typeof value === 'string' && value.trim() && value.length <= 256) ||
        !['supplier', 'buyer'].includes(group) || !['group', 'contact', ''].includes(kind) ||
        seen.has(group + ':' + name)) invalid();
    seen.add(group + ':' + name);
    return { name, label, group, kind };
  });
  return { format: 'eco-spc-shortcuts-v1', account, chats, opening: source.opening, useTemplate: source.useTemplate };
}

export function restoreSettings(account, current, file) {
  if (file?.format !== 'eco-spc-shortcuts-v1' || file.account !== account)
    throw Error('CHOOSE A BACKUP FOR THIS ECO ACCOUNT');
  if (current.chats.length || current.opening !== defaultOpening || !current.useTemplate)
    throw Error('THIS BOARD ALREADY HAS SAVED SETTINGS. NOTHING CHANGED.');
  const { chats, opening, useTemplate } = portableSettings(account, file);
  return { chats: chats.map(chat => ({ ...chat, id: crypto.randomUUID() })), opening, useTemplate };
}
