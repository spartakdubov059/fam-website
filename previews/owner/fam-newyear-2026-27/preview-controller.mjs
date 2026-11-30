import { previewVariants } from './preview-state.mjs';

const preview = document.querySelector('#preview');
const chooserButtons = [...document.querySelectorAll('[data-style]')];

for (const button of chooserButtons) {
  button.addEventListener('click', () => {
    const variant = previewVariants[button.dataset.style];
    if (!variant) return;

    preview.className = `preview ${variant.className}`;
    for (const choice of chooserButtons) {
      choice.setAttribute('aria-pressed', String(choice === button));
    }
    document.querySelector('#kicker').textContent = variant.kicker;
    document.querySelector('#headline').innerHTML = variant.headline;
    document.querySelector('#copy').textContent = variant.copy;
    document.querySelector('#status').textContent = `Выбран вариант: ${variant.name}`;

    const snow = document.querySelector('.snow');
    snow.replaceChildren(...Array.from({ length: 18 }, (_, index) => {
      const flake = document.createElement('span');
      flake.className = 'flake';
      flake.textContent = '✦';
      flake.style.left = `${(index * 37) % 100}%`;
      flake.style.animationDelay = `${-((index * 1.7) % 18)}s`;
      return flake;
    }));
  });
}

document.querySelector('#login').addEventListener('click', () => alert('Демо: авторизация не подключена.'));
document.querySelector('#discover').addEventListener('click', () => {
  const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  document.querySelector('#events').scrollIntoView({ behavior, block: 'center' });
});
document.querySelector('#about').addEventListener('click', () => {
  const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  document.querySelector('.note').scrollIntoView({ behavior, block: 'center' });
});

chooserButtons[0]?.click();
