/* ==========================================================================
   «Пшик» · настройки учебной сети. Данные событий и каталога хранит сервер.
   Работает в браузере (window/worker: PSH.seed) и в Node (module.exports).
   ========================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.PSH = root.PSH || {}).seed = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const ROLES = [
    null,
    { key: 'guest', name: 'Посетитель', duties: 'Участвовать в сессиях и выполнять задания программы.' },
    { key: 'volunteer', name: 'Волонтёр', duties: 'Готовить площадку, встречать гостей, помогать участникам.' },
    { key: 'host', name: 'Ведущий', duties: 'Вести сессии, треки или стенды и отвечать за итог.' },
  ];

  return {
    chainId: 734903,
    networkName: 'Учебная сеть «Пшик»',
    timezone: 'Asia/Yekaterinburg',
    mint: 20000,
    welcome: 0,
    roles: ROLES,
    council: ['Совет · проректор', 'Совет · директор ИРИТ–РТФ', 'Совет · студсовет', 'Совет · профком'],
    organizerName: 'Организатор программ',
    partnerName: 'Партнёр кампуса',
    peers: [],
    sectors: ['Столовая', 'Магазины', 'Клубы и услуги'],
    programs: [],
    announcements: [],
    items: [],
  };
});
