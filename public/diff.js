// Word-level diff: returns [{type: 'same' | 'del' | 'ins', text}].
export function diffWords(before, after) {
  const a = before.match(/\s+|\S+/g) || [], b = after.match(/\s+|\S+/g) || [];
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const out = [];
  const push = (type, text) => {
    if (!text) return;
    if (out.at(-1)?.type === type) out.at(-1).text += text; else out.push({ type, text });
  };
  push('same', a.slice(0, start).join(''));
  const n = endA - start, m = endB - start;
  if (n * m > 4_000_000) { // Too large to align word by word; show it as one replacement.
    push('del', a.slice(start, endA).join(''));
    push('ins', b.slice(start, endB).join(''));
  } else {
    const width = m + 1, lengths = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
      lengths[i * width + j] = a[start + i] === b[start + j]
        ? lengths[(i + 1) * width + j + 1] + 1
        : Math.max(lengths[(i + 1) * width + j], lengths[i * width + j + 1]);
    }
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[start + i] === b[start + j]) { push('same', a[start + i]); i++; j++; }
      else if (i < n && (j === m || lengths[(i + 1) * width + j] >= lengths[i * width + j + 1])) push('del', a[start + i++]);
      else push('ins', b[start + j++]);
    }
  }
  push('same', a.slice(endA).join(''));
  return joinFragments(out);
}

// When a sentence is mostly rewritten, the odd word that happens to match makes the
// diff unreadable. Fold matches of a word or two between changes into those changes.
function joinFragments(parts) {
  const out = [];
  let del = '', ins = '';
  const settle = () => {
    if (del) out.push({ type: 'del', text: del });
    if (ins) out.push({ type: 'ins', text: ins });
    del = ins = '';
  };
  parts.forEach(({ type, text }, i) => {
    if (type === 'del') del += text;
    else if (type === 'ins') ins += text;
    else if (del && ins && i < parts.length - 1 && !text.includes('\n') && (text.match(/\S+/g) || []).length <= 2) { del += text; ins += text; }
    else { settle(); out.push({ type, text }); }
  });
  settle();
  return out;
}
