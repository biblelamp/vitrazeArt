// flipbook.js version 0.2 by 6-Dec-26
// PDF viewer with page flipping: PDF.js renders pages in the browser,
// StPageFlip animates them. The server only serves static byte ranges
// of the PDF file, so flipping costs it nothing.

import * as pdfjsLib from '/lib/pdfjs/pdf.min.mjs';

const LIB = '/lib/pdfjs/';
pdfjsLib.GlobalWorkerOptions.workerSrc = LIB + 'pdf.worker.min.mjs';

const PDF_OPTIONS = {
  cMapUrl: LIB + 'cmaps/',
  cMapPacked: true,
  standardFontDataUrl: LIB + 'standard_fonts/',
  wasmUrl: LIB + 'wasm/',
  iccUrl: LIB + 'iccs/',
  // load only the parts of the file needed for the visible pages (HTTP Range)
  disableAutoFetch: true,
  disableStream: true,
  rangeChunkSize: 256 * 1024,
  isEvalSupported: false,
};

const MAX_DPR = 2;               // sharper than this only costs memory
const MAX_CANVAS_PIXELS = 16e6;  // limit of one zoomed page bitmap
const RENDER_BEHIND = 2;         // pages rendered in advance before the current one
const RENDER_AHEAD = 5;          // ... and after it
const KEEP_BEHIND = 8;           // rendered pages outside this window are released
const KEEP_AHEAD = 12;
const THUMB_WIDTH = 136;         // CSS px of a thumbnail in "all pages"
const ZOOM_LEVELS = [1.5, 2, 3, 4];
const SOUND_KEY = 'flipbook-sound';

function openPdf(url) {
  return pdfjsLib.getDocument({ url, ...PDF_OPTIONS });
}

function dpr() {
  return Math.min(window.devicePixelRatio || 1, MAX_DPR);
}

async function renderToCanvas(page, width) {
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: width / base.width });
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  await page.render({ canvas, viewport }).promise;
  return canvas;
}

// ==================== Covers in the list of books ====================

async function renderCover(canvas) {
  const task = openPdf(canvas.dataset.pdf);
  try {
    const pdf = await task.promise;
    const page = await pdf.getPage(1);
    const rendered = await renderToCanvas(page, (canvas.clientWidth || 300) * dpr());
    canvas.width = rendered.width;
    canvas.height = rendered.height;
    canvas.getContext('2d').drawImage(rendered, 0, 0);
    canvas.classList.add('is-ready');
  } catch (e) {
    console.error('Cover of ' + canvas.dataset.pdf, e);
  } finally {
    task.destroy();
  }
}

async function initCovers() {
  for (const canvas of document.querySelectorAll('canvas[data-pdf]')) {
    await renderCover(canvas); // one after another, not to flood the network
  }
}

// ==================== Page flip sound ====================

// A recorded sound is used when the page names one (data-flip-sound on the
// viewer); otherwise a soft paper rustle is generated on the fly: smoothed
// noise whose band follows the moving sheet, and a muffled flap at the end.
const SOUND_DURATION = 0.42;     // s, a bit shorter than flippingTime
let audioCtx = null;
let rustleBuffer = null;
let sampleBuffer = null;

function getAudioContext() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  return audioCtx;
}

async function loadFlipSample(url) {
  try {
    const data = await (await fetch(url)).arrayBuffer();
    sampleBuffer = await getAudioContext().decodeAudioData(data);
  } catch (e) {
    console.error('Flip sound ' + url, e); // the generated rustle stays in use
  }
}

