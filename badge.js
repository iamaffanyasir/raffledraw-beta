// The winner's badge and the RHIC shapes, shared by the TV (main.js) and the tablet (kiosk.js),
// so both show exactly the same badge.
import { EVENT } from './event.js';
import { winnerName, roleLabel, roleColor, initials } from './backend.js';

export const RHIC = { navy900: '#081a2b', navy800: '#0d2c49', navy700: '#124166', blue: '#227ec2', teal600: '#1e9789', teal: '#23ad9e', teal300: '#7ed9cd', ink900: '#0e2233', ink600: '#3e5468', ink400: '#6b7e8f', border: '#dce6ee', surface1: '#f4f8fa' };
// The mark's outline, traced by the website (--logo-clip), in % of a 170:120 box.
export const MARK = [[69.4, 0], [85.3, 21.7], [85.9, 25.8], [99.4, 43.3], [99.4, 96.7], [98.2, 99.2], [61.2, 99.2], [34.1, 97.5], [20.6, 78.3], [9.4, 77.5],
  [0.6, 65], [0.6, 52.5], [22.4, 51.7], [18.8, 46.7], [0.6, 45.8], [1.2, 27.5], [17.1, 26.7], [17.1, 2.5], [18.8, 0]];
export function markPath(g, x, y, w, h, flip = false) {
  g.beginPath();
  MARK.forEach(([px, py], i) => { const X = x + ((flip ? 100 - px : px) / 100) * w, Y = y + (py / 100) * h; if (i) g.lineTo(X, Y); else g.moveTo(X, Y); });
  g.closePath();
}

export function ticketPath(g, w, h, cut, r) {
  g.beginPath(); g.moveTo(r, 0); g.lineTo(w - cut, 0); g.lineTo(w, cut);
  g.lineTo(w, h - r); g.quadraticCurveTo(w, h, w - r, h); g.lineTo(r, h); g.quadraticCurveTo(0, h, 0, h - r);
  g.lineTo(0, r); g.quadraticCurveTo(0, 0, r, 0); g.closePath();
}
/** Canvas font with Archivo's width axis (the website sets its headings at 110%). */
export function setFont(g, weight, size, family, stretch = 'normal') {
  g.font = `${weight} ${size}px ${family}`;
  if ('fontStretch' in g) g.fontStretch = stretch;
}


/** d: a raffle_draws row. Drawn as the winner's badge, on the inside of the coupon: a square
 *  white card with the website's cut corner, a role band across the top, the initials in the
 *  RHIC mark's shape, the name in the website's headline type, then the details. */
