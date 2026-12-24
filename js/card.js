/*
 * Roll-off Rush — the dispatcher card: a 1200x630 picture of a player's
 * progress, drawn in their own browser so nothing is uploaded until they
 * choose to share it. The size suits link previews and LinkedIn posts.
 */
{
  const W = 1200, H = 630;
  const FONT = 'Archivo, system-ui, sans-serif';
  const GOLD = '#ffc94d';

  function star(ctx, cx, cy, r, filled) {
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      const rr = i % 2 ? r * 0.45 : r;
      ctx.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
    }
    ctx.closePath();
    if (filled) { ctx.fillStyle = GOLD; ctx.fill(); }
    else { ctx.lineWidth = 2.5; ctx.strokeStyle = 'rgb(255 255 255 / .35)'; ctx.stroke(); }
  }

  function wrap(ctx, text, maxWidth) {
    const lines = [];
    let line = '';
    for (const word of text.split(' ')) {
      const trial = line ? line + ' ' + word : word;
      if (line && ctx.measureText(trial).width > maxWidth) { lines.push(line); line = word; } else line = trial;
    }
    lines.push(line);
    return lines;
  }

  function fit(ctx, text, maxWidth) {
    if (ctx.measureText(text).width <= maxWidth) return text;
    let t = text;
    while (t.length > 1 && ctx.measureText(t + '…').width > maxWidth) t = t.slice(0, -1);
    return t.trimEnd() + '…';
  }

  /*
   * card: { rank, stars, maxStars, facts: [text], rows: [{ name, note, stars }], host }
   * Draws onto the canvas and returns it.
   */
  function draw(canvas, card) {
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('This browser cannot draw the dispatcher card (no 2D canvas)');
    ctx.fillStyle = '#1d4f91';
    ctx.fillRect(0, 0, W, H);
    ctx.textBaseline = 'alphabetic';

    // left: who you are
    const L = 64, LW = 470;
    ctx.fillStyle = '#e07b24';
    ctx.beginPath();
    ctx.moveTo(L, 62); ctx.lineTo(L + 44, 62); ctx.lineTo(L + 38, 90); ctx.lineTo(L + 6, 90);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = 'rgb(255 255 255 / .85)';
    ctx.font = '600 26px ' + FONT;
    ctx.fillText('Roll-off Rush · dispatcher card', L + 58, 86);

    ctx.fillStyle = '#fff';
    ctx.font = '800 84px ' + FONT;
    let y = 190;
    for (const line of wrap(ctx, card.rank, LW).slice(0, 2)) { ctx.fillText(line, L - 3, y); y += 84; }

    y -= 20;
    star(ctx, L + 20, y - 13, 22, true);
    ctx.fillStyle = '#fff';
    ctx.font = '800 40px ' + FONT;
    ctx.fillText(card.stars + ' of ' + card.maxStars + ' stars', L + 54, y);

    // facts as pills, wrapping
    ctx.font = '600 23px ' + FONT;
    let px = L, py = y + 34;
    for (const f of card.facts) {
      const w = ctx.measureText(f).width + 32;
      if (px > L && px + w > L + LW) { px = L; py += 52; }
      if (py + 42 > H - 76) break; // never run into the footer
      ctx.fillStyle = 'rgb(255 255 255 / .14)';
      ctx.beginPath();
      ctx.roundRect(px, py, w, 42, 21);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.fillText(f, px + 16, py + 29);
      px += w + 10;
    }

    ctx.fillStyle = 'rgb(255 255 255 / .85)';
    ctx.font = '600 24px ' + FONT;
    ctx.fillText('Play free at ' + card.host, L, H - 44);

    // right: the boards
    const X = 580, Y = 52, PW = W - X - 56, PH = H - 2 * Y;
    ctx.fillStyle = '#172234';
    ctx.beginPath();
    ctx.roundRect(X, Y, PW, PH, 22);
    ctx.fill();
    const rowH = Math.min(104, (PH - 28) / card.rows.length);
    const top = Y + (PH - rowH * card.rows.length) / 2;
    card.rows.forEach((r, i) => {
      const cy = top + rowH * i + rowH / 2;
      if (i) {
        ctx.fillStyle = 'rgb(255 255 255 / .1)';
        ctx.fillRect(X + 28, top + rowH * i, PW - 56, 1);
      }
      const textW = PW - 56 - 150;
      ctx.fillStyle = '#fff';
      ctx.font = '800 25px ' + FONT;
      ctx.fillText(fit(ctx, r.name, textW), X + 28, cy - 3);
      ctx.fillStyle = '#9fabbb';
      ctx.font = '600 20px ' + FONT;
      ctx.fillText(fit(ctx, r.note, textW), X + 28, cy + 25);
      for (let s = 0; s < 3; s++) star(ctx, X + PW - 28 - 17 - (2 - s) * 44, cy, 17, s < r.stars);
    });
    return canvas;
  }

  function toBlob(canvas) {
    return new Promise((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The browser could not turn the dispatcher card into a PNG'))), 'image/png');
    });
  }

  // The card uses the game's own font; wait for it so the picture matches the page.
  function fontsReady() {
    if (!document.fonts || !document.fonts.load) return Promise.resolve();
    return Promise.all(['600 24px Archivo', '800 84px Archivo'].map((f) => document.fonts.load(f))).catch(() => { /* offline: the system font is used */ });
  }

  window.DispatchCard = { W, H, draw, toBlob, fontsReady };
}