function makeRustleBuffer(ctx) {
  const length = Math.floor(ctx.sampleRate * SOUND_DURATION);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  let soft = 0;
  let grain = 1;
  let grainTarget = 1;
  const grainStep = Math.floor(ctx.sampleRate / 60);   // ~60 grains per second
  for (let i = 0; i < length; i++) {
    const t = i / length;
    soft = 0.85 * soft + 0.15 * (Math.random() * 2 - 1);
    if (i % grainStep === 0) grainTarget = 0.65 + 0.35 * Math.random();
    grain += (grainTarget - grain) * 0.002;              // grains glide, no clicks
    // smooth rise, long fade, like a sheet sliding over the next one
    const rise = Math.sin(Math.min(1, t / 0.25) * Math.PI / 2);
    data[i] = soft * 3.5 * grain * rise * Math.pow(1 - t, 1.8);
  }
  // the flap: a muffled low puff near the end
  const flapStart = Math.floor(length * 0.75);
  let low = 0;
  for (let i = flapStart; i < length; i++) {
    const k = (i - flapStart) / (length - flapStart);
    low = 0.97 * low + 0.03 * (Math.random() * 2 - 1);
    data[i] += low * 2.2 * Math.exp(-k * 7) * Math.min(1, k / 0.06);
  }
  return buffer;
}

function playFlipSound() {
  try {
    const ctx = getAudioContext();
    // created before any click (to decode the sample), the context starts suspended
    if (ctx.state === 'suspended') ctx.resume();
    const now = ctx.currentTime;
    const source = ctx.createBufferSource();
    const gain = ctx.createGain();

    if (sampleBuffer) {
      source.buffer = sampleBuffer;
      source.playbackRate.value = 0.96 + Math.random() * 0.08; // no two flips alike
      gain.gain.value = 0.55;     // volume of the recorded sound, 1 = as recorded
      source.connect(gain).connect(ctx.destination);
      source.start(now);
      return;
    }

    if (!rustleBuffer) rustleBuffer = makeRustleBuffer(ctx);
    source.buffer = rustleBuffer;
    source.playbackRate.value = 0.94 + Math.random() * 0.12;

    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.Q.value = 0.5;
    band.frequency.setValueAtTime(700, now);
    band.frequency.exponentialRampToValueAtTime(2400, now + SOUND_DURATION * 0.35);
    band.frequency.exponentialRampToValueAtTime(1000, now + SOUND_DURATION);

    const lowpass = ctx.createBiquadFilter(); // takes the harsh edge off
    lowpass.type = 'lowpass';
    lowpass.frequency.value = 4500;

    gain.gain.value = 0.3;
    source.connect(band).connect(lowpass).connect(gain).connect(ctx.destination);
    source.start(now);
  } catch (e) {
    // no Web Audio – silently without sound
  }
}

// ==================== Book viewer ====================

