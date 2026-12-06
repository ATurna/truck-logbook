// Proof-of-concept truck driver logbook (record of duty status).
// All data lives in localStorage; there is no backend.

type Status = 'OFF' | 'SB' | 'D' | 'ON';

interface LogEvent {
  id: string;
  status: Status;
  time: number; // epoch ms when this status began
  location: string;
  note: string;
}

interface Profile {
  driver: string;
  truck: string;
  carrier: string;
}

interface State {
  profile: Profile;
  events: LogEvent[];
}

interface Segment {
  status: Status;
  start: number;
  end: number;
}

const STATUSES: Status[] = ['OFF', 'SB', 'D', 'ON'];
const LABEL: Record<Status, string> = {
  OFF: 'Off Duty',
  SB: 'Sleeper Berth',
  D: 'Driving',
  ON: 'On Duty',
};
const COLOR: Record<Status, string> = { OFF: '#6b7280', SB: '#7c3aed', D: '#16a34a', ON: '#d97706' };

const MIN = 60_000;
const HOUR = 60 * MIN;
const STORAGE_KEY = 'truck-logbook-v1';

// Simplified US FMCSA property-carrying limits.
const LIMITS = {
  drive: 11 * HOUR,
  window: 14 * HOUR,
  breakAfter: 8 * HOUR,
  breakLen: 30 * MIN,
  reset: 10 * HOUR,
  cycle: 70 * HOUR,
  cycleDays: 8,
};

// ---------- state ----------

function load(): State {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw) as State;
  } catch {
    /* fall through to empty state */
  }
  return { profile: { driver: '', truck: '', carrier: '' }, events: [] };
}

const state: State = load();
let viewDay = startOfDay(Date.now());

function save(): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function uid(): string {
  return Math.random().toString(36).slice(2, 10);
}

function addEvent(status: Status, time: number, location = '', note = ''): void {
  state.events.push({ id: uid(), status, time, location, note });
  state.events.sort((a, b) => a.time - b.time);
  save();
  render();
}

// ---------- time helpers ----------

function startOfDay(t: number): number {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

function addDays(dayStart: number, n: number): number {
  const d = new Date(dayStart);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).getTime();
}

