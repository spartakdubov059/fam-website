import { previewVariants } from './preview-state.mjs';

const preview = document.querySelector('#preview');
const chooserButtons = [...document.querySelectorAll('[data-style]')];
const feedbackButtons = [...document.querySelectorAll('[data-feedback]')];

for (const button of chooserButtons) {
  button.addEventListener('click', () => {
    const variant = previewVariants[button.dataset.style];
    if (!variant) return;

    preview.className = `preview ${variant.className}`;
    for (const choice of chooserButtons) {
      choice.setAttribute('aria-pressed', String(choice === button));
    }
    document.querySelector('#kicker').textContent = variant.kicker;
    document.querySelector('#headline').textContent = variant.headline.replace(/<br\s*\/?>/gi, '\n');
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

for (const button of feedbackButtons) {
  button.addEventListener('click', () => {
    const activeChoice = chooserButtons.find((choice) => choice.getAttribute('aria-pressed') === 'true');
    const variant = previewVariants[activeChoice?.dataset.style];
    const status = document.querySelector('#owner-feedback-status');
    if (!status) return;

    switch (button.dataset.feedback) {
      case 'discuss':
        status.textContent = variant
          ? `Выбран для обсуждения вариант «${variant.name}». Это не разрешение на выпуск.`
          : 'Сначала выберите вариант для просмотра.';
        break;
      case 'revise':
        status.textContent = variant
          ? `Запрос изменений для «${variant.name}» показан только в демо; задача не отправлена.`
          : 'Сначала выберите вариант для просмотра.';
        break;
      case 'more':
        status.textContent = 'Запрос новых вариантов показан только в демо; генерация не запускалась.';
        break;
      case 'reject':
        status.textContent = 'Макет отклонён только в демо; решение не сохранено и не опубликовано.';
        break;
      default:
        status.textContent = 'Это действие не поддерживается.';
    }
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
