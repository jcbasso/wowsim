// Looks at whatever the page shows right now and lists style and usability problems. Runs inside the page.
export function audit({ mobile = false } = {}) {
  const out = { overflow: [], clipped: [], contrast: [], tiny: [], glyphs: [], emoji: [], images: [], unnamed: [], unlabelled: [], targets: [] };
  const label = (e) => `${e.tagName.toLowerCase()}${e.id ? '#' + e.id : e.classList.length ? '.' + [...e.classList].slice(0, 2).join('.') : ''} "${(e.innerText || e.title || e.value || '').trim().replace(/\s+/g, ' ').slice(0, 40)}"`;
  const colour = (c) => { const m = c.match(/[\d.]+/g)?.map(Number); return m ? [m[0], m[1], m[2], m[3] ?? 1] : [0, 0, 0, 0]; };
  const over = (a, b) => [0, 1, 2].map(i => a[i] * a[3] + b[i] * (1 - a[3])).concat(1);
  const light = (c) => { const [r, g, b] = c.map(v => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const visible = (e) => e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0 && e.getBoundingClientRect().right > 0 && e.getBoundingClientRect().left < innerWidth;
  const open = [...document.querySelectorAll('dialog[open], .modal-overlay.open')].filter(visible).pop();
  const all = [...(open || document.body).querySelectorAll('*')].filter(e => !['SCRIPT', 'STYLE', 'OPTION'].includes(e.tagName) && visible(e));

  if (document.documentElement.scrollWidth > innerWidth + 1) {
    const widest = all.filter(e => e.getBoundingClientRect().right > innerWidth + 1).slice(-1)[0];
    out.overflow.push(`the page is ${document.documentElement.scrollWidth}px wide in a ${innerWidth}px window${widest ? ', because of ' + label(widest) : ''}`);
  }
  // The page hides what sticks out of the window instead of scrolling to it, so look for that too. Inside a box of its own, the check for cut-off text applies
  const boxed = (e) => { for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) if (getComputedStyle(p).overflowX !== 'visible') return true; return false; };
  const room = mobile ? Math.min(innerWidth, screen.width) : innerWidth; // a phone zooms out to fit something too wide, which widens the window too
  for (const e of all) { const right = e.getBoundingClientRect().right; if (right > room + 2 && e.matches('button, a, input, select, textarea, table, h1, h2, h3, h4, label') && getComputedStyle(e).position !== 'fixed' && !boxed(e)) out.overflow.push(`${label(e)} sticks out of the window by ${Math.round(right - room)}px`); }
  // An emoji the browser has no picture for shows as an empty box: it is drawn exactly like a character that does not exist
  const pen = Object.assign(document.createElement('canvas'), { width: 24, height: 24 }).getContext('2d', { willReadFrequently: true });
  const draw = (ch) => { pen.clearRect(0, 0, 24, 24); pen.font = '16px ' + getComputedStyle(document.body).fontFamily; pen.fillText(ch, 2, 18); return pen.getImageData(0, 0, 24, 24).data.join(); };
  const missing = draw('\u{10FFFD}'), known = {};

  const controls = all.filter(e => e.matches('button, a[href], input, select, textarea'));
  const crowded = (e, box) => { const x = box.x + box.width / 2, y = box.y + box.height / 2; return controls.some(o => { if (o === e || o.contains(e) || e.contains(o)) return false; const b = o.getBoundingClientRect(); return b.left < x + 12 && b.right > x - 12 && b.top < y + 12 && b.bottom > y - 12; }); };

  for (const e of all) {
    const style = getComputedStyle(e), box = e.getBoundingClientRect();
    const own = [...e.childNodes].filter(n => n.nodeType === 3 && n.data.trim());
    if (own.length) {
      const text = own.map(n => n.data).join(' ');
      // Pictures are drawn with the icon font: no emoji, and no icon whose HTML ended up as text
      if (/(?![©®™↔↕▪▫])\p{Extended_Pictographic}|<i class|fa-solid/u.test(text)) out.emoji.push(`"${text.trim().slice(0, 40)}" in ${label(e)}`);
      if (style.overflowY === 'hidden' && e.scrollHeight > e.clientHeight * 1.3 && !(style.webkitLineClamp !== 'none' && e.closest('[title]'))) out.clipped.push(`${label(e)} is only ${e.clientHeight}px high`);
      for (const ch of text.match(/\p{Extended_Pictographic}/gu) || []) if (known[ch] ??= draw(ch) === missing) out.glyphs.push(`${ch} (U+${ch.codePointAt(0).toString(16)}) shows as an empty box in ${label(e)}`);
      if (parseFloat(style.fontSize) < 9) out.tiny.push(`${style.fontSize} ${label(e)}`);
      const range = document.createRange(); range.selectNodeContents(own[0]);
      const line = range.getBoundingClientRect();
      // Text cut off by a parent that hides what does not fit. An ellipsis or a scrollable parent is on purpose.
      for (let p = e; p && p !== document.documentElement; p = p.parentElement) {
        const ps = getComputedStyle(p);
        const pb = p.getBoundingClientRect();
        // A panel that scrolls down and also a little sideways does so by accident
        const accident = /auto|scroll/.test(ps.overflowX) && p.scrollHeight > p.clientHeight + 1 && p.scrollWidth > p.clientWidth + 1 && p.scrollWidth < p.clientWidth * 1.4 && !p.querySelector(':scope > table');
        if ((ps.textOverflow === 'ellipsis' && !/flex|grid/.test(ps.display)) || (/auto|scroll/.test(ps.overflowX) && !accident)) break;
        if ((accident || /hidden|clip/.test(ps.overflowX)) && line.width > 0 && line.left < pb.right && line.right > pb.right + 2) { out.clipped.push(`${label(e)} is cut off by ${Math.round(line.right - pb.right)}px`); break; }
      }
      // An ellipsis is fine for the end of a long name, not when most of the text is gone
      const cutter = e.closest('[title]') ? null : [e, e.parentElement].find(p => getComputedStyle(p).textOverflow === 'ellipsis' && p.scrollWidth > p.clientWidth + 1);
      if (cutter && cutter.clientWidth < cutter.scrollWidth * 0.6) out.clipped.push(`only ${Math.round(100 * cutter.clientWidth / cutter.scrollWidth)}% of ${label(e)} can be read`);
      // Another element drawn over the text. Things that float over the whole page are skipped: they come and go
      const spot = [Math.min(line.right, box.right) - 3, line.top + line.height / 2];
      let inView = true; // not scrolled away inside a panel
      for (let p = e; p && p !== document.body; p = p.parentElement) { if (getComputedStyle(p).overflow === 'visible') continue; const b = p.getBoundingClientRect(); if (spot[0] < b.left || spot[0] > b.right || spot[1] < b.top || spot[1] > b.bottom) inView = false; }
      if (inView && line.width > 6 && spot[0] > 0 && spot[0] < innerWidth && spot[1] > 0 && spot[1] < innerHeight && style.pointerEvents !== 'none') {
        const top = document.elementFromPoint(...spot);
        const floats = (n) => { for (; n && n !== document.body; n = n.parentElement) if (/fixed|sticky/.test(getComputedStyle(n).position)) return n; return null; };
        if (top && visible(top) && !top.contains(e) && !e.contains(top) && floats(top) === floats(e) && getComputedStyle(e).textOverflow !== 'ellipsis') out.clipped.push(`${label(e)} is covered by ${label(top)}`);
      }
      // Contrast. A gradient counts as the average of its colours, a picture is skipped
      let layers = [], plain = true;
      for (let p = e; p; p = p.parentElement) { const ps = getComputedStyle(p); 
        if (ps.backgroundImage !== 'none') {
          const stops = (ps.backgroundImage.match(/rgba?\([^)]*\)/g) || []).map(colour);
          if (/url\(/.test(ps.backgroundImage) || !stops.length) { plain = false; break; }
          layers.push([0, 1, 2, 3].map(i => stops.reduce((n, c) => n + c[i], 0) / stops.length));
          if (stops.every(c => c[3] === 1)) break;
        }
        const c = colour(ps.backgroundColor); if (c[3]) layers.push(c); if (c[3] === 1) break;
      }
      if (plain && !/^[\s\p{Extended_Pictographic}\p{P}\p{S}\uFE0F]*$/u.test(text) && !e.closest('[disabled]') && style.webkitTextFillColor === style.color) {
        const back = layers.reverse().reduce((b, c) => over(c, b), [10, 12, 16, 1]);
        const [a, b] = [light(over(colour(style.color), back)), light(back)], ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        const large = parseFloat(style.fontSize) >= 24 || (parseFloat(style.fontSize) >= 18.66 && +style.fontWeight >= 700);
        // Item quality and class colours are the game's own, as in wowsims
        const game = ['rgb(0, 112, 221)', 'rgb(0, 112, 222)', 'rgb(163, 53, 238)', 'rgb(36, 89, 255)'].includes(style.color);
        if (!game && ratio < (large ? 3 : 4.5)) out.contrast.push(`${ratio.toFixed(1)} ${label(e)} ${style.color} on rgb(${back.slice(0, 3).map(Math.round)})`);
      }
    }
    if (e.tagName === 'SELECT') for (const ch of (e.selectedOptions[0]?.text || '').match(/\p{Extended_Pictographic}/gu) || []) if (known[ch] ??= draw(ch) === missing) out.glyphs.push(`${ch} (U+${ch.codePointAt(0).toString(16)}) shows as an empty box in ${label(e)}`);
    if (e.tagName === 'IMG' && e.complete && !e.naturalWidth && e.src) out.images.push(e.src);
    const control = e.matches('button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=tab]');
    if (control) {
      if (e.innerText.trim() && !e.matches('input, select, textarea') && e.clientHeight > 0 && e.clientHeight < parseFloat(style.fontSize)) out.clipped.push(`${label(e)} is only ${e.clientHeight}px high`);
      const field = e.matches('input, select, textarea');
      const name = e.getAttribute('aria-label') || e.title || (e.getAttribute('aria-labelledby') && document.getElementById(e.getAttribute('aria-labelledby'))?.innerText) || (field ? e.labels?.[0]?.innerText : e.innerText.replace(/[\s\p{Extended_Pictographic}\uFE0F]/gu, '') || e.querySelector('img[alt]')?.alt);
      if (!name?.trim()) (field ? out.unlabelled : out.unnamed).push(label(e) + (e.placeholder ? ` placeholder "${e.placeholder}"` : ''));
      // WCAG 2.2 target size: 24px, unless nothing else is within the 24px square around it, or it is a link inside text
      if (mobile && (box.width < 24 || box.height < 24) && !(e.tagName === 'A' && style.display === 'inline' && e.parentElement.childNodes.length > 1) && crowded(e, box) && !(e.matches('[type=checkbox],[type=radio]') && e.labels?.length)) out.targets.push(`${Math.round(box.width)}x${Math.round(box.height)} ${label(e)}`);
    }
  }
  for (const k in out) out[k] = [...new Set(out[k])];
  return out;
}