export function drawBadge(canvas, d, settings) {
  const winner = winnerName(d, settings.name_style).toUpperCase();
  const role = roleLabel(d.role).toUpperCase();
  const color = roleColor(d.role);
  const designation = d.winner_designation || '';
  const company = settings.show_company ? (d.winner_company || '') : '';
  const country = (d.winner_country || '').toUpperCase();
  const g = canvas.getContext('2d'), w = 1200, h = 1200, cx = w / 2;
  const spacing = (px) => { if ('letterSpacing' in g) g.letterSpacing = px; };
  const fit = (text, weight, max, maxW, family = 'Inter', stretch = 'normal') => {
    let size = max + 2; do { size -= 2; setFont(g, weight, size, family, stretch); } while (g.measureText(text).width > maxW && size > 18);
    return size;
  };
  g.clearRect(0, 0, w, h);
  ticketPath(g, w, h, 150, 30); g.save(); g.clip();
  const bg = g.createLinearGradient(0, 0, 0, h); bg.addColorStop(0, '#ffffff'); bg.addColorStop(1, RHIC.surface1);
  g.fillStyle = bg; g.fillRect(0, 0, w, h);

  // role band across the top
  const bh = 170;
  g.fillStyle = color; g.fillRect(0, 0, w, bh);
  const sh = g.createLinearGradient(0, 0, w, 0); sh.addColorStop(0, 'rgba(8,26,43,0.2)'); sh.addColorStop(1, 'rgba(255,255,255,0.08)');
  g.fillStyle = sh; g.fillRect(0, 0, w, bh);
  g.textBaseline = 'middle'; g.fillStyle = '#ffffff';
  g.textAlign = 'left'; spacing('10px'); fit(role, 800, 60, 640, 'Archivo', 'semi-expanded'); g.fillText(role, 80, bh / 2 + 2);
  g.textAlign = 'right'; spacing('6px'); g.globalAlpha = 0.85; setFont(g, 600, 30, 'Archivo', 'semi-expanded');
  g.fillText(`NO. ${String(d.draw_no).padStart(4, '0')}`, w - 190, bh / 2 + 2); g.globalAlpha = 1; spacing('0px');

  // — LUCKY WINNER —
  g.textAlign = 'center';
  g.fillStyle = RHIC.teal600; spacing('8px'); setFont(g, 600, 34, 'Archivo', 'semi-expanded');
  const ew = g.measureText('LUCKY WINNER').width;
  g.fillText('LUCKY WINNER', cx + 4, 262); spacing('0px');
  g.fillStyle = RHIC.teal; g.fillRect(cx - ew / 2 - 70, 260, 46, 4); g.fillRect(cx + ew / 2 + 30, 260, 46, 4);

  // initials in the RHIC mark's shape
  const mw = 250, mh = mw * 120 / 170, mx = cx - mw / 2, my = 312;
  markPath(g, mx + 12, my + 12, mw, mh); g.strokeStyle = RHIC.teal; g.lineWidth = 3; g.stroke();
  markPath(g, mx, my, mw, mh);
  const mg = g.createLinearGradient(mx, my, mx + mw, my + mh); mg.addColorStop(0, '#124166'); mg.addColorStop(0.55, '#1b6e96'); mg.addColorStop(1, '#23ad9e');
  g.fillStyle = mg; g.fill();
  g.fillStyle = '#ffffff'; setFont(g, 800, 74, 'Archivo', 'semi-expanded');
  g.fillText(initials(d.winner_name), mx + mw * 0.6, my + mh * 0.5 + 3);

  // the name: one line if it fits at a good size, otherwise two balanced lines
  const maxW = w - 160;
  g.fillStyle = RHIC.navy900;
  let y = 610;
  if (fit(winner, 800, 100, maxW, 'Archivo', 'semi-expanded') >= 70) { g.fillText(winner, cx, y); y += 100; }
  else {
    const words = winner.split(' '); let best = 1, bestDiff = Infinity;
    for (let i = 1; i < words.length; i++) {
      const a = words.slice(0, i).join(' '), b = words.slice(i).join(' ');
      const diff = Math.abs(g.measureText(a).width - g.measureText(b).width);
      if (diff < bestDiff) { bestDiff = diff; best = i; }
    }
    const lines = words.length > 1 ? [words.slice(0, best).join(' '), words.slice(best).join(' ')] : [winner];
    const size = Math.min(...lines.map((l) => fit(l, 800, 92, maxW, 'Archivo', 'semi-expanded')));
    setFont(g, 800, size, 'Archivo', 'semi-expanded');
    lines.forEach((l, i) => g.fillText(l, cx, 585 + i * size * 1.08));
    y = 585 + lines.length * size * 1.08 + 30;
  }
  if (designation) { g.fillStyle = RHIC.ink600; fit(designation, 400, 50, maxW); g.fillText(designation, cx, y); y += 70; }
  if (company) { g.fillStyle = RHIC.navy700; fit(company, 600, 52, maxW); g.fillText(company, cx, y); y += 70; }
  if (country) { g.fillStyle = RHIC.teal600; spacing('8px'); fit(country, 600, 34, maxW, 'Archivo', 'semi-expanded'); g.fillText(country, cx + 4, y); spacing('0px'); }

  // footer: hairline, the note between two thread dots, brand bar on the bottom edge
  g.fillStyle = RHIC.border; g.fillRect(100, h - 180, w - 200, 2);
  g.fillStyle = RHIC.ink400; fit(EVENT.collectNote, 400, 38, w - 360); g.fillText(EVENT.collectNote, cx, h - 105);
  const nw = g.measureText(EVENT.collectNote).width;
  g.fillStyle = RHIC.teal300; for (const sx of [-1, 1]) { g.beginPath(); g.arc(cx + sx * (nw / 2 + 40), h - 105, 8, 0, 7); g.fill(); }
  const bb = g.createLinearGradient(0, 0, w, 0); bb.addColorStop(0, '#124166'); bb.addColorStop(0.5, '#1b6e96'); bb.addColorStop(1, '#23ad9e');
  g.fillStyle = bb; g.fillRect(0, h - 18, w, 18);

  // the two fold creases
  for (const [x0, y0, x1, y1] of [[0, h / 2 - 12, 0, h / 2 + 12], [w / 2 - 12, 0, w / 2 + 12, 0]]) {
    const cr = g.createLinearGradient(x0, y0, x1 || x0, y1 || y0);
    cr.addColorStop(0, 'rgba(0,0,0,0)'); cr.addColorStop(0.5, 'rgba(8,26,43,0.08)'); cr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = cr;
    if (y1) g.fillRect(0, h / 2 - 12, w, 24); else g.fillRect(w / 2 - 12, 0, 24, h);
  }
  g.restore();
}

