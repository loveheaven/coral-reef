// The only things drawn over the reef. On a desktop: a hint that goes away once you swim and a sound switch. On
// a touch screen only what the moment needs: up and down while you swim under water, down when you float at
// the surface, and the sound switch in the corner. One finger looks, two fingers swim and pinch zooms.
// With ?hud=0 none of it is made.
import { IS_TOUCH } from '../core/config.js';

const SPEAKER = '<path d="M4 9v6h4l5 4V5L8 9H4z"/>';
const ON = `<svg viewBox="0 0 24 24" aria-hidden="true">${SPEAKER}<path class="s" d="M16 8.5a5 5 0 0 1 0 7M18.6 6a8.5 8.5 0 0 1 0 12"/></svg>`;
const OFF = `<svg viewBox="0 0 24 24" aria-hidden="true">${SPEAKER}<path class="s" d="M16.5 9.5l5 5M21.5 9.5l-5 5"/></svg>`;
const PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="s" d="M9 5v14M15 5v14"/></svg>';
const PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="s" d="M8 5l11 7-11 7z"/></svg>';
const SWASH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="s" d="M2 16c2.5-2 4-2 6.5 0s4 2 6.5 0 4-2 6.5 0"/><path class="s" d="M2 20c2.5-2 4-2 6.5 0s4 2 6.5 0 4-2 6.5 0"/><path class="s" d="M6 10c1.8-3.5 4-5 6-5s4.2 1.5 6 5"/></svg>';
const EYE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="s" d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle class="s" cx="12" cy="12" r="2.6"/></svg>';
const CHEVRON = (up) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path class="s" d="${up ? 'M5 15l7-7 7 7' : 'M5 9l7 7 7-7'}"/></svg>`;

const el = (tag, className, html = '') => {
  const e = document.createElement(tag);
  e.className = className;
  e.innerHTML = html;
  return e;
};

/**
 * A touch button that acts the moment a finger lands on it (no waiting for the lift, no slop to fall foul of),
 * and on Enter or Space from a keyboard. The finger is the button's from then on: it never reaches the reef
 * underneath, so it can neither swim nor turn the view.
 */
function tap(button, action) {
  button.type = 'button';
  button.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    e.preventDefault();
    action();
  });
  button.addEventListener('click', (e) => { if (e.detail === 0) action(); });
  button.addEventListener('contextmenu', (e) => e.preventDefault());
  return button;
}

/** What you are doing now, as far as the controls care. */
function modeOf(swimmer) {
  if (swimmer.held) return 'start';
  return swimmer.state === 'under' ? 'under' : 'float';
}

/** The thumb controls. Everything is made once; a change of state only flips classes, and CSS does the fading. */
function createTouchControls({ root, swimmer }) {
  // the buttons: up and down in the water
  const pad = el('div', 'pad');
  const holds = [];
  const hold = (className, html, name, aria) => {
    const b = el('button', `round ctl ${className}`, html);
    b.type = 'button';
    b.setAttribute('aria-label', aria);
    const c = { b, name, pointers: new Set() };
    const sync = () => { swimmer.buttons[name] = holds.some((h) => h.name === name && h.pointers.size > 0); };
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      // a finger is held by the button it lands on anyway; a mouse (?touch on a desktop) has to be asked, or a
      // release off the button would leave it pressed
      try { b.setPointerCapture(e.pointerId); } catch { /* already gone */ }
      c.pointers.add(e.pointerId);
      b.classList.add('held');
      swimmer.release();
      sync();
    });
    const lift = (e) => {
      if (!c.pointers.delete(e.pointerId)) return;
      b.classList.toggle('held', c.pointers.size > 0);
      sync();
    };
    for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(t, lift);
    b.addEventListener('contextmenu', (e) => e.preventDefault());
    // a button that goes away mid-press lets go of what it held
    c.drop = () => { if (!c.pointers.size) return; c.pointers.clear(); b.classList.remove('held'); sync(); };
    holds.push(c);
    pad.append(b);
    return c;
  };
  const up = hold('up', CHEVRON(true), 'up', 'Swim up');
  const down = hold('down', CHEVRON(false), 'down', 'Swim down');
  root.append(pad);

  const shown = new Map();
  const show = (node, on) => {
    if (shown.get(node) === on) return;
    shown.set(node, on);
    node.classList.toggle('show', on);
    node.setAttribute('aria-hidden', String(!on));
    node.tabIndex = on ? 0 : -1;
  };
  return {
    update(mode) {
      const playing = mode !== 'start';
      show(up.b, playing && mode === 'under');
      show(down.b, playing && (mode === 'under' || mode === 'float'));
      for (const h of holds) if (!shown.get(h.b)) h.drop();
    },
  };
}

export function createHud({ swimmer, audio, overview, anim, time, weather }) {
  const root = el('div', `hud${IS_TOUCH ? ' touch' : ''}`);

  const hint = el('div', 'hint', IS_TOUCH
    ? '<b>Tap to dive in</b><span>one finger looks · two fingers swim · pinch to move in and out</span>'
    : '<b>Click to dive in</b><span>WASD swim / walk · mouse look · Space up · C down · Shift faster · swim up to break the surface</span>');
  root.append(hint);

  const sound = el('button', 'round sound', audio.muted ? OFF : ON);
  const label = () => {
    sound.innerHTML = audio.muted ? OFF : ON;
    sound.setAttribute('aria-label', audio.muted ? 'Turn sound on' : 'Turn sound off');
    sound.setAttribute('aria-pressed', String(!audio.muted));
    sound.title = `${audio.muted ? 'Sound off' : 'Sound on'} (M)`;
  };
  label();
  if (IS_TOUCH) {
    // on a touch screen it acts on touch-down, like every other button there
    tap(sound, () => { audio.toggle(); label(); });
  } else {
    sound.type = 'button';
    sound.addEventListener('click', (e) => { e.stopPropagation(); audio.toggle(); label(); sound.blur(); });
  }
  root.append(sound);
  addEventListener('keydown', (e) => { if (e.code === 'KeyM' && !e.repeat) { audio.toggle(); label(); } });

  if (overview) {
    const view = el('button', 'round overview', EYE);
    const labelView = () => {
      view.setAttribute('aria-label', overview.isActive() ? 'Back to the water' : 'Aerial overview');
      view.setAttribute('aria-pressed', String(overview.isActive()));
      view.title = `${overview.isActive() ? 'Back to the water' : 'Aerial overview'} (V) · drag look · WASD fly · E/C up/down · wheel or +/- zoom`;
    };
    labelView();
    view.type = 'button';
    view.addEventListener('click', (e) => { e.stopPropagation(); overview.toggle(); labelView(); view.blur(); });
    root.append(view);
    addEventListener('keydown', (e) => {
      if (e.code === 'KeyV' && !e.repeat) { e.preventDefault(); overview.toggle(); labelView(); }
    });
  }

  if (anim) {
    const pause = el('button', 'round anim', PAUSE);
    const labelAnim = () => {
      pause.innerHTML = anim.isActive() ? PAUSE : PLAY;
      pause.setAttribute('aria-label', anim.isActive() ? 'Pause animation' : 'Resume animation');
      pause.setAttribute('aria-pressed', String(!anim.isActive()));
      pause.title = `${anim.isActive() ? 'Pause animation' : 'Resume animation'} (B)`;
    };
    labelAnim();
    pause.type = 'button';
    pause.addEventListener('click', (e) => { e.stopPropagation(); anim.toggle(); labelAnim(); pause.blur(); });
    root.append(pause);
    addEventListener('keydown', (e) => {
      if (e.code === 'KeyB' && !e.repeat) { e.preventDefault(); anim.toggle(); labelAnim(); }
    });
  }

  const choices = el('div', 'environment-controls');
  for (const [state, className, title] of [[time, 'timebar', 'Time'], [weather, 'weatherbar', 'Weather']]) {
    if (!state) continue;
    const bar = el('div', `${className} choicebar`);
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', title);
    bar.append(el('span', 'choice-label', title));
    const buttons = state.presets.map((p, i) => {
      const b = el('button', 'chip', p.name);
      b.type = 'button';
      b.setAttribute('aria-label', `${title}: ${p.name}`);
      b.title = p.hour === undefined ? p.name : `${p.name} (${p.hour.toFixed(1)} h)`;
      b.addEventListener('click', (e) => { e.stopPropagation(); state.select(i); sync(); b.blur(); });
      bar.append(b);
      return b;
    });
    const sync = () => buttons.forEach((b, i) => {
      const on = i === state.current();
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    });
    sync();
    choices.append(bar);
  }
  root.append(choices);

  const touch = IS_TOUCH ? createTouchControls({ root, swimmer }) : null;

  // Polled five times a second and on every change of state. Nothing here reads layout, and the DOM is only
  // written when something changed.
  const refresh = () => touch?.update(modeOf(swimmer));
  if (touch) {
    setInterval(refresh, 200);
    refresh();
  }

  let started = false;
  swimmer.on((type) => {
    if (type === 'start' && !started) {
      started = true;
      // on a phone the card would sit under the thumbs: it goes as soon as you are in
      setTimeout(() => hint.classList.add('gone'), IS_TOUCH ? 0 : 5500);
      if (IS_TOUCH) fullscreenOnLift();
      requestAnimationFrame(refresh);
    } else if (type === 'teleport' || type === 'surface' || type === 'dive') refresh();
  });

  document.body.append(root);
}

/**
 * Full screen on a real touch screen, if the browser allows it. It has to be asked for on the lift of the finger:
 * a touch only counts as a user gesture then. Phones that refuse (an iPhone does) just stay as they are.
 */
function fullscreenOnLift() {
  if (!matchMedia('(pointer: coarse)').matches) return;
  const go = () => {
    removeEventListener('pointerup', go, true);
    const page = document.documentElement;
    if (document.fullscreenElement || document.webkitFullscreenElement) return;
    try {
      const asked = page.requestFullscreen ? page.requestFullscreen({ navigationUI: 'hide' }) : page.webkitRequestFullscreen?.();
      asked?.catch?.(() => {});
    } catch { /* not allowed here */ }
  };
  addEventListener('pointerup', go, true);
}
