/* ==========================================================================
   «Пшик» · исходные данные учебной сети.
   Один источник правды для параметров в контракте (ставки, места, бюджеты,
   товары) и для их описания на сайте. Даты программ задаются смещением
   в днях от запуска сети в этом браузере, поэтому афиша всегда актуальна.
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

  const programs = [
    {
      key: 'school',
      title: 'Школа прототипирования · поток 2',
      short: 'Школа прототипирования',
      cover: 'assets/img/cover-school.webp',
      shape: 'tall',
      place: 'ул. Мира, 19 · лаб. 302',
      organizer: 'Проектная лаборатория ИРИТ–РТФ',
      teaser: 'Два дня: быстрый прототип, сборка и питч. Роли посетителя и волонтёра.',
      rate: [0, 6, 10, 14],
      seats: [0, 30, 2, 0],
      days: [
        { offset: 12, from: '10:00', to: '13:00', title: 'День 1 · Быстрый прототип' },
        { offset: 13, from: '10:00', to: '13:00', title: 'День 2 · Сборка и питч' },
      ],
    },
    {
      key: 'science',
      title: 'Неделя науки ИРИТ–РТФ',
      short: 'Неделя науки',
      cover: 'assets/img/cover-science.webp',
      shape: 'wide',
      place: 'Главный корпус · атриум',
      organizer: 'Научное общество ИРИТ–РТФ',
      teaser: 'Стенды, лекции и демо-зоны. Нужны ведущие стендов и волонтёры.',
      rate: [0, 6, 10, 14],
      seats: [0, 30, 4, 2],
      days: [
        { offset: 6, from: '14:00', to: '17:00', title: 'Открытие и стенды' },
        { offset: 7, from: '14:00', to: '17:00', title: 'Лекции лабораторий' },
        { offset: 8, from: '14:00', to: '17:00', title: 'Демо-зона' },
        { offset: 9, from: '14:00', to: '17:00', title: 'Защиты и награждение' },
      ],
    },
    {
      key: 'opendoors',
      title: 'День открытых дверей',
      short: 'День открытых дверей',
      cover: 'assets/img/cover-opendoors.webp',
      shape: 'default',
      place: 'ул. Мира, 19',
      organizer: 'Приёмная комиссия ИРИТ–РТФ',
      teaser: 'Помощь с навигацией и площадками для абитуриентов.',
      rate: [0, 0, 10, 0],
      seats: [0, 0, 12, 0],
      days: [{ offset: 11, from: '10:00', to: '14:00', title: 'Встреча абитуриентов' }],
    },
    {
      key: 'volunteer',
      title: 'Ярмарка волонтёров',
      short: 'Ярмарка волонтёров',
      cover: 'assets/img/cover-volunteer.webp',
      shape: 'default',
      place: 'Столовая «Тёплый угол»',
      organizer: 'Волонтёрский центр УрФУ',
      teaser: 'Стойки клубов, сбор коробок и раздача мерча.',
      rate: [0, 0, 10, 0],
      seats: [0, 0, 4, 0],
      days: [{ offset: 4, from: '11:00', to: '17:00', title: 'Ярмарка' }],
    },
    {
      key: 'quest', hidden: true,
      title: 'Квест «Пшик-старт»',
      short: 'Квест «Пшик-старт»',
      cover: 'assets/img/cover-quest.webp',
      shape: 'tall',
      place: 'Атриум · точка сбора',
      organizer: 'Студенческий совет ИРИТ–РТФ',
      teaser: 'Маршрут по кампусу с загадками про институт. Команды до 5 человек.',
      rate: [0, 6, 0, 0],
      seats: [0, 50, 0, 0],
      days: [{ offset: 3, from: '12:00', to: '14:00', title: 'Маршрут по кампусу' }],
    },
    {
      key: 'hackathon',
      title: 'Хакатон «Синтез»',
      short: 'Хакатон «Синтез»',
      cover: 'assets/img/cover-hackathon.webp',
      shape: 'wide',
      place: 'Инженерный парк · ул. Мира, 23',
      organizer: 'Клуб разработчиков ИРИТ–РТФ',
      teaser: 'Два дня разработки. Нужны ведущие треков и волонтёры-таймкиперы.',
      rate: [0, 0, 10, 14],
      seats: [0, 0, 4, 6],
      days: [
        { offset: 17, from: '10:00', to: '16:00', title: 'Старт и разработка' },
        { offset: 18, from: '10:00', to: '16:00', title: 'Финал и демо' },
      ],
    },
  ];

  // Анонсы без начисления PSH (вне контракта).
  const announcements = [
    {
      key: 'lecture',
      title: 'Лекция «Как устроен геймдев»',
      cover: 'assets/img/cover-external.webp',
      shape: 'default',
      place: 'Клуб «Пин» · ул. Белинского, 32',
      organizer: 'Студия «Багряный лист»',
      teaser: 'Внешний анонс партнёра. Участие без начисления PSH.',
      day: { offset: 8, from: '18:30', to: '20:00' },
    },
  ];

  const items = [
    {
      key: 'lunch', hidden: true, title: 'Обед «Полдник»', img: 'assets/img/prod-lunch.webp', sector: 0,
      price: 0, check: 25000, stock: 20,
      place: 'Столовая «Тёплый угол» · окно 2', schedule: 'Выдача 12:00–15:00',
      desc: 'Салат, суп, горячее и компот. Часть чека оплачивается листиками: 1 PSH = 1 ₽ скидки.',
      returns: 'Возврат обеими частями: PSH на кошелёк, рубли на кассе.',
    },
    {
      key: 'coffee', title: 'Кофе Americano', img: 'assets/img/prod-coffee.webp', sector: 0,
      price: 10, check: 0, stock: 80,
      place: 'Столовая «Тёплый угол» · кофе-пойнт', schedule: 'Выдача весь день',
      desc: 'Средняя порция 250 мл. Полная оплата PSH.', returns: 'Возврат до получения напитка.',
    },
    {
      key: 'stickers', title: 'Стикерпак «Листик»', img: 'assets/img/prod-stickers.webp', sector: 1,
      price: 20, check: 0, stock: 40,
      place: 'Магазин «Копейка» · ул. Мира, 19', schedule: 'Выдача 10:00–18:00',
      desc: '12 виниловых стикеров с Листиком и его настроениями.', returns: 'Возврат в течение 14 дней, если упаковка не вскрыта.',
    },
    {
      key: 'hoodie', title: 'Худи «Пшик»', img: 'assets/img/prod-hoodie.svg', sector: 1,
      price: 60, check: 0, stock: 12,
      place: 'Магазин «Копейка» · ул. Мира, 19', schedule: 'Выдача 10:00–18:00',
      desc: 'Тёмно-зелёное худи с вышитым листиком. Размеры S–XL.', returns: 'Обмен размера в течение 14 дней.',
    },
    {
      key: 'workshop', title: 'Мастер-класс «Паяльник»', img: 'assets/img/prod-workshop.svg', sector: 2,
      price: 40, check: 0, stock: 6,
      place: 'Клуб «Фаблаб» · ауд. 118', schedule: 'Суббота, 15:00',
      desc: 'Собери свой светящийся брелок. Материалы включены.', returns: 'Возврат при отмене занятия клубом.',
    },
    {
      key: 'ticket', title: 'Билет «Ночь науки»', img: 'assets/img/prod-ticket.svg', sector: 2,
      price: 15, check: 0, stock: 30,
      place: 'Касса «Инженерного парка»', schedule: 'Вечер пятницы, 19:00',
      desc: 'Вход на все площадки фестиваля.', returns: 'Возврат за два дня до события.',
    },
    {
      key: 'mug', title: 'Кружка «Пшик»', img: 'assets/img/prod-mug.svg', sector: 1,
      price: 25, check: 0, stock: 0,
      place: 'Магазин «Копейка» · ул. Мира, 19', schedule: 'Пополнение ожидается',
      desc: 'Керамическая кружка с листиком.', returns: '—',
    },
    {key:'nki', unlimited:true, title:'НКИ', img:'assets/img/prod-certificate.svg', sector:2, price:300, check:0, stock:10,
      place:'Партнёр кампуса', schedule:'По согласованию', desc:'Именное право НКИ.', returns:'По правилам возврата заказов каталога.'},
  ];

  return {
    chainId: 734903,
    networkName: 'Учебная сеть «Пшик»',
    timezone: 'Asia/Yekaterinburg',
    mint: 20000,
    welcome: 164,
    roles: ROLES,
    council: ['Совет · проректор', 'Совет · директор ИРИТ–РТФ', 'Совет · студсовет', 'Совет · профком'],
    organizerName: 'Организатор программ',
    partnerName: 'Партнёр кампуса',
    peers: [
      { name: 'Кристина Шевченко', short: 'Кристина Ш.', group: 'ИСТб-2403', grant: 300 },
      { name: 'Артём Волков', short: 'Артём В.', group: 'ИСТб-2401', grant: 300 },
    ],
    sectors: ['Столовая', 'Магазины', 'Клубы и услуги'],
    programs,
    announcements,
    items,
  };
});
