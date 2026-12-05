"""Сквозная проверка собранного сайта в Chrome (необязательно, нужен Python + Playwright).

    pnpm build && pnpm preview          # в отдельном терминале
    python3 scripts/e2e.py [http://127.0.0.1:4173/] [путь к chrome]

Сценарий: первый запуск сети, создание кошелька, перевод, заказы (кофе и обед
со смешанной оплатой), запись на программу, табель
90+120 минут → 21 PSH, перезагрузка страницы с сохранением балансов, мобильная вёрстка.
"""
import asyncio, os, sys, tempfile, time, re
from playwright.async_api import async_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:4173/'
CHROME = sys.argv[2] if len(sys.argv) > 2 else None
SHOTS = os.environ.get('SHOTS', '')


def ok(cond, msg):
    if not cond:
        raise AssertionError(msg)
    print('  ✓', msg)


async def balance(pg, expected=None):
    """Баланс на экране кошелька; при expected ждёт, пока снимок сети обновится."""
    if not pg.url.endswith('#/wallet'):
        await pg.goto(BASE + '#/wallet')
    value = None
    for _ in range(40):
        await pg.wait_for_selector('[data-testid="balance"]')
        value = int(re.sub(r'\D', '', await pg.inner_text('[data-testid="balance"]')))
        if expected is None or value == expected:
            return value
        await pg.wait_for_timeout(250)
    return value


async def sign(pg, password=None):
    await pg.wait_for_selector('.sign-form')
    if password and await pg.locator('#sign-pass').count():
        await pg.fill('#sign-pass', password)
    await pg.click('.sign-form button[type=submit]')
    await pg.wait_for_selector('[data-sign="close"], [data-sign="retry"]', timeout=60000)
    failed = await pg.locator('[data-sign="retry"]').count()
    text = await pg.inner_text('.sheet')
    if failed:
        raise AssertionError('операция отклонена: ' + text)
    await pg.click('[data-sign="close"]')


async def shot(pg, name):
    if SHOTS:
        await pg.screenshot(path=os.path.join(SHOTS, name))


async def main():
    profile = tempfile.mkdtemp(prefix='pshik-e2e-')
    async with async_playwright() as p:
        opts = {'args': ['--no-sandbox'], 'viewport': {'width': 1280, 'height': 900}}
        if CHROME:
            opts['executable_path'] = CHROME
        ctx = await p.chromium.launch_persistent_context(profile, **opts)
        pg = ctx.pages[0] if ctx.pages else await ctx.new_page()
        errors = []
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'favicon' not in m.text else None)

        print('Запуск сети')
        t = time.time()
        await pg.goto(BASE)
        await pg.wait_for_selector('.hero', timeout=120000)
        print(f'  сеть развёрнута за {time.time() - t:.1f} с')
        await shot(pg, '01-home.png')

        print('Кошелёк')
        await pg.goto(BASE + '#/join')
        await pg.fill('#j-name', 'Алина Ковалёва')
        await pg.fill('#j-group', 'ИСТб-2401')
        await pg.fill('#j-pass', 'password123')
        await pg.fill('#j-pass2', 'password123')
        await pg.check('#j-ok')
        await pg.click('form[data-form="join"] button[type=submit]')
        await pg.wait_for_selector('[data-testid="balance"]', timeout=60000)
        ok(await balance(pg, 164) == 164, 'совет допустил адрес и перевёл 164 PSH')
        await shot(pg, '02-wallet.png')

        await pg.goto(BASE + '#/catalog/nki')
        ok('300 PSH' in await pg.inner_text('.price-split'), 'НКИ стоит 300 PSH')

        print('Программа и табель')
        await pg.goto(BASE + '#/events/school')
        await pg.click('[data-action="event-enroll"]')
        await sign(pg)
        await pg.wait_for_selector('[data-action="report-submit"]')
        await pg.click('[data-action="report-submit"]')
        await sign(pg)
        await pg.wait_for_selector('[data-action="report-settle"]')
        await shot(pg, '04-report.png')
        await pg.click('[data-action="report-settle"]')
        await pg.click('[data-c="yes"]')
        await pg.wait_for_selector('text=Начислено +21 PSH', timeout=30000)
        ok(await balance(pg, 185) == 185, 'табель 90 + 120 минут подтверждён: +21 PSH')

        print('Входящий перевод и перевод другу')
        await pg.goto(BASE + '#/wallet/receive')
        await pg.click('[data-action="peer-pay"]')
        ok(await balance(pg, 200) == 200, 'Кристина перевела 15 PSH')
        await pg.goto(BASE + '#/wallet/send')
        await pg.click('[data-action="send-pick"]')
        await pg.fill('#send-amount', '6')
        await pg.click('[data-action="send-next"]')
        await pg.click('[data-action="send-submit"]')
        await sign(pg)
        await pg.wait_for_url('**#/activity')
        ok(await balance(pg, 194) == 194, 'перевод 6 PSH: доступно 54')

        print('Каталог')
        await pg.goto(BASE + '#/catalog/coffee')
        await pg.click('[data-action="order-create"]')
        await sign(pg)
        ok(await balance(pg, 184) == 184, 'кофе 10 PSH в резерве: доступно 44')
        await pg.goto(BASE + '#/catalog/lunch')
        await pg.fill('#disc', '30')
        await pg.click('[data-action="order-create"]')
        await sign(pg)
        await pg.goto(BASE + '#/orders')
        await pg.wait_for_selector('.order-card')
        ok('220 ₽' in await pg.inner_text('.order-card'), 'обед: 30 PSH + 220 ₽')
        await pg.click('.order-card')
        await pg.wait_for_selector('#qr-order')
        await shot(pg, '05-order.png')
        await pg.click('[data-action="order-issue"]')
        await pg.wait_for_selector('.badge--ok')
        ok(await balance(pg, 154) == 154, 'обед выдан кассиром: доступно 14')

        before = await balance(pg)

        print('Перезагрузка')
        await pg.reload()
        await pg.wait_for_selector('[data-testid="balance"]', timeout=60000)
        after = int(re.sub(r'\D', '', await pg.inner_text('[data-testid="balance"]')))
        ok(after == before, f'после перезагрузки тот же баланс ({after} PSH)')

        print('Экраны')
        for h in ['#/activity', '#/inbox', '#/profile', '#/operator/organizer', '#/operator/partner', '#/operator/council', '#/operator/network', '#/explorer', '#/about', '#/wallet/receive', '#/wallet/scan', '#/support', '#/events', '#/catalog']:
            await pg.goto(BASE + h)
            await pg.wait_for_timeout(400)
            ok(await pg.locator('#app').count() and 'Экран не открылся' not in await pg.inner_text('#app'), 'открывается ' + h)
        await pg.goto(BASE + '#/explorer')
        await pg.wait_for_selector('.block-card')
        await shot(pg, '06-explorer.png')

        print('Мобильная вёрстка')
        await pg.set_viewport_size({'width': 390, 'height': 844})
        await pg.goto(BASE + '#/wallet')
        await pg.wait_for_selector('[data-testid="balance"]')
        width = await pg.evaluate('document.documentElement.scrollWidth')
        ok(width <= 390, f'нет горизонтальной прокрутки ({width}px)')
        await shot(pg, '07-mobile.png')

        ok(not errors, 'консоль без ошибок' + ('' if not errors else ': ' + '; '.join(errors[:5])))
        await ctx.close()
    print('Готово: сквозной сценарий пройден')


asyncio.run(main())
