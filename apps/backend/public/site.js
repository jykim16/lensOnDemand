(() => {
  const screens = [...document.querySelectorAll('#lens .screen')];
  const picker = document.getElementById('picker');
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  let current = 0, timer = 0;

  const buttons = screens.map((s, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = s.dataset.name;
    b.addEventListener('click', () => { show(i); stop(); });
    picker.append(b);
    return b;
  });

  function show(i) {
    current = i;
    screens.forEach((s, j) => { s.classList.toggle('on', j === i); s.setAttribute('aria-hidden', String(j !== i)); });
    buttons.forEach((b, j) => b.setAttribute('aria-pressed', String(j === i)));
  }
  function stop() { clearInterval(timer); timer = 0; }
  function start() { if (!still.matches && !timer) timer = setInterval(() => show((current + 1) % screens.length), 4000); }

  const total = 12 * 60;
  let left = 11 * 60 + 42;
  const digits = document.getElementById('digits');
  const rail = document.getElementById('rail');
  setInterval(() => {
    if (still.matches) return;
    left = left > 0 ? left - 1 : total;
    digits.textContent = String(Math.floor(left / 60)).padStart(2, '0') + ':' + String(left % 60).padStart(2, '0');
    rail.style.setProperty('--done', ((total - left) / total * 100).toFixed(1) + '%');
  }, 1000);

  const lens = document.getElementById('lens');
  lens.addEventListener('mouseenter', stop);
  lens.addEventListener('mouseleave', start);
  still.addEventListener('change', () => (still.matches ? stop() : start()));
  show(0);
  start();
})();
