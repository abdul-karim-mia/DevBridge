/* Small progressive enhancements; all pages and content work without JavaScript. */
(() => {
  'use strict';
  const root = document.documentElement;
  root.classList.add('js');

  // Theme preference is optional; file:// and restricted browsers may disable storage.
  let saved;
  try {
    saved = localStorage.getItem('devbridge-site-theme');
  } catch {}
  const preferred =
    saved === 'light' || saved === 'dark'
      ? saved
      : matchMedia('(prefers-color-scheme: light)').matches
        ? 'light'
        : 'dark';
  const themeButton = document.querySelector('.theme-toggle');
  function setTheme(theme) {
    root.dataset.theme = theme;
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', theme === 'dark' ? '#111819' : '#f6f8f2');
    themeButton?.setAttribute(
      'aria-label',
      'Switch to ' + (theme === 'dark' ? 'light' : 'dark') + ' theme',
    );
    themeButton?.setAttribute('title', 'Switch color theme');
    if (themeButton) themeButton.textContent = theme === 'dark' ? '☼' : '◐';
  }
  setTheme(preferred);
  themeButton?.addEventListener('click', () => {
    const theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    setTheme(theme);
    try {
      localStorage.setItem('devbridge-site-theme', theme);
    } catch {}
  });

  const menu = document.querySelector('.menu-toggle');
  const nav = document.querySelector('#navigation');
  function toggleMenu(open) {
    nav?.classList.toggle('open', open);
    menu?.setAttribute('aria-expanded', String(open));
  }
  menu?.addEventListener('click', () => toggleMenu(menu.getAttribute('aria-expanded') !== 'true'));
  nav?.addEventListener('click', (event) => {
    if (event.target.closest('a')) toggleMenu(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && menu?.getAttribute('aria-expanded') === 'true') {
      toggleMenu(false);
      menu.focus();
    }
  });

  // This is a product illustration, not a live gateway or a credential form.
  const tabs = Array.from(document.querySelectorAll('[data-demo-tab]'));
  const panels = Array.from(document.querySelectorAll('[data-demo-panel]'));
  function selectDemo(name) {
    tabs.forEach((button) =>
      button.setAttribute('aria-pressed', String(button.dataset.demoTab === name)),
    );
    panels.forEach((panel) => {
      panel.hidden = panel.dataset.demoPanel !== name;
    });
  }
  tabs.forEach((button, index) => {
    button.addEventListener('click', () => selectDemo(button.dataset.demoTab));
    button.addEventListener('keydown', (event) => {
      const direction = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      if (!direction && event.key !== 'Home' && event.key !== 'End') return;
      event.preventDefault();
      const next =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? tabs.length - 1
            : (index + direction + tabs.length) % tabs.length;
      tabs[next].focus();
      selectDemo(tabs[next].dataset.demoTab);
    });
  });

  // Each guide has an independent camera position; only one may play at once.
  let activePlayback;
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  document.querySelectorAll('[data-walkthrough]').forEach((frame) => {
    const article = frame.closest('.client-walkthrough');
    const steps = Array.from(article.querySelectorAll('[data-walk-select]'));
    const indicators = Array.from(frame.querySelectorAll('.walk-progress i'));
    const prev = frame.querySelector('[data-walk-prev]');
    const next = frame.querySelector('[data-walk-next]');
    const play = frame.querySelector('[data-walk-play]');
    const counter = frame.querySelector('[data-walk-counter]');
    const title = frame.querySelector('[data-walk-title]');
    const client = article.querySelector('h3').textContent.replace(/^Connect /, '');
    const caption = frame.querySelector('.walk-caption');
    caption.setAttribute('aria-live', 'polite');
    let index = 0;
    let timer;
    function select(value) {
      index = Math.max(0, Math.min(steps.length - 1, value));
      frame.dataset.step = String(index);
      steps.forEach((step, i) => step.setAttribute('aria-pressed', String(i === index)));
      indicators.forEach((indicator, i) => indicator.classList.toggle('active', i <= index));
      counter.textContent =
        String(index + 1).padStart(2, '0') + ' / ' + String(steps.length).padStart(2, '0');
      title.textContent = steps[index].querySelector('strong').textContent;
      prev.disabled = index === 0;
      next.disabled = index === steps.length - 1;
      if (!timer) play.textContent = index === steps.length - 1 ? 'Replay' : 'Play';
    }
    function pause() {
      clearInterval(timer);
      timer = undefined;
      if (activePlayback === pause) activePlayback = undefined;
      play.setAttribute('aria-pressed', 'false');
      play.setAttribute(
        'aria-label',
        (index === steps.length - 1 ? 'Replay ' : 'Play ') + client + ' walkthrough',
      );
      play.textContent = index === steps.length - 1 ? 'Replay' : 'Play';
      caption.setAttribute('aria-live', 'polite');
    }
    function jump(value) {
      pause();
      select(value);
      pause();
    }
    steps.forEach((step, i) => step.addEventListener('click', () => jump(i)));
    prev.addEventListener('click', () => jump(index - 1));
    next.addEventListener('click', () => jump(index + 1));
    play.addEventListener('click', () => {
      if (timer) {
        pause();
        return;
      }
      if (motion.matches) return;
      activePlayback?.();
      if (index === steps.length - 1) select(0);
      activePlayback = pause;
      play.textContent = 'Pause';
      play.setAttribute('aria-pressed', 'true');
      play.setAttribute('aria-label', 'Pause ' + client + ' walkthrough');
      caption.setAttribute('aria-live', 'off');
      timer = setInterval(() => {
        if (index === steps.length - 1) {
          pause();
          return;
        }
        select(index + 1);
      }, 3800);
    });
    const updateMotion = () => {
      if (motion.matches) pause();
      play.disabled = motion.matches;
      play.title = motion.matches ? 'Use the step controls with reduced motion enabled' : '';
    };
    motion.addEventListener('change', updateMotion);
    select(0);
    updateMotion();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) activePlayback?.();
  });

  const search = document.getElementById('tool-search');
  const entries = Array.from(document.querySelectorAll('[data-tool]'));
  search?.addEventListener('input', () => {
    const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    let visible = 0;
    entries.forEach((entry) => {
      const match = words.every((word) => entry.textContent.toLowerCase().includes(word));
      entry.hidden = !match;
      if (match) visible++;
    });
    const count = document.getElementById('tool-count');
    if (count) count.textContent = visible + (visible === 1 ? ' tool' : ' tools');
    const empty = document.getElementById('tool-empty');
    if (empty) empty.hidden = visible !== 0;
  });

  // Never claim a clipboard write succeeded when permission was denied.
  document.querySelectorAll('[data-copy]').forEach((button) => {
    button.addEventListener('click', async () => {
      const source = document.getElementById(button.dataset.copy);
      if (!source) return;
      try {
        if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
        await navigator.clipboard.writeText(source.textContent);
        button.textContent = 'Copied';
      } catch {
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(source);
        selection.removeAllRanges();
        selection.addRange(range);
        button.textContent = 'Selected — copy manually';
      }
      window.setTimeout(() => {
        button.textContent = 'Copy';
      }, 2400);
    });
  });
})();
