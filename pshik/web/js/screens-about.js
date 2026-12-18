PSH.screens.about = {
  title: 'О системе', nav: 'home',
  render() {
    return `<div class="page page-enter"><div class="container">
      <h1>Как устроен «Пшик»</h1>
      <div class="steps">
        <article class="card"><h3>Участие</h3><p>Выберите событие и роль. На месте покажите организатору свой QR-код.</p></article>
        <article class="card"><h3>Начисления</h3><p>Если у роли есть ставка, заполните и подпишите табель. После проверки начисление появится в истории кошелька.</p></article>
        <article class="card"><h3>Заказы</h3><p>Оплатите корзину листиками. Адрес выдачи указан в заказе. При получении покажите QR-код студента.</p></article>
      </div>
      <a class="btn btn--soft mt-4" href="#/support">Поддержка</a>
    </div></div>`;
  },
};