async function initViewer(root) {
  const $ = (selector) => root.querySelector(selector);
  const bookEl = $('.fb-book');
  const statusEl = $('.fb-status');
  const range = $('.fb-range');
  const bubble = $('.fb-range-bubble');
  const pageLabel = $('.fb-page-label');
  const title = ($('.fb-title-card h1') || {}).textContent || '';
  const url = root.dataset.pdf;

  let pdf;
  try {
    pdf = await openPdf(url).promise;
  } catch (e) {
    console.error(e);
    // offer the file only where the page offers downloading at all
    const canDownload = !!root.querySelector('.fb-tools a[download]');
    statusEl.innerHTML = 'Не удалось открыть книгу.' +
      (canDownload ? ' <a href="' + url + '" download>Скачать PDF</a>' : '');
    return;
  }

  const numPages = pdf.numPages;
  const firstPage = await pdf.getPage(1);
  const baseViewport = firstPage.getViewport({ scale: 1 });
  const pageRatio = baseViewport.height / baseViewport.width;

  // DOM of pages; content is rendered lazily
  const pages = [];
  for (let i = 0; i < numPages; i++) {
    const el = document.createElement('div');
    // with the cover alone on the right, odd pages are on the left of a spread;
    // the side decides where the spine shadow is drawn
    const single = i === 0 || (i === numPages - 1 && i % 2 === 1);
    el.className = 'fb-page' + (single ? '' : i % 2 === 1 ? ' fb-left' : ' fb-right');
    el.innerHTML = '<span class="fb-page-placeholder">' + (i + 1) + '</span>';
    const canvas = document.createElement('canvas');
    const links = document.createElement('div');
    links.className = 'fb-links';
    el.append(canvas, links);
    bookEl.appendChild(el);
    pages.push({ el, canvas, links, renderedWidth: 0, linksDone: false });
  }

  const startPage = Math.min(Math.max(pageFromHash() - 1, 0), numPages - 1);

  const flip = new St.PageFlip(bookEl, {
    width: baseViewport.width,
    height: baseViewport.height,
    size: 'stretch',
    minWidth: 280,           // narrower area than 2 × 280 px → one page at a time
    maxWidth: 2000,
    minHeight: 200,
    maxHeight: 3000,
    autoSize: false,         // the book fills .fb-book, whose size is set by CSS
    showCover: true,
    usePortrait: true,
    mobileScrollSupport: false,
    maxShadowOpacity: 0.7,
    flippingTime: 550,       // ms of one page turn
    startPage,
  });
  flip.loadFromHTML(pages.map((p) => p.el));

  // showCover makes the cover and a lone last page "hard" (rotating like
  // cardboard, no folding corners); paper-like soft pages for the whole book
  for (let i = 0; i < numPages; i++) flip.getPage(i).setDensity('soft');

  const stageEl = $('.fb-stage');
  const prevBtn = $('.fb-prev');
  const nextBtn = $('.fb-next');

  statusEl.hidden = true;
  for (const el of root.querySelectorAll('.fb-slider, .fb-arrow, .fb-btn-thumbs, .fb-btn-zoom')) {
    el.hidden = false;
  }
  range.max = numPages;

  // ---------- rendering queue of the book ----------

  let queueRunning = false;

  function visiblePages() {
    const cur = flip.getCurrentPageIndex();
    if (flip.getOrientation() === 'portrait' || cur === 0 || cur + 1 >= numPages) return [cur];
    return [cur, cur + 1];
  }

  function wantedPages() {
    const cur = flip.getCurrentPageIndex();
    const order = [];
    for (let d = 0; d <= RENDER_AHEAD; d++) order.push(cur + d);
    for (let d = 1; d <= RENDER_BEHIND; d++) order.push(cur - d);
    return order.filter((i) => i >= 0 && i < numPages);
  }

  function pageCssWidth() {
    return flip.getBoundsRect().pageWidth;
  }

  function releaseFarPages() {
    const cur = flip.getCurrentPageIndex();
    pages.forEach((p, i) => {
      if (p.renderedWidth && (i < cur - KEEP_BEHIND || i > cur + KEEP_AHEAD)) {
        p.canvas.width = 0;
        p.canvas.height = 0;
        p.renderedWidth = 0;
        p.el.classList.remove('is-ready');
      }
    });
  }

  async function renderPage(index, width) {
    const p = pages[index];
    const page = await pdf.getPage(index + 1);
    // rendered off-screen and swapped, so a re-render does not blink
    const canvas = await renderToCanvas(page, width);
    p.canvas.replaceWith(canvas);
    p.canvas = canvas;
    p.renderedWidth = width;
    p.el.classList.add('is-ready');

    if (!p.linksDone) {
      p.linksDone = true;
      await buildLinks(page, p.links);
    }
  }

  async function runQueue() {
    if (queueRunning) return;
    queueRunning = true;
    try {
      for (;;) {
        const width = Math.ceil(pageCssWidth() * dpr());
        // re-render only when the page got noticeably bigger than its bitmap
        const next = wantedPages().find((i) => pages[i].renderedWidth < width * 0.85);
        if (next === undefined) break;
        try {
          await renderPage(next, width);
        } catch (e) {
          console.error('Page ' + (next + 1), e);
          pages[next].renderedWidth = width; // do not retry endlessly
        }
      }
      releaseFarPages();
    } finally {
      queueRunning = false;
    }
  }

  // ---------- links ----------

  async function buildLinks(page, layer, onNavigate) {
    const annotations = await page.getAnnotations({ intent: 'display' });
    const base = page.getViewport({ scale: 1 });
    for (const a of annotations) {
      if (a.subtype !== 'Link') continue;
      const [x1, y1] = base.convertToViewportPoint(a.rect[0], a.rect[1]);
      const [x2, y2] = base.convertToViewportPoint(a.rect[2], a.rect[3]);
      const link = document.createElement('a');
      link.className = 'fb-link';
      link.style.left = (Math.min(x1, x2) / base.width) * 100 + '%';
      link.style.top = (Math.min(y1, y2) / base.height) * 100 + '%';
      link.style.width = (Math.abs(x2 - x1) / base.width) * 100 + '%';
      link.style.height = (Math.abs(y2 - y1) / base.height) * 100 + '%';

      if (a.url) {
        link.href = a.url;
        link.target = '_blank';
        link.rel = 'noopener';
        link.title = a.url;
      } else if (a.dest || a.action) {
        link.href = '#';
        link.addEventListener('click', (e) => {
          e.preventDefault();
          if (onNavigate) onNavigate();
          goToDestination(a);
        });
      } else {
        continue;
      }
      layer.appendChild(link);
    }
  }

  async function goToDestination(a) {
    switch (a.action) {
      case 'NextPage': return flip.flipNext();
      case 'PrevPage': return flip.flipPrev();
      case 'FirstPage': return goTo(0);
      case 'LastPage': return goTo(numPages - 1);
    }
    try {
      const dest = typeof a.dest === 'string' ? await pdf.getDestination(a.dest) : a.dest;
      if (!Array.isArray(dest)) return;
      const ref = dest[0];
      const index = typeof ref === 'number' ? ref : await pdf.getPageIndex(ref);
      goTo(index);
    } catch (e) {
      console.error('Link destination', e);
    }
  }

  // ---------- navigation ----------

  function goTo(index) {
    index = Math.min(Math.max(index, 0), numPages - 1);
    const cur = flip.getCurrentPageIndex();
    if (Math.abs(index - cur) <= 2) {
      flip.flip(index);
    } else {
      flip.turnToPage(index); // far jump without a long animation
      if (soundOn) playFlipSound();
      onPageChanged();
    }
  }

  function pagesText(list) {
    return list.length > 1 ? list[0] + 1 + '–' + (list[1] + 1) : String(list[0] + 1);
  }

  function onPageChanged() {
    const cur = flip.getCurrentPageIndex();
    range.value = cur + 1;
    pageLabel.textContent = pagesText(visiblePages()) + ' / ' + numPages;
    history.replaceState(null, '', cur > 0 ? '#page=' + (cur + 1) : location.pathname + location.search);
    layout(cur);
    runQueue();
  }

  // A lone page (the cover, or the last page) is moved to the middle of the
  // stage, and the arrows sit at the bottom corners of what is visible.
  function layout(index) {
    const rect = flip.getBoundsRect();
    const pw = rect.pageWidth;
    const landscape = flip.getOrientation() !== 'portrait';
    let shift = 0;
    let left = rect.left;
    let width = 2 * pw;
    if (!landscape) {
      left = rect.left + pw;   // in portrait the page is the right half of the bounds
      width = pw;
    } else if (index === 0) {
      shift = -pw / 2;
      left = rect.left + pw + shift;
      width = pw;
    } else if (index + 1 >= numPages) {
      shift = pw / 2;
      left = rect.left + shift;
      width = pw;
    }
    bookEl.style.transform = shift ? 'translateX(' + shift + 'px)' : '';
    root.classList.toggle('fb-portrait', !landscape);

    const ox = stageEl.offsetLeft + bookEl.offsetLeft;
    const oy = stageEl.offsetTop + bookEl.offsetTop;
    const gap = 12;
    const top = oy + rect.top + rect.height - prevBtn.offsetHeight;
    prevBtn.style.left = Math.max(4, ox + left - prevBtn.offsetWidth - gap) + 'px';
    nextBtn.style.left =
      Math.min(root.clientWidth - nextBtn.offsetWidth - 4, ox + left + width + gap) + 'px';
    prevBtn.style.top = nextBtn.style.top = top + 'px';
    prevBtn.classList.toggle('is-disabled', index === 0);
    nextBtn.classList.toggle('is-disabled', index + (landscape && index > 0 ? 2 : 1) >= numPages);
  }

  flip.on('flip', onPageChanged);
  flip.on('changeOrientation', onPageChanged);
  flip.on('changeState', (e) => {
    if (e.data === 'flipping') {
      if (soundOn) playFlipSound();
      // leaving a lone page: start moving to the spread together with the flip
      const cur = flip.getCurrentPageIndex();
      if (flip.getOrientation() !== 'portrait') {
        if (cur === 0) layout(1);
        else if (cur + 1 >= numPages) layout(cur - 2);
      }
    } else if (e.data === 'read') {
      // a cancelled flip leaves the page where it was
      requestAnimationFrame(() => layout(flip.getCurrentPageIndex()));
    }
  });

  prevBtn.addEventListener('click', () => flip.flipPrev());
  nextBtn.addEventListener('click', () => flip.flipNext());

  // ---------- page slider ----------

  function showBubble() {
    const v = Number(range.value);
    bubble.textContent = 'стр. ' + v;
    bubble.style.left = numPages > 1 ? ((v - 1) / (numPages - 1)) * 100 + '%' : '0';
  }
  range.addEventListener('input', () => {
    showBubble();
    bubble.classList.add('is-visible');
  });
  range.addEventListener('change', () => {
    bubble.classList.remove('is-visible');
    goTo(Number(range.value) - 1);
  });
  range.addEventListener('mouseenter', showBubble);

  // ---------- keyboard ----------

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeDropdown();
      closeOverlay();
      return;
    }
    if (overlay || e.target.tagName === 'INPUT') return;
    switch (e.key) {
      case 'ArrowLeft': case 'PageUp': flip.flipPrev(); break;
      case 'ArrowRight': case 'PageDown': flip.flipNext(); break;
      case 'Home': goTo(0); break;
      case 'End': goTo(numPages - 1); break;
      default: return;
    }
    e.preventDefault();
  });

  // ---------- tools: fullscreen, sound ----------

  const fullscreenBtn = $('.fb-btn-fullscreen');
  if (document.fullscreenEnabled) {
    fullscreenBtn.addEventListener('click', () => {
      if (document.fullscreenElement) document.exitFullscreen();
      else root.requestFullscreen();
    });
  } else {
    fullscreenBtn.hidden = true; // e.g. Safari on iPhone
  }

  const soundBtn = $('.fb-btn-sound');
  let soundOn = localStorage.getItem(SOUND_KEY) !== 'off';
  function showSoundState() {
    soundBtn.querySelector('i').className = soundOn ? 'bi bi-volume-up' : 'bi bi-volume-mute';
    soundBtn.classList.toggle('is-off', !soundOn);
    soundBtn.title = soundOn ? 'Выключить звук листания' : 'Включить звук листания';
  }
  // the recorded sound is downloaded only for readers who have sound on
  let sampleRequested = false;
  function ensureSample() {
    if (soundOn && !sampleRequested && root.dataset.flipSound) {
      sampleRequested = true;
      loadFlipSample(root.dataset.flipSound);
    }
  }
  soundBtn.addEventListener('click', () => {
    soundOn = !soundOn;
    localStorage.setItem(SOUND_KEY, soundOn ? 'on' : 'off');
    showSoundState();
    ensureSample();
  });
  showSoundState();
  ensureSample();

  // ---------- overlays ----------

  let overlay = null;

  function openOverlay(headHtml) {
    closeDropdown();
    closeOverlay();
    overlay = document.createElement('div');
    overlay.className = 'fb-overlay';
    overlay.innerHTML =
      '<div class="fb-overlay-head">' + headHtml +
      '<button type="button" class="fb-overlay-close" title="Закрыть (Esc)">' +
      '<i class="bi bi-x-lg"></i></button></div>';
    overlay.querySelector('.fb-overlay-close').addEventListener('click', closeOverlay);
    root.appendChild(overlay);
    return overlay;
  }

  function closeOverlay() {
    if (!overlay) return;
    if (overlay.cleanup) overlay.cleanup();
    overlay.remove();
    overlay = null;
  }

  // ---------- contents: outline (PDF bookmarks) and all pages ----------

  // bookmarks flattened to [{ title, index, url, level, parent, children }]
  // (parent and children are positions in this list); [] when the PDF has none
  let outlinePromise = null;
  function loadOutline() {
    if (!outlinePromise) {
      outlinePromise = (async () => {
        const flat = [];
        async function walk(items, level, parent) {
          for (const item of items) {
            let index = null;
            try {
              const dest = typeof item.dest === 'string' ? await pdf.getDestination(item.dest) : item.dest;
              if (Array.isArray(dest)) {
                index = typeof dest[0] === 'number' ? dest[0] : await pdf.getPageIndex(dest[0]);
              }
            } catch (e) {
              console.error('Outline item ' + item.title, e);
            }
            const id = flat.length;
            flat.push({ title: item.title, index, url: item.url, level, parent, children: [] });
            if (parent >= 0) flat[parent].children.push(id);
            if (item.items && item.items.length) await walk(item.items, level + 1, id);
          }
        }
        try {
          await walk((await pdf.getOutline()) || [], 0, -1);
        } catch (e) {
          console.error('Outline', e);
        }
        return flat;
      })();
    }
    return outlinePromise;
  }

  const contentsBtn = $('.fb-btn-thumbs');
  // only the presence of bookmarks here; their pages are resolved on opening
  pdf.getOutline().then((outline) => {
    if (!outline || !outline.length) return;
    contentsBtn.querySelector('i').className = 'bi bi-list-ul';
    contentsBtn.title = 'Содержание';
  });

  // with bookmarks: a dropdown under the tools; without them: all pages
  async function toggleContents() {
    if (dropdown) {
      closeDropdown();
      return;
    }
    const outline = await loadOutline();
    if (outline.length) openDropdown(outline);
    else openThumbs();
  }

  function openThumbs() {
    closeDropdown();
    const ov = openOverlay('<h2>' + escapeHtml(title) + ' · ' + numPages + ' стр.</h2>');
    fillThumbs(ov);
  }

  let dropdown = null;

  function openDropdown(outline) {
    closeOverlay();
    dropdown = document.createElement('div');
    dropdown.className = 'fb-dropdown';
    dropdown.innerHTML =
      '<div class="fb-dropdown-head"><span>Содержание</span>' +
      '<button type="button" class="fb-dropdown-pages"><i class="bi bi-grid"></i> все страницы</button></div>';
    dropdown.querySelector('.fb-dropdown-pages').addEventListener('click', openThumbs);
    const tools = $('.fb-tools');
    dropdown.style.top = tools.offsetTop + tools.offsetHeight + 8 + 'px';
    root.appendChild(dropdown);
    fillOutline(dropdown, outline);
    contentsBtn.classList.add('is-active');
    // a click anywhere else closes it; this very click is still bubbling, so wait
    setTimeout(() => document.addEventListener('pointerdown', onOutsideDown), 0);
  }

  function closeDropdown() {
    if (!dropdown) return;
    dropdown.remove();
    dropdown = null;
    contentsBtn.classList.remove('is-active');
    document.removeEventListener('pointerdown', onOutsideDown);
  }

  function onOutsideDown(e) {
    if (!dropdown.contains(e.target) && !contentsBtn.contains(e.target)) closeDropdown();
  }

  // opened sections, kept between openings of the dropdown
  const expanded = new Set();

  // a tree: sections with subsections get an arrow that opens them
  function fillOutline(container, outline) {
    const list = document.createElement('div');
    list.className = 'fb-toc';
    const current = flip.getCurrentPageIndex();

    // the last section that starts on or before the current page; its parents are opened
    let currentId = -1;
    outline.forEach((entry, id) => {
      if (entry.index !== null && entry.index <= current) currentId = id;
    });
    for (let id = currentId >= 0 ? outline[currentId].parent : -1; id >= 0; id = outline[id].parent) {
      expanded.add(id);
    }

    let currentItem = null;
    function render(ids, parentEl) {
      for (const id of ids) {
        const entry = outline[id];
        const hasChildren = entry.children.length > 0;
        const row = document.createElement('div');
        row.className = 'fb-toc-row';
        row.style.paddingLeft = entry.level * 1.1 + 'rem';

        const toggle = document.createElement(hasChildren ? 'button' : 'span');
        toggle.className = 'fb-toc-toggle';
        row.appendChild(toggle);

        const item = document.createElement(entry.url ? 'a' : 'button');
        item.className = 'fb-toc-item';
        item.innerHTML =
          '<span class="fb-toc-title"></span>' +
          '<span class="fb-toc-page">' + (entry.index !== null ? entry.index + 1 : '') + '</span>';
        item.querySelector('.fb-toc-title').textContent = entry.title;
        row.appendChild(item);
        parentEl.appendChild(row);

        let setOpen = null;
        if (hasChildren) {
          const sub = document.createElement('div');
          sub.className = 'fb-toc-children';
          render(entry.children, sub);
          parentEl.appendChild(sub);
          setOpen = (open) => {
            if (open) expanded.add(id);
            else expanded.delete(id);
            row.classList.toggle('is-open', open);
            sub.hidden = !open;
          };
          setOpen(expanded.has(id));
          toggle.type = 'button';
          toggle.title = 'Раскрыть';
          toggle.innerHTML = '<i class="bi bi-chevron-right"></i>';
          toggle.addEventListener('click', () => setOpen(!expanded.has(id)));
        }

        if (entry.url) {
          item.href = entry.url;
          item.target = '_blank';
          item.rel = 'noopener';
        } else {
          item.type = 'button';
          if (entry.index !== null) {
            item.addEventListener('click', () => {
              closeDropdown();
              goTo(entry.index);
            });
          } else if (setOpen) {
            // a heading without its own page only opens its subsections
            item.addEventListener('click', () => setOpen(!expanded.has(id)));
          } else {
            item.disabled = true;
          }
        }
        if (id === currentId) currentItem = item;
      }
    }
    render(outline.map((entry, id) => id).filter((id) => outline[id].parent < 0), list);

    container.appendChild(list);
    if (currentItem) {
      currentItem.classList.add('is-current');
      list.scrollTop = currentItem.offsetTop - list.clientHeight / 2;
    }
  }

  // thumbnails are kept as small JPEG blobs, so reopening is instant and cheap
  const thumbUrls = new Map();

  function fillThumbs(ov) {
    const grid = document.createElement('div');
    grid.className = 'fb-thumbs-grid';
    ov.appendChild(grid);

    const current = new Set(visiblePages());
    const queue = [];
    let running = false;
    let closed = false;

    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer.unobserve(entry.target);
        queue.push(entry.target);
      }
      runThumbs();
    }, { root: grid, rootMargin: '300px 0px' });

    async function runThumbs() {
      if (running) return;
      running = true;
      while (queue.length && !closed) {
        const item = queue.shift();
        const index = Number(item.dataset.index);
        try {
          if (!thumbUrls.has(index)) {
            const page = await pdf.getPage(index + 1);
            const canvas = await renderToCanvas(page, THUMB_WIDTH * dpr());
            const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8));
            thumbUrls.set(index, URL.createObjectURL(blob));
          }
          const img = document.createElement('img');
          img.alt = '';
          img.src = thumbUrls.get(index);
          item.querySelector('.fb-thumb-img').appendChild(img);
        } catch (e) {
          console.error('Thumbnail ' + (index + 1), e);
        }
      }
      running = false;
    }

    let currentItem = null;
    for (let i = 0; i < numPages; i++) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'fb-thumb' + (current.has(i) ? ' is-current' : '');
      item.dataset.index = i;
      item.innerHTML =
        '<span class="fb-thumb-img" style="aspect-ratio: 1 / ' + pageRatio + '"></span>' + (i + 1);
      item.addEventListener('click', () => {
        closeOverlay();
        goTo(i);
      });
      grid.appendChild(item);
      observer.observe(item);
      if (!currentItem && current.has(i)) currentItem = item;
    }
    if (currentItem) currentItem.scrollIntoView({ block: 'center' });

    ov.cleanup = () => {
      closed = true;
      observer.disconnect();
    };
  }

  contentsBtn.addEventListener('click', toggleContents);

  // ---------- zoom ----------

  function openZoom() {
    const ov = openOverlay(
      '<div class="fb-zoom-bar">' +
      '<button type="button" class="fb-zoom-out" title="Меньше"><i class="bi bi-zoom-out"></i></button>' +
      '<button type="button" class="fb-zoom-in" title="Больше"><i class="bi bi-zoom-in"></i></button>' +
      '</div><h2>стр. ' + pagesText(visiblePages()) + '</h2>');
    const area = document.createElement('div');
    area.className = 'fb-zoom-area';
    const holder = document.createElement('div');
    holder.className = 'fb-zoom-pages';
    area.appendChild(holder);
    ov.appendChild(area);

    const shown = visiblePages();
    const baseWidth = pageCssWidth();
    let level = 1; // index in ZOOM_LEVELS
    let generation = 0;

    async function draw() {
      const gen = ++generation;
      const cssWidth = baseWidth * ZOOM_LEVELS[level];
      const cssHeight = cssWidth * pageRatio;
      // keep one bitmap within MAX_CANVAS_PIXELS; CSS stretches the rest
      const pixelWidth = Math.min(cssWidth * dpr(), Math.sqrt(MAX_CANVAS_PIXELS / pageRatio));
      const centerX = (area.scrollLeft + area.clientWidth / 2) / (holder.offsetWidth || 1);
      const centerY = (area.scrollTop + area.clientHeight / 2) / (holder.offsetHeight || 1);

      const items = [];
      for (const index of shown) {
        const page = await pdf.getPage(index + 1);
        const canvas = await renderToCanvas(page, pixelWidth);
        if (gen !== generation || overlay !== ov) return;
        const item = document.createElement('div');
        item.className = 'fb-zoom-page';
        item.style.width = cssWidth + 'px';
        item.style.height = cssHeight + 'px';
        const links = document.createElement('div');
        links.className = 'fb-links';
        item.append(canvas, links);
        await buildLinks(page, links, closeOverlay);
        items.push(item);
      }
      holder.replaceChildren(...items);
      if (holder.dataset.drawn) {
        area.scrollLeft = centerX * holder.offsetWidth - area.clientWidth / 2;
        area.scrollTop = centerY * holder.offsetHeight - area.clientHeight / 2;
      } else {
        holder.dataset.drawn = '1';
        area.scrollLeft = (holder.offsetWidth - area.clientWidth) / 2;
      }
    }

    ov.querySelector('.fb-zoom-in').addEventListener('click', () => {
      if (level < ZOOM_LEVELS.length - 1) { level++; draw(); }
    });
    ov.querySelector('.fb-zoom-out').addEventListener('click', () => {
      if (level > 0) { level--; draw(); }
    });

    // drag to pan with a mouse; touch screens scroll natively
    let drag = null;
    area.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse' || e.target.closest('a')) return;
      drag = { x: e.clientX, y: e.clientY, left: area.scrollLeft, top: area.scrollTop };
      area.classList.add('is-dragging');
    });
    window.addEventListener('pointermove', onDrag);
    window.addEventListener('pointerup', endDrag);
    function onDrag(e) {
      if (!drag) return;
      area.scrollLeft = drag.left - (e.clientX - drag.x);
      area.scrollTop = drag.top - (e.clientY - drag.y);
    }
    function endDrag() {
      drag = null;
      area.classList.remove('is-dragging');
    }
    ov.cleanup = () => {
      generation++;
      window.removeEventListener('pointermove', onDrag);
      window.removeEventListener('pointerup', endDrag);
    };

    draw();
  }

  $('.fb-btn-zoom').addEventListener('click', openZoom);

  // ---------- resize ----------

  // StPageFlip recalculates its size on window resize; bitmaps follow a bit later
  let resizeTimer;
  const onResize = () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { flip.update(); onPageChanged(); }, 250);
  };
  window.addEventListener('resize', onResize);
  document.addEventListener('fullscreenchange', onResize);

  onPageChanged();
  // animate the book position only after it has been placed once
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.add('fb-animated')));
}

function pageFromHash() {
  const m = location.hash.match(/page=(\d+)/);
  return m ? parseInt(m[1], 10) : 1;
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

// ==================== Start ====================

const viewer = document.querySelector('.fb-viewer[data-pdf]');
if (viewer) initViewer(viewer);
initCovers();
