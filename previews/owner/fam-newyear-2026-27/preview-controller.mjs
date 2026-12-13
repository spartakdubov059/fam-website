import { previewVariants } from './preview-state.mjs';

const preview = document.querySelector('#preview');
const chooserButtons = [...document.querySelectorAll('[data-style]')];
const feedbackButtons = [...document.querySelectorAll('[data-feedback]')];
const feedbackActions = Object.freeze({
  discuss: 'selected_for_discussion',
  revise: 'request_revision',
  more: 'request_new_variants',
  reject: 'reject_update',
});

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

    const action = feedbackActions[button.dataset.feedback];
    if (!action) { status.textContent = 'Это действие не поддерживается.'; return; }
    if (['selected_for_discussion', 'request_revision'].includes(action) && !variant) {
      status.textContent = 'Сначала выберите вариант для просмотра.';
      return;
    }

    const receipt = {
      schema_version: 'fam.owner-feedback.v1',
      scope: 'FAM_CURRENT',
      action,
      variant_id: ['selected_for_discussion', 'request_revision'].includes(action) ? activeChoice.dataset.style : null,
      preview_revision: document.documentElement.dataset.previewRevision,
      intent: 'owner_review_request',
      authenticated_owner: false,
      release_authorization: false,
      requires_owner_confirmation_via_trusted_channel: true,
      network_submission: false,
    };
    const output = document.querySelector('#owner-feedback-receipt');
    const copyButton = document.querySelector('#copy-owner-feedback');
    output.value = JSON.stringify(receipt, null, 2);
    output.hidden = false;
    copyButton.hidden = false;
    status.textContent = `Квитанция создана для версии ${receipt.preview_revision}. Она не является подтверждением владельца или разрешением на выпуск.`;
  });
}

document.querySelector('#copy-owner-feedback').addEventListener('click', async () => {
  const output = document.querySelector('#owner-feedback-receipt');
  const status = document.querySelector('#owner-feedback-status');
  try {
    await navigator.clipboard.writeText(output.value);
    status.textContent = 'Квитанция скопирована локально. Передайте её Боссу через доверенный канал для подтверждения.';
  } catch {
    output.focus();
    output.select();
    status.textContent = 'Автокопирование недоступно. Текст квитанции можно выделить и скопировать вручную.';
  }
});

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