function fmtDuration(ms: number): string {
  const neg = ms < 0;
  const total = Math.round(Math.abs(ms) / MIN);
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${neg ? '-' : ''}${h}:${String(m).padStart(2, '0')}`;
}

function fmtTime(t: number): string {
  return new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function toLocalInput(t: number): string {
  const offset = new Date(t).getTimezoneOffset() * MIN;
  return new Date(t - offset).toISOString().slice(0, 16);
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

// ---------- log math ----------

/** Turn the event list into continuous segments up to `until`, merging repeats. */
function buildSegments(events: LogEvent[], until: number): Segment[] {
  const segs: Segment[] = [];
  events.forEach((e, i) => {
    const end = Math.min(i + 1 < events.length ? events[i + 1].time : until, until);
    if (end <= e.time) return;
    const prev = segs[segs.length - 1];
    if (prev && prev.status === e.status && prev.end === e.time) prev.end = end;
    else segs.push({ status: e.status, start: e.time, end });
  });
  return segs;
}

function clip(segs: Segment[], from: number, to: number): Segment[] {
  return segs
    .filter((s) => s.end > from && s.start < to)
    .map((s) => ({ ...s, start: Math.max(s.start, from), end: Math.min(s.end, to) }));
}

const isRest = (s: Status) => s === 'OFF' || s === 'SB';

interface Clocks {
  driveLeft: number;
  windowLeft: number;
  breakLeft: number;
  cycleLeft: number;
}

function computeClocks(segs: Segment[], now: number): Clocks {
  // Find the end of the most recent 10+ hour rest (OFF/SB combined).
  let resetEnd = -Infinity;
  let restStart: number | null = null;
  for (const s of segs) {
    if (isRest(s.status)) {
      if (restStart === null) restStart = s.start;
      if (s.end - restStart >= LIMITS.reset) resetEnd = s.end;
    } else {
      restStart = null;
    }
  }

  const shift = segs.filter((s) => s.start >= resetEnd || s.end > resetEnd);
  let driving = 0;
  let shiftStart: number | null = null;
  let sinceBreak = 0;
  let interruption = 0;
  for (const s of shift) {
    const start = Math.max(s.start, resetEnd);
    const dur = s.end - start;
    if (!isRest(s.status) && shiftStart === null) shiftStart = start;
    if (s.status === 'D') {
      driving += dur;
      sinceBreak += dur;
      interruption = 0;
    } else {
      interruption += dur;
      if (interruption >= LIMITS.breakLen) sinceBreak = 0;
    }
  }

  const cycleFrom = now - LIMITS.cycleDays * 24 * HOUR;
  const cycleUsed = clip(segs, cycleFrom, now)
    .filter((s) => !isRest(s.status))
    .reduce((sum, s) => sum + (s.end - s.start), 0);

  return {
    driveLeft: LIMITS.drive - driving,
    windowLeft: shiftStart === null ? LIMITS.window : LIMITS.window - (now - shiftStart),
    breakLeft: LIMITS.breakAfter - sinceBreak,
    cycleLeft: LIMITS.cycle - cycleUsed,
  };
}

// ---------- rendering ----------

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function renderStatusButtons(current: Status | null): void {
  const box = $('status-buttons');
  box.innerHTML = STATUSES.map(
    (s) => `<button class="s-${s}${s === current ? ' active' : ''}" data-status="${s}">${LABEL[s]}</button>`,
  ).join('');
}

function renderClocks(c: Clocks): void {
  const items: [string, number, number][] = [
    ['Available driving', Math.min(c.driveLeft, c.windowLeft, c.breakLeft, c.cycleLeft), LIMITS.drive],
    ['11-hr drive limit', c.driveLeft, LIMITS.drive],
    ['14-hr duty window', c.windowLeft, LIMITS.window],
    ['Until 30-min break', c.breakLeft, LIMITS.breakAfter],
    ['70-hr / 8-day cycle', c.cycleLeft, LIMITS.cycle],
  ];
  $('clocks').innerHTML = items
    .map(([name, left, max]) => {
      const pct = Math.max(0, Math.min(100, (left / max) * 100));
      const cls = left < 0 ? 'bad' : left < HOUR ? 'warn' : '';
      return `<div class="clock ${cls}">
        <div class="name">${name}</div>
        <div class="value">${left < 0 ? 'Over ' + fmtDuration(-left) : fmtDuration(left)}</div>
        <div class="bar"><span style="width:${pct}%"></span></div>
      </div>`;
    })
    .join('');
}

const SHORT: Record<Status, string> = { OFF: 'OFF', SB: 'SB', D: 'D', ON: 'ON' };

/** Phones get a narrower drawing with short labels so the full day fits without scrolling. */
const isCompact = () => window.matchMedia('(max-width: 640px)').matches;

function renderGrid(daySegs: Segment[], dayStart: number, dayEnd: number): void {
  const compact = isCompact();
  const total = compact ? 420 : 1000; // drawing width in SVG units
  const left = compact ? 32 : 110;
  const right = compact ? 44 : 70;
  const width = total - left - right;
  const top = 20;
  const rowH = compact ? 36 : 40;
  const font = compact ? 11 : 13;
  const span = dayEnd - dayStart;
  const x = (t: number) => left + ((t - dayStart) / span) * width;
  const y = (s: Status) => top + STATUSES.indexOf(s) * rowH + rowH / 2;

  let svg = '';
  // Rows and labels
  STATUSES.forEach((s, i) => {
    svg += `<rect x="${left}" y="${top + i * rowH}" width="${width}" height="${rowH}" fill="${i % 2 ? '#f9fafb' : '#fff'}" stroke="#d1d5db"/>`;
    svg += `<text x="${left - 8}" y="${top + i * rowH + rowH / 2 + 4}" text-anchor="end" font-size="${font}" fill="${COLOR[s]}" font-weight="600">${compact ? SHORT[s] : LABEL[s]}</text>`;
  });
  // Hour lines and quarter ticks
  for (let h = 0; h <= 24; h++) {
    const hx = left + (h / 24) * width;
    svg += `<line x1="${hx}" y1="${top}" x2="${hx}" y2="${top + 4 * rowH}" stroke="#9ca3af" stroke-width="${h % 12 ? 0.6 : 1.4}"/>`;
    const label = h === 0 || h === 24 ? 'M' : h === 12 ? 'N' : String(h % 12);
    if (!compact || h % 2 === 0) {
      svg += `<text x="${hx}" y="${top - 6}" text-anchor="middle" font-size="11" fill="#6b7280">${label}</text>`;
    }
    if (h < 24) {
      for (let q = 1; q < 4; q++) {
        const qx = hx + (q / 96) * width;
        const len = q === 2 ? (compact ? 7 : 10) : compact ? 4 : 6;
        for (let r = 0; r < 4; r++) {
          svg += `<line x1="${qx}" y1="${top + r * rowH}" x2="${qx}" y2="${top + r * rowH + len}" stroke="#d1d5db"/>`;
        }
      }
    }
  }
  // Duty status line
  if (daySegs.length) {
    let d = `M${x(daySegs[0].start)},${y(daySegs[0].status)}`;
    for (const s of daySegs) d += ` V${y(s.status)} H${x(s.end)}`;
    svg += `<path d="${d}" fill="none" stroke="#111827" stroke-width="3" stroke-linejoin="round"/>`;
  }
  // Totals per row
  let grand = 0;
  STATUSES.forEach((s, i) => {
    const rowTotal = daySegs.filter((g) => g.status === s).reduce((sum, g) => sum + g.end - g.start, 0);
    grand += rowTotal;
    svg += `<text x="${total - right + 6}" y="${top + i * rowH + rowH / 2 + 4}" font-size="${font}" font-weight="600">${fmtDuration(rowTotal)}</text>`;
  });
  svg += `<text x="${total - right + 6}" y="${top + 4 * rowH + 18}" font-size="${font - 1}" fill="#6b7280">= ${fmtDuration(grand)}</text>`;
  const grid = $<HTMLElement>('grid');
  grid.setAttribute('viewBox', `0 0 ${total} ${top + 4 * rowH + 25}`);
  grid.innerHTML = svg;
}

function renderEvents(dayStart: number, dayEnd: number): void {
  const rows = state.events
    .filter((e) => e.time >= dayStart && e.time < dayEnd)
    .map(
      (e) => `<tr>
        <td class="c-time">${fmtTime(e.time)}</td>
        <td class="c-status"><span class="pill" style="background:${COLOR[e.status]}">${LABEL[e.status]}</span></td>
        <td class="c-loc">${esc(e.location)}</td>
        <td class="c-note">${esc(e.note)}</td>
        <td class="c-del"><button data-delete="${e.id}" title="Delete entry" aria-label="Delete entry">✕</button></td>
      </tr>`,
    );
  $('events-body').innerHTML = rows.length
    ? rows.join('')
    : `<tr><td colspan="5" class="muted">No status changes on this day.</td></tr>`;
}

function render(): void {
  const now = Date.now();
  const segs = buildSegments(state.events, now);
  const last = state.events.filter((e) => e.time <= now).pop() ?? null;

  $('current-status').textContent = last ? LABEL[last.status] : 'No entries yet';
  $('current-status').style.color = last ? COLOR[last.status] : '';
  $('current-since').textContent = last ? `since ${fmtTime(last.time)} (${fmtDuration(now - last.time)})` : '';
  renderStatusButtons(last?.status ?? null);
  renderClocks(computeClocks(segs, now));

  const dayEnd = addDays(viewDay, 1);
  $('day-title').textContent = new Date(viewDay).toLocaleDateString([], {
    weekday: 'short',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
  renderGrid(clip(segs, viewDay, dayEnd), viewDay, dayEnd);
  renderEvents(viewDay, dayEnd);
}

// ---------- demo data ----------

function loadDemo(): void {
  const today = startOfDay(Date.now());
  const y = addDays(today, -1);
  const at = (day: number, h: number, m = 0) => day + h * HOUR + m * MIN;
  const demo: [Status, number, string, string][] = [
    ['OFF', at(y, 0), 'Joplin, MO', ''],
    ['ON', at(y, 5, 30), 'Joplin, MO', 'Pre-trip inspection'],
    ['D', at(y, 6), 'Joplin, MO', 'Depart with load #4471'],
    ['ON', at(y, 10, 15), 'Oklahoma City, OK', 'Fuel'],
    ['D', at(y, 10, 45), 'Oklahoma City, OK', ''],
    ['OFF', at(y, 13), 'Amarillo, TX', 'Lunch'],
    ['D', at(y, 13, 30), 'Amarillo, TX', ''],
    ['ON', at(y, 16, 30), 'Tucumcari, NM', 'Post-trip inspection'],
    ['SB', at(y, 17), 'Tucumcari, NM', ''],
    ['ON', at(today, 4), 'Tucumcari, NM', 'Pre-trip inspection'],
    ['D', at(today, 4, 30), 'Tucumcari, NM', ''],
    ['ON', at(today, 8, 30), 'Albuquerque, NM', 'Fuel + scale'],
    ['D', at(today, 9), 'Albuquerque, NM', ''],
    ['OFF', at(today, 12), 'Gallup, NM', '30-min break'],
    ['D', at(today, 12, 30), 'Gallup, NM', ''],
    ['ON', at(today, 15, 30), 'Flagstaff, AZ', 'Unload'],
    ['OFF', at(today, 17), 'Flagstaff, AZ', 'Done for the day'],
  ];
  const now = Date.now();
  state.events = demo
    .filter(([, t]) => t <= now)
    .map(([status, time, location, note]) => ({ id: uid(), status, time, location, note }));
  if (!state.profile.driver) state.profile = { driver: 'Sam Rivera', truck: '1042', carrier: 'Demo Freight LLC' };
  save();
  initProfile();
  viewDay = today;
  render();
}

// ---------- wiring ----------

function initProfile(): void {
  (['driver', 'truck', 'carrier'] as const).forEach((k) => {
    const input = $<HTMLInputElement>(k);
    input.value = state.profile[k];
    input.oninput = () => {
      state.profile[k] = input.value;
      save();
    };
  });
}

function init(): void {
  initProfile();

  $<HTMLSelectElement>('entry-status').innerHTML = STATUSES.map((s) => `<option value="${s}">${LABEL[s]}</option>`).join('');
  $<HTMLInputElement>('entry-time').value = toLocalInput(Date.now());

  $('status-buttons').addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('button[data-status]');
    if (!btn) return;
    const loc = $<HTMLInputElement>('entry-location').value.trim();
    addEvent(btn.dataset.status as Status, Date.now(), loc);
  });

  $<HTMLFormElement>('entry-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const time = new Date($<HTMLInputElement>('entry-time').value).getTime();
    if (Number.isNaN(time)) return;
    addEvent(
      $<HTMLSelectElement>('entry-status').value as Status,
      time,
      $<HTMLInputElement>('entry-location').value.trim(),
      $<HTMLInputElement>('entry-note').value.trim(),
    );
    $<HTMLInputElement>('entry-note').value = '';
    viewDay = startOfDay(time);
    render();
  });

  $('events-body').addEventListener('click', (ev) => {
    const id = (ev.target as HTMLElement).closest<HTMLButtonElement>('button[data-delete]')?.dataset.delete;
    if (!id) return;
    state.events = state.events.filter((e) => e.id !== id);
    save();
    render();
  });

  $('prev-day').onclick = () => {
    viewDay = addDays(viewDay, -1);
    render();
  };
  $('next-day').onclick = () => {
    viewDay = addDays(viewDay, 1);
    render();
  };
  $('today').onclick = () => {
    viewDay = startOfDay(Date.now());
    render();
  };
  $('demo').onclick = () => {
    if (!state.events.length || confirm('Replace your entries with demo data?')) loadDemo();
  };
  $('clear').onclick = () => {
    if (!confirm('Delete all log entries and profile info?')) return;
    state.events = [];
    state.profile = { driver: '', truck: '', carrier: '' };
    save();
    initProfile();
    render();
  };
  $('export').onclick = () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `logbook-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  if (!state.events.length) loadDemo();
  render();
  setInterval(render, 30_000); // keep clocks ticking
  // Redraw the grid when crossing the phone/desktop breakpoint (e.g. rotating a phone).
  window.matchMedia('(max-width: 640px)').addEventListener('change', render);
}

init();
