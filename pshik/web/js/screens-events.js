window.PSH = window.PSH || {};
PSH.screens = PSH.screens || {};
PSH.actions = PSH.actions || {};
PSH.uiState = PSH.uiState || {};

(function () {
  const { toast } = PSH.ui;
  const M = PSH.model;
  PSH.uiState.events = { filter: 'all' };
  PSH.screens.events = {
    title: 'События',
    nav: 'events',
    render() {
      const f = PSH.uiState.events.filter;
      const chip = (val, label) => `<button class="chip ${f === val ? 'chip--active' : ''}" data-action="events-filter" data-val="${val}" aria-pressed="${f === val}">${label}</button>`;
      return `<div class="page page-enter">
        <div class="container">
          <div class="page-head"><div>
            <h1>События</h1>
            <p class="page-head__sub muted">Участвуй, отмечай время — и получай листики после подтверждения организатором. Бюджет каждой программы зарезервирован в контракте заранее.</p>
          </div></div>
          <div class="chips" role="group" aria-label="Фильтры афиши">
            ${chip('all', 'Все')}${chip('rewarded', 'С наградой')}${chip('week', 'Ближайшие 7 дней')}${chip('mine', 'Мои записи')}${chip('saved', 'Закладки')}
          </div>
          <div data-managed-events aria-live="polite">Загрузка…</div>
          <div class="card card--cream mt-6 row gap-4 wrap">
            <img src="assets/mascot/st-coins.webp" alt="" style="width:72px">
            <div class="grow">
              <h3>Как считаются листики</h3>
              <p class="muted small">Ставку для каждой роли указывает организатор. Минимум 30 минут за программу, до 6 часов в день, округление один раз в конце.</p>
            </div>
          </div>
        </div>
      </div>`;
    },
    mount(root) {
      const target = root.querySelector('[data-managed-events]');
      if (target) PSH.loadManagedEvents(target, PSH.uiState.events.filter);
    },
  };

  PSH.actions['events-filter'] = function (el) {
    PSH.uiState.events.filter = el.dataset.val;
    PSH.render();
  };

  PSH.actions['toggle-bookmark'] = function (el, e) {
    if (e) e.preventDefault();
    const on = M.toggleBookmark(el.dataset.key);
    toast(on ? 'Сохранено в закладки' : 'Убрано из закладок', on ? 'ok' : undefined);
    PSH.render();
  };

})();
