// Minimal DOM patcher: renders HTML into a template and updates the live DOM to match, keeping the existing nodes
// (and so focus, caret position and scroll offsets) wherever the structure is unchanged.

function key(node) {
  return node.nodeType === 1 ? node.getAttribute('data-key') : null;
}

function same(a, b) {
  return a.nodeType === b.nodeType && a.nodeName === b.nodeName && key(a) === key(b);
}

function syncAttributes(from, to) {
  for (const attr of [...from.attributes]) {
    if (!to.hasAttribute(attr.name)) from.removeAttribute(attr.name);
  }
  for (const attr of [...to.attributes]) {
    if (from.getAttribute(attr.name) !== attr.value) from.setAttribute(attr.name, attr.value);
  }
}

function patchFormState(from, to) {
  const tag = from.nodeName;
  if (tag === 'INPUT') {
    if (from.type === 'checkbox' || from.type === 'radio') {
      const checked = to.hasAttribute('checked');
      if (from.checked !== checked) from.checked = checked;
    } else if (from !== document.activeElement) {
      const value = to.getAttribute('value') ?? '';
      if (from.value !== value) from.value = value;
    }
  } else if (tag === 'TEXTAREA' && from !== document.activeElement) {
    if (from.value !== to.value) from.value = to.value;
  } else if (tag === 'SELECT') {
    const selected = [...to.options].find((o) => o.hasAttribute('selected'));
    if (selected && from.value !== selected.value) from.value = selected.value;
  }
}

function patch(from, to) {
  if (from.nodeType === 3 || from.nodeType === 8) {
    if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue;
    return;
  }
  syncAttributes(from, to);
  if (from.nodeName !== 'TEXTAREA') patchChildren(from, to);
  patchFormState(from, to);
}

function patchChildren(parent, next) {
  const oldNodes = [...parent.childNodes];
  const newNodes = [...next.childNodes];
  const keyed = new Map();
  for (const node of oldNodes) {
    const k = key(node);
    if (k !== null) keyed.set(k, node);
  }
  let cursor = parent.firstChild;
  for (const fresh of newNodes) {
    const k = key(fresh);
    let match = null;
    if (k !== null) {
      match = keyed.get(k) ?? null;
      if (match && !same(match, fresh)) match = null;
    } else if (cursor && same(cursor, fresh)) {
      match = cursor;
    }
    if (match) {
      if (match !== cursor) parent.insertBefore(match, cursor);
      else cursor = cursor.nextSibling;
      if (k !== null) keyed.delete(k);
      patch(match, fresh);
    } else {
      parent.insertBefore(fresh, cursor);
    }
  }
  while (cursor) {
    const nextNode = cursor.nextSibling;
    parent.removeChild(cursor);
    cursor = nextNode;
  }
}

export function morph(target, html) {
  const template = document.createElement('template');
  template.innerHTML = html;
  patchChildren(target, template.content);
}
