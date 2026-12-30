/*
 * DDeck — поведение мобильного слоя.
 *
 * Слой не перерисовывает интерфейс: он добавляет то, чего у настольной вёрстки нет —
 * кнопку меню, затемнение, понятие «панель открыта», двухшаговый выбор сессии,
 * системную «назад», клавиатуру в терминале и уведомления через нативный мост
 * приложения. Всё остальное приходит из skin.css.
 *
 * Правило, которое здесь соблюдается: ничего не подменять, пока не измерено. Каждый
 * селектор и жест ниже проверены на живой странице; имена классов у клиента
 * хешированные, поэтому совпадение идёт по окончанию имени или по публичному
 * data-атрибуту клиента, а не по точному значению.
 *
 * Публичные контракты слоя (их читают инструменты и замеры):
 *   window.__dshRemoteLayer — слой уже применён (повторная вставка выходит сразу);
 *   window.__dshmStartError  — текст ошибки старта, если слой не поднялся;
 *   window.__dshmPause       — пауза периодических обходов для замеров;
 *   window.__dshmNoBlur      — не снимать фокус с полей (для замеров);
 *   событие dsh-mobile:native-back — системная «назад» от оболочки; preventDefault
 *   означает «страница обработала жест сама».
 *
 * ОГЛАВЛЕНИЕ
 *   1. Состояние и общие помощники (DOM, подписи, фокус, флаги замеров)
 *   2. Боковая панель и выбор строки сессии
 *   3. Фокус и клавиатура
 *   4. Навигация и системная «назад»
 *   5. Тема и рабочая область
 *   6. Наблюдение за страницей: статистика хода
 *   7. Уведомления через нативный мост
 *   8. Композер, очередь и подписи
 *   9. Карточка вопроса агента
 *  10. Скрытие настольных элементов
 *  11. Старт слоя
 */
(function () {
  'use strict'
  if (window.__dshRemoteLayer) return
  window.__dshRemoteLayer = true


  /**
   * Язык интерфейса слоя: русский или английский.
   *
   * DSH ставит `lang` на документ, но у `/m` и панели он может отличаться; явный
   * `?lang=en` и `navigator.language` — запасные источники.
   *
   * @returns {'ru'|'en'} язык.
   */
  function uiLang() {
    let raw = ''
    try { raw = new URLSearchParams(location.search).get('lang') || '' } catch { raw = '' }
    raw = raw || document.documentElement.getAttribute('lang') || navigator.language || 'ru'
    return raw.toLowerCase().startsWith('en') ? 'en' : 'ru'
  }

  /** Английские подписи; ключ — русский текст, чтобы правки не расходились. */
  const EN_TEXT = {
    'Меню': 'Menu',
    'Закрыть меню': 'Close menu',
    'Закрыть': 'Close',
    'Статистика': 'Stats',
    'Субагенты': 'Subagents',
    'Фоновые задачи': 'Background tasks',
    'Токены': 'Tokens',
    'Контекст': 'Context',
    'DDeck — это ваш компьютер': 'DDeck is your computer',
    'Чаты, файлы, терминал и настройки работают на Mac. Телефон только показывает и управляет.': 'Chats, files, terminal and settings run on your Mac. The phone only displays and controls them.',
    'Нижняя панель — быстрые инструменты': 'The bottom bar holds your tools',
    'Листайте её влево-вправо. Кнопка с точками открывает все инструменты; свайп вверх по панели делает то же самое.': 'Swipe it left and right. The dots button opens all tools; swiping up on the bar does the same.',
    'Соберите панель под себя': 'Build the bar for yourself',
    'В сетке нажмите «Изменить» и коснитесь плитки: инструмент убирается из панели или возвращается. Лишние остаются в меню.': 'In the grid tap “Edit” and then a tile: the tool leaves the bar or comes back. Hidden ones stay in the grid.',
    'Порядок и управление': 'Order and controls',
    'Долгое нажатие на иконке — перетащить. Шеврон справа сворачивает панель. Настройки — «Вы вошли в DeepSeek».': 'Long-press an icon to drag it. The chevron on the right collapses the bar. Settings live under your account.',
    'Как пользоваться DDeck': 'How to use DDeck',
    'Пропустить': 'Skip',
    'Понятно': 'Got it',
    'Далее': 'Next',
    'Все инструменты': 'All tools',
    'Инструменты': 'Tools',
    'Изменить': 'Edit',
    'Настройка нижней панели': 'Customize the bottom bar',
    'Сбросить': 'Reset',
    'Вернуть все инструменты в панель': 'Restore all tools to the bar',
    'Готово': 'Done',
    'Как пользоваться': 'How to use',
    'Поиск инструмента': 'Search tools',
    'Инструменты появятся, когда откроется чат': 'Tools appear when a chat is open',
    'Боковое меню': 'Sidebar',
    'Новая сессия': 'New session',
    'Поиск сессий': 'Search sessions',
    'Плагины': 'Plugins',
    'Автоматические задачи': 'Automations',
    'Аккаунт': 'Account',
    'Задачи': 'Tasks',
    'Ещё': 'More',
    'Вы вошли в DeepSeek': 'Signed in to DeepSeek',
    'Правая панель': 'Right panel',
    'Развернуть панель инструментов': 'Expand tools bar',
    'Свернуть панель инструментов': 'Collapse tools bar',
    'Свернуть боковую панель': 'Collapse sidebar',
    'Свернуть панель': 'Collapse panel',
    'Листайте панель · удерживайте иконку, чтобы переставить': 'Swipe the bar · long-press an icon to reorder',
    'Команда агентов': 'Agent team',
    'Очередь уйдёт после ответа': 'The queue will be sent after the reply',
    'Задача завершена': 'Task finished',
    'Задача в DSH завершена': 'Your DSH task finished',
    'Нужен ваш ответ': 'Input needed',
    'DSH ждёт вашего выбора': 'DSH waits for your choice',
    'Уведомления отключены — включите их в настройках приложения': 'Notifications are off — enable them in the app settings',
    'Подключить телефон': 'Connect a phone',
    'Сменить компьютер': 'Switch computer',
    'Второй телефон': 'Second phone',
    'Просмотр субагента': 'Subagent view',
    'Отправка сообщений недоступна — это история выполнения.': 'Sending messages is unavailable — this is the execution history.',
    'Пароль': 'Password',
    'Введите пароль, который задан на компьютере': 'Enter the password set on the computer',
    'Открыть окно подключения': 'Open pairing',
    'Отмена': 'Cancel',
    'Покажите QR второму телефону': 'Show this QR to the second phone',
    'Код': 'Code',
    'Пароль не задан на компьютере. Откройте DDeck → «Подключить телефон» и задайте его.': 'No password is set on the computer. Open DDeck → “Second phone” and set one.',
    'Неверный пароль': 'Wrong password',
    'Не удалось открыть подключение': 'Could not open pairing',
    'Пароль хранится только на компьютере': 'The password stays on the computer',
  }

  /** Русские подписи действий и инструментов по стабильному ключу. */
  const ACTION_LABELS = {
    menu: 'Боковое меню',
    newSession: 'Новая сессия',
    search: 'Поиск сессий',
    plugins: 'Плагины',
    tasks: 'Автоматические задачи',
    files: 'Правая панель',
  }
  const TOOL_LABELS = {
    agents: 'Команда агентов',
    subagents: 'Субагенты',
    jobs: 'Фоновые задачи',
  }

  /** Текущий язык слоя, чтобы не перерисовывать подписи без смены языка. */
  let lastLocale = ''

  /** Обновить статически созданные подписи при смене языка. */
  function applyLocale() {
    const next = uiLang()
    if (next === lastLocale) return
    lastLocale = next
    if (menu !== null) menu.setAttribute('aria-label', tr('Меню'))
    if (scrim !== null) scrim.setAttribute('aria-label', tr('Закрыть меню'))
    for (const button of document.querySelectorAll('[data-dshm-action]')) {
      const label = ACTION_LABELS[button.dataset.dshmAction]
      if (label === undefined) continue
      button.setAttribute('aria-label', tr(label))
      button.title = tr(label)
    }
    for (const button of document.querySelectorAll('[data-dshm-tool]')) {
      const label = TOOL_LABELS[button.dataset.dshmTool]
      if (label === undefined) continue
      button.setAttribute('aria-label', tr(label))
      button.title = tr(label)
    }
    for (const button of document.querySelectorAll('[data-dshm-grid]')) {
      button.setAttribute('aria-label', tr('Все инструменты'))
      button.title = tr('Все инструменты')
    }
    const toggle = document.querySelector('.dshm-dock-toggle')
    if (toggle !== null) {
      const label = document.documentElement.getAttribute('data-dshm-dock-collapsed') === '1'
        ? tr('Развернуть панель инструментов') : tr('Свернуть панель инструментов')
      toggle.setAttribute('aria-label', label)
      toggle.title = label
    }
    const collapse = document.querySelector('[data-dshm-collapse]')
    if (collapse !== null) {
      collapse.setAttribute('aria-label', tr('Свернуть боковую панель'))
      const span = collapse.querySelector('span')
      if (span !== null) span.textContent = tr('Свернуть панель')
    }
    for (const button of document.querySelectorAll('.dshm-bottom-button')) {
      const short = button.getAttribute('data-dshm-short-label') || ''
      const full = button.getAttribute('data-dshm-full-label') || short
      button.setAttribute('aria-label', tr(short))
      button.title = tr(full)
      const label = button.querySelector('.dshm-bottom-label')
      if (label !== null) label.textContent = tr(short)
    }
    const hint = document.querySelector('.dshm-dock-hint')
    if (hint !== null) hint.textContent = tr('Листайте панель · удерживайте иконку, чтобы переставить')
    // Открытые меню на языке, которого больше нет, закрываем: при следующем
    // открытии они соберутся на новом языке.
    if (document.querySelector('.dshm-grid') !== null) closeToolGrid()
    if (document.querySelector('.dshm-onboard') !== null) showOnboarding(true)
  }

  /** Наблюдать за сменой языка документа без перезагрузки. */
  function watchLocale() {
    lastLocale = uiLang()
    new MutationObserver(() => applyLocale()).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['lang'],
    })
  }

  /**
   * Перевести подпись слоя.
   *
   * @param {string} text русская подпись.
   * @returns {string} подпись на языке интерфейса.
   */
  function tr(text) {
    return uiLang() === 'en' ? (EN_TEXT[text] ?? text) : text
  }

  /**
   * CSS-селектор класса DSH по «смысловой» части имени, без хеша.
   *
   * DSH сериализует классы по-разному: 0.2.2 — shell-токены вида
   * `_tabHost_<hash>_<line>`, 0.3.0 — client-токены `<hash>_tabHost`. Один
   * селектор должен находить оба варианта, иначе слой ломается при обновлении
   * DSH. Для новых публичных data-атрибутов по-прежнему предпочитаем их.
   *
   * @param {string} name смысловая часть имени класса, например `tabHost`.
   * @returns {string} CSS-селектор.
   */
  function classSelector(name) {
    return `:is([class$="_${name}"], [class*="_${name} "], [class*="_${name}_"])`
  }

  /**
   * Есть ли у элемента класс с данной смысловой частью имени.
   *
   * @param {Element} element элемент.
   * @param {string} name смысловая часть, например `tabActive`.
   * @returns {boolean} результат.
   */
  function hasLocalClass(element, name) {
    for (const token of element.classList) {
      if (token.endsWith(`_${name}`) || token.includes(`_${name}_`)) return true
    }
    return false
  }

  /* ── 1. СОСТОЯНИЕ И ОБЩИЕ ПОМОЩНИКИ ───────────────────────────────────────
   * Флаги состояния слоя, DOM-помощники, подписи кнопок, снятие фокуса и два
   * флага для замеров. Всё остальное ниже опирается на эти функции.
   */

  /**
   * Открыта ли панель.
   *
   * Клиент не сообщает состояние ни атрибутом, ни устойчивым классом, а подписи
   * переводимы. Единственный надёжный источник — то, что сделали мы сами.
   */
  let drawerOpen = false

  /** Отложенная повторная попытка открыть ящик, когда дерево ещё не отрисовано. */
  let drawerRetryTimer = 0

  /** Один guard на всё время жизни страницы; перезапускается при открытии. */
  let drawerGuardTimer = 0
  /** Подавить повторный перехват кнопки сворачивания, пока native drawer закрывается. */
  let suppressPanelCollapseUntil = 0
  function ensureDrawerGuard() {
    if (drawerGuardTimer !== 0) return
    drawerGuardTimer = window.setInterval(() => {
      if (!drawerOpen) {
        window.clearInterval(drawerGuardTimer)
        drawerGuardTimer = 0
        return
      }
      // 1200 мс: анимация выезда плюс первый рендер дерева. Раньше порог был
      // 250 мс, и ящик закрывался сам, пока список ещё не отрисовался.
      if (Date.now() - drawerOpenedAt <= 1200) return
      if (hasSidebarContent()) return
      if (document.activeElement?.closest(':is([class$="_sidebarCol"], [class*="_sidebarCol "])') !== null) return
      closeDrawerLight()
    }, 250)
  }

  /** Когда ящик открыли: пустой клиентский ящик закрываем только после паузы. */
  let drawerOpenedAt = 0

  /**
   * Есть ли в панели клиента хоть какое-то содержимое.
   *
   * Пустая/недорисованная колонка выглядит как «мёртвое меню»; показывать её нельзя.
   *
   * @returns {boolean} дерево, строки панелей или кнопка новой сессии.
   */
  function hasSidebarContent() {
    const sidebar = document.querySelector(':is([class$="_sidebarCol"], [class*="_sidebarCol "])')
    if (sidebar === null) return false
    // Наличие строк, а не их измеренный размер: во время выезда ящика (и в
    // rc.5, где список виртуализируется) строки существуют, но имеют нулевой
    // rect. Прежняя проверка считала такой ящик пустым и закрывала его сама.
    return sidebar.querySelector('[role=treeitem], :is([class$="_newSession"], [class*="_newSession "])') !== null
  }

  /** Открыта ли правая панель клиента (следим по нажатиям её кнопок). */
  let rightPanelVisible = false

  let scrim = null
  let pageScrim = null
  let accountScrim = null

  /** Кнопка аккаунта в нашей нижней строке: подсвечиваем её, пока меню открыто. */
  let accountButton = null

  /**
   * Показать/снять подсветку кнопки аккаунта.
   *
   * @param {boolean} active открыто ли меню аккаунта.
   */
  function setAccountButtonActive(active) {
    if (accountButton === null) return
    if (active) accountButton.setAttribute('data-dshm-active', '')
    else accountButton.removeAttribute('data-dshm-active')
  }


  let menu = null

  /** Привести панель и модель в согласие: один клик по кнопке клиента на переход. */
  let suppressCloseUntil = 0

  /**
   * Окно, в котором авт фокус поля ввода подавляется.
   *
   * Клиент, открывая сессию, сам ставит курсор в композер. На телефоне это
   * выглядит как моргнувшая клавиатура: замер — focus в композере через 80 мс
   * после касания строки, высота окна 421 на 297-й мс (клавиатура выехала),
   * снова 800 на 521-й (наш blur). Подавляем фокус сразу при событии focusin:
   * проверено на телефоне — клавиатура не появляется вовсе.
   */
  let suppressTextFocusUntil = 0

  /**
   * Строка сессии, выбранная первым касанием.
   *
   * На настольном клиенте закрепить/архивировать сессию можно с наведения мыши.
   * На телефоне наведения нет, а одиночное касание сразу открывало диалог, и
   * добраться до действий было нечем. Поэтому первый тап по строке выбирает её
   * (подсветка + кнопки действий), второй — открывает диалог. Клика мимо строки
   * или закрытие панели выбор снимают.
   */
  let pickedRow = null

  /**
   * Пропустить выбор и выполнить переход программным нажатием.
   *
   * Программные `.click()` (возврат «назад» из вторичных экранов) должны сразу
   * открывать диалог, а не выделять строку.
   */
  let bypassPickedUntil = 0

  /**
   * Прямоугольник элемента в координатах окна.
   *
   * @param {Element} element элемент.
   * @returns {DOMRect} прямоугольник.
   */
  function rect(element) {
    return element.getBoundingClientRect()
  }

  /**
   * Нарисован ли элемент: у него есть ненулевая площадь.
   *
   * @param {Element} element элемент.
   * @param {boolean} [height] требовать ли ненулевую высоту (по умолчанию да).
   * @returns {boolean} есть ли у элемента видимая площадь.
   */
  function visible(element, height = true) {
    const box = rect(element)
    return box.width > 0 && (height === false || box.height > 0)
  }

  /**
   * Виден ли элемент в текущем окне, а не просто существует в разметке.
   *
   * Кнопка правой панели существует и когда панель разложена, но лежит за правым
   * краем (x ≈ 670 при экране 360) — её надо отличать от той, что на экране.
   *
   * @param {Element} element элемент.
   * @param {boolean} [height] требовать ли ненулевую высоту.
   * @returns {boolean} элемент на экране.
   */
  function onScreen(element, height = true) {
    if (!visible(element, height)) return false
    const box = rect(element)
    return box.x >= 0 && box.x < window.innerWidth
  }

  /**
   * Все кнопки в поддереве.
   *
   * @param {ParentNode} [root] где искать (по умолчанию документ).
   * @returns {HTMLButtonElement[]} кнопки в порядке документа.
   */
  function buttons(root = document) {
    return [...root.querySelectorAll('button')]
  }

  /**
   * Кнопка, подпись которой удовлетворяет шаблону.
   *
   * Подписи интерфейса переводимы, поэтому ищем не точный текст, а шаблон. Шаблоны
   * ниже содержат русские, английские и китайские варианты: с русским интерфейсом
   * часть строк клиента остаётся английской.
   *
   * @param {RegExp} pattern шаблон подписи.
   * @param {ParentNode} [root] где искать.
   * @param {{ text?: boolean }} [options] искать и по видимому тексту, а не только по aria-label.
   * @returns {HTMLButtonElement|undefined} найденная кнопка.
   */
  function findButton(pattern, root = document, { text = false } = {}) {
    return buttons(root).find((button) => {
      const aria = (button.getAttribute('aria-label') || '').trim()
      if (!text) return pattern.test(aria)
      return pattern.test(`${button.innerText || ''} ${aria}`.trim())
    })
  }

  /**
   * Поле, из-за которого поднимается клавиатура.
   *
   * Снимать фокус только с редактора мало: на экране автозадач есть поле поиска
   * (`input`), и после него клавиатура оставалась висеть над панелью.
   */
  function isTextEntry(element) {
    if (!(element instanceof HTMLElement)) return false
    if (element.isContentEditable) return true
    if (element instanceof HTMLInputElement) return !/^(button|checkbox|radio|submit|range)$/u.test(element.type)
    return element instanceof HTMLTextAreaElement
  }

  /**
   * Снять фокус с поля ввода через несколько задержек.
   *
   * Клиент может поставить фокус не сразу и не один раз: разметка перерисовывается
   * после касания. Одна задержка ловила клавиатуру не всегда, поэтому мест было
   * четыре с одинаковым циклом — теперь он один.
   *
   * @param {number[]} delays задержки в миллисекундах.
   * @param {boolean} [ignoreNoBlur] снимать фокус даже под флагом замеров __dshmNoBlur.
   */
  function scheduleBlur(delays, ignoreNoBlur = false) {
    for (const delay of delays) {
      setTimeout(() => {
        if (!ignoreNoBlur && noBlur()) return
        const active = document.activeElement
        if (isTextEntry(active)) active.blur()
      }, delay)
    }
  }

  /**
   * Пауза фоновых таймеров — для замеров.
   *
   * `window.__dshmPause = true` останавливает всю периодическую работу слоя, чтобы
   * отделить свою стоимость от стоимости клиента.
   */
  function paused() {
    return window.__dshmPause === true
  }

  /** Флаг для замеров: не снимать фокус (проверяем его стоимость). */
  function noBlur() {
    return window.__dshmNoBlur === true
  }

  /* ── 2. БОКОВАЯ ПАНЕЛЬ И ВЫБОР СТРОКИ СЕССИИ ─────────────────────────────
   * На телефоне панель клиента заменена нашим выдвижным ящиком: клиентская
   * колонка сдвинута за край, но её дерево остаётся в DOM — список сессий,
   * группы и отметки рисует клиент. Первый тап по строке выбирает её и
   * показывает действия, второй — открывает диалог.
   */

  /**
   * Закрыть панель, не дёргая родную кнопку клиента.
   *
   * `setDrawer(false)` кликает по кнопке сворачивания внутри колонки — и этот клик
   * сбивает переход, который человек только что выбрал: экран «Плагины» не открывался.
   * Здесь только наш слой: атрибут и затенение.
   */
  function closeDrawerLight() {
    window.clearTimeout(drawerRetryTimer)
    if (!drawerOpen) return
    // DSH 0.2.2's native drawer owns the real open state. Clearing only our
    // attribute left the visible drawer open (mask, back, collapse button).
    if (nativeSidebarOpen()) setNativeSidebar(false)
    drawerOpen = false
    document.documentElement.removeAttribute('data-dshm-drawer')
    if (scrim !== null) scrim.setAttribute('aria-hidden', 'true')
    // Вернуть правую панель/вкладки, которые прятали под ящиком.
    for (const element of document.querySelectorAll('[data-dshm-under-drawer]')) element.removeAttribute('data-dshm-under-drawer')
    scheduleBlur([120, 400, 900])
  }

  /** DSH 0.2.2's native responsive drawer. */
  function nativeSidebarDialog() {
    return document.querySelector('[role=dialog][data-shortcut-modal="sidebar"]')
  }

  function nativeSidebarOpen() {
    const dialog = nativeSidebarDialog()
    return dialog !== null && visible(dialog) && rect(dialog).x >= 0
  }

  function setNativeSidebar(open) {
    const dialog = nativeSidebarDialog()
    if (dialog === null) return false
    if (nativeSidebarOpen() === open) return true
    if (open) {
      const opener = document.querySelector('[data-sidebar-opener]')
      if (opener === null) return false
      opener.click()
      return true
    }
    const mask = document.querySelector('[class*="drawerMask"]')
    if (mask !== null) { mask.click(); return true }
    const close = [...document.querySelectorAll('[aria-label="Свернуть боковую панель"]')]
      .find((button) => visible(button))
    if (close === undefined) return false
    suppressPanelCollapseUntil = Date.now() + 800
    close.click()
    return true
  }

  // Native drawer state can change without our setDrawer (mask, back gesture,
  // DSH restoring desktop sidebar). Keep the compatibility attribute truthful.
  window.setInterval(() => {
    if (paused()) return
    const dialog = document.querySelector('[role=dialog][data-shortcut-modal="sidebar"]')
    if (dialog === null) return
    const open = visible(dialog) && rect(dialog).x >= 0
    // Ящик мог открыться мимо setDrawer (маска, жест, восстановление DSH):
    // запоминаем момент открытия, иначе guard сравнивает с давним timestamp и
    // закрывает только что открытую панель.
    if (open && !drawerOpen) drawerOpenedAt = Date.now()
    drawerOpen = open
    if (open) {
      ensureBottomSidebarNav()
      ensureDrawerGuard()
      for (const element of dialog.querySelectorAll('*')) {
        if (element.dataset.dshmBottomPad === '1') continue
        const style = getComputedStyle(element)
        if ((style.overflowY === 'auto' || style.overflowY === 'scroll')
          && element.scrollHeight > element.clientHeight + 10) {
          element.style.setProperty('padding-bottom', 'calc(84px + env(safe-area-inset-bottom, 0px))', 'important')
          element.dataset.dshmBottomPad = '1'
        }
      }
    }
    if (open !== document.documentElement.hasAttribute('data-dshm-drawer')) {
      document.documentElement.toggleAttribute('data-dshm-drawer', open)
    }
  }, 250)

  /**
   * Раскрыть свёрнутые рабочие пространства при открытии ящика.
   *
   * В 0.3.0/0.4.0 дерево по умолчанию показывает только активное пространство и
   * «Без группы»: остальные сессии лежат в свёрнутых папках, и человек видит
   * «одни папки». Раскрываем все группы, кроме случая активного поиска, чтобы
   * под каждым пространством сразу были видны его сессии. Явно свёрнутый
   * пользователем раздел при следующем открытии снова раскроется — на телефоне
   * важнее не потерять сессии.
   */
  function revealSessionsIfCollapsed() {
    const sidebar = document.querySelector(':is([class$="_sidebarCol"], [class*="_sidebarCol "])')
    if (sidebar === null || drawerOpen === false) return
    const search = sidebar.querySelector('input[placeholder^="Поиск"]')
    if (search !== null && String(search.value ?? '').trim() !== '') return
    for (const group of sidebar.querySelectorAll('[role=treeitem][data-row-key^="workspace:"][aria-expanded="false"]')) {
      group.click()
    }
  }

  function setDrawer(open) {
    if (nativeSidebarDialog() !== null) {
      if (!setNativeSidebar(open)) return
      drawerOpen = open
      document.documentElement.toggleAttribute('data-dshm-drawer', open)
      if (open) {
        ensureBottomSidebarNav()
        ensureDrawerGuard()
        // После анимации/отрисовки дерева: если видны только папки — раскрыть их.
        window.setTimeout(revealSessionsIfCollapsed, 500)
        window.setTimeout(revealSessionsIfCollapsed, 1400)
      }
      return
    }
    // Пустой ящик не должен появляться никогда: если дерево клиента не нарисовано,
    // просим клиент нарисовать его до показа.
    if (open) {
      keepClientPanelOpen()
      // Пустой ящик — это «мёртвое» меню: клиент ещё не отрисовал дерево
      // (переход/перезагрузка). Не показываем его; пробуем ещё раз чуть позже.
      if (!hasSidebarContent()) {
        window.clearTimeout(drawerRetryTimer)
        drawerRetryTimer = window.setTimeout(() => {
          if (!drawerOpen && hasSidebarContent()) setDrawer(true)
        }, 300)
        return
      }
      // Левое меню — единственный видимый слой: правую панель/вкладки/журнал и
      // шторки прячем (не закрывая, чтобы не терять состояние), иначе интерфейс
      // выглядит «слоёным». После закрытия меню они возвращаются как были.
      if (typeof closeToolSheet === 'function') closeToolSheet()
      if (document.querySelector('.dshm-grid') !== null) closeToolGrid()
      for (const element of document.querySelectorAll('[class*="tabHost"], [data-sidebar-right-panel]')) {
        element.dataset.dshmUnderDrawer = '1'
      }
    }
    // Открывая панель, убираем фокус из поля ввода.
    //
    // Иначе клавиатура остаётся поднятой и накрывает панель: человек набрал текст,
    // открыл меню — и вместо списка сессий видит половину экрана. Проверено: высота
    // страницы падала с 800 до 421, фокус оставался в редакторе.
    if (open && document.activeElement instanceof HTMLElement) document.activeElement.blur()
    if (open === drawerOpen) {
      if (open) document.documentElement.setAttribute('data-dshm-drawer', '')
      else document.documentElement.removeAttribute('data-dshm-drawer')
      return
    }
    // Родную кнопку больше не нажимаем: панель клиента держится открытой постоянно
    // (см. keepClientPanelOpen), а её переключение на каждое открытие заставляло клиент
    // заново строить дерево — замер показал кадр 175 мс и 257 мс длинных задач.
    // Наш drawer — только CSS-состояние.
    drawerOpen = open
    if (open) {
      drawerOpenedAt = Date.now()
      document.documentElement.setAttribute('data-dshm-drawer', '')
      // Не ждём медленного тика: верхние строки и нижняя навигация должны быть
      // приведены к мобильному виду сразу при открытии панели.
      ensureBottomSidebarNav()
    }
    else document.documentElement.removeAttribute('data-dshm-drawer')
    if (!open) {
      for (const element of document.querySelectorAll('[data-dshm-under-drawer]')) element.removeAttribute('data-dshm-under-drawer')
    }
    if (scrim !== null) scrim.setAttribute('aria-hidden', open ? 'false' : 'true')
    // Закрытие панели тоже не должно поднимать клавиатуру: человек убрал меню, а не
    // собрался печатать. Проверено: после закрытия высота падала до 421.
    if (!open) scheduleBlur([120, 400, 900], true)
  }

  function closeDrawer() {
    setDrawer(false)
  }

  /** Снять выбор со строки сессии. */
  function clearPickedRow() {
    if (pickedRow === null) return
    pickedRow.removeAttribute('data-dshm-picked')
    pickedRow = null
  }

  /**
   * Выбрать строку сессии первым касанием.
   *
   * @param {Element} row строка сессии ([role=treeitem] без aria-expanded).
   */
  function pickRow(row) {
    clearPickedRow()
    pickedRow = row
    row.setAttribute('data-dshm-picked', '')
  }

  /**
   * Двухшаговый выбор сессии: первый тап показывает действия, второй открывает.
   *
   * Перехват идёт в фазе до React: событие, которое должно только выбрать
   * строку, до клиента не доходит и диалог не открывается. Второй тап свободно
   * проходит дальше — клиент открывает сессию, а наш обычный обработчик
   * перехода закрывает меню.
   */

  /**
   * Кнопка «Свернуть боковую панель» внутри панели клиента закрывает наш ящик.
   *
   * Клиент по этой кнопке прячет собственную панель. На телефоне это значит, что
   * дерево сессий исчезает, а наш ящик остаётся и выглядит пустым — человек
   * видит «другую пустую панель» при следующем открытии. Поэтому касание
   * перехватываем до клиента и закрываем то, что действительно открыто.
   */
  function bindPanelCollapse() {
    document.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target.closest('button') : null
      if (target === null) return
      if (Date.now() < suppressPanelCollapseUntil) return
      if (!/^(Свернуть боковую панель|Collapse sidebar|收起侧边栏)$/u.test((target.getAttribute('aria-label') || '').trim())) return
      event.preventDefault()
      event.stopPropagation()
      closeDrawerLight()
    }, true)
  }

  function bindSessionPicking() {
    document.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target : null
      if (target === null) return
      if (Date.now() < bypassPickedUntil) {
        clearPickedRow()
        return
      }
      const row = target.closest('[role=treeitem]')
      if (row === null || row.getAttribute('aria-expanded') !== null) {
        clearPickedRow()
        return
      }
      // Двухшаговый выбор — только для настоящих строк сессий (`data-row-key`
      // начинается с `session:`). Остальные treeitem'ы (результаты поиска,
      // строки субагентов в правой панели) не должны перехватываться: иначе
      // первый тап по стрелке «открыть на боковой панели» уходил в выбор строки,
      // а не в кнопку, и требовался второй тап.
      const rowKey = row.getAttribute('data-row-key') ?? ''
      if (!rowKey.startsWith('session:')) {
        clearPickedRow()
        return
      }
      // Кнопки действий живут внутри выбранной строки: меню открывает клиент,
      // но это действие над строкой, а не переход — панель закрывать нельзя.
      // Ради этого касания обычный обработчик перехода на мгновение глушится.
      if (target.closest(':is([class$="_rowActions"], [class*="_rowActions "])') !== null) {
        suppressCloseUntil = Date.now() + 400
        return
      }
      if (row.hasAttribute('data-dshm-picked')) {
        clearPickedRow()
        return
      }
      event.preventDefault()
      event.stopPropagation()
      pickRow(row)
    }, true)
  }

  /** Когда последний раз пытались вернуть панель клиента, мс. */
  let lastPanelOpenTry = 0

  /**
   * Держать дерево клиента отрисованным.
   *
   * Панель клиента на телефоне заменена нашим слоем: она сдвинута за край, но её
   * содержимое должно существовать в DOM, потому что список сессий, группы и
   * отметки рисует именно клиент. Клиент умеет её закрыть (кнопка «Свернуть
   * боковую панель», восстановление состояния после сворачивания приложения), и
   * тогда наш выдвижной ящик открывается пустым — ровно то, что человек видит
   * как «какая-то совсем другая пустая панель».
   *
   * Поэтому проверка повторяется, а не срабатывает один раз: если дерева нет и
   * есть кнопка «Открыть боковую панель», нажимаем её (сама панель остаётся за
   * краем — её показывает только наш ящик). Не чаще раза в две секунды, чтобы не
   * драться с человеком за состояние.
   */
  function keepClientPanelOpen() {
    const hasTree = document.querySelector(':is([class$="_list"], [class*="_list "]) [role=treeitem]') !== null
    if (hasTree) return
    const toggle = findButton(/Открыть боковую панель|Open sidebar|打开侧边栏/iu)
    if (toggle === undefined) return
    if (Date.now() - lastPanelOpenTry < 2000) return
    lastPanelOpenTry = Date.now()
    suppressCloseUntil = Date.now() + 500
    toggle.click()
  }

  /** Спрятать строку статистики под композером. */

  /** Создать кнопку меню и затенение под панелью один раз. */
  function build() {
    if (menu === null) {
      menu = document.createElement('button')
      menu.type = 'button'
      menu.className = 'dshm-menu'
      menu.setAttribute('aria-label', tr('Меню'))
      menu.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>'
      menu.addEventListener('click', () => { setDrawer(true) })
    }
    if (pageScrim === null) {
      pageScrim = document.createElement('div')
      pageScrim.className = 'dshm-page-scrim'
      pageScrim.setAttribute('aria-hidden', 'true')
    }
    if (pageScrim.parentElement !== document.body) document.body.appendChild(pageScrim)
    if (scrim === null) {
      scrim = document.createElement('button')
      scrim.type = 'button'
      scrim.className = 'dshm-scrim'
      scrim.setAttribute('aria-label', tr('Закрыть меню'))
      scrim.setAttribute('aria-hidden', 'true')
      scrim.addEventListener('click', closeDrawer)
    }
    // Оба узла живут на body: панель, из которой открывается меню, уезжает за край.
    if (menu.parentElement !== document.body) {
      document.body.appendChild(scrim)
      document.body.appendChild(menu)
    }
  }

  /* ── 3. ФОКУС И КЛАВИАТУРА ─────────────────────────────────────────────
   * Клиент фокусирует композер программно при открытии сессии, и на телефоне
   * это выглядит как моргнувшая клавиатура. Гасим авт фокус в самом событии
   * focusin, а терминалу xterm, наоборот, показываем клавиатуру по касанию.
   */

  /** Не давать клиенту увести фокус в поле ввода после перехода. */
  function suppressAutofocus(ms = 1800) {
    suppressTextFocusUntil = Date.now() + ms
  }

  /**
   * Гасить авт фокус поля ввода, пока открыто окно подавления.
   *
   * Клиент фокусирует композер программно при открытии сессии, и на телефоне это
   * поднимает клавиатуру. Гасим не отложенно, а в самом событии focusin: только
   * тогда клавиатура не успевает выехать. Касание самого человека по полю ввода
   * снимает окно — если он собирается печатать, мешать нечему.
   */
  function guardAutofocus() {
    document.addEventListener('focusin', (event) => {
      if (Date.now() > suppressTextFocusUntil) return
      const target = event.target
      if (isTextEntry(target)) target.blur()
    }, true)
    document.addEventListener('pointerdown', (event) => {
      const target = event.target instanceof Element ? event.target : null
      if (target === null) return
      if (target.closest('[data-lexical-editor], [contenteditable], input, textarea')) {
        suppressTextFocusUntil = 0
      }
    }, true)
  }

  /**
   * «Плюс» и скрепка в композере вызывают `keepFocus` и программно фокусируют
   * редактор даже при закрытой клавиатуре. На Android это поднимает клавиатуру.
   * Ставим окно подавления до React-обработчика: меню откроется, а фокус не
   * успеет поднять IME.
   */
  function guardComposerMenuFocus() {
    const isTrigger = (target) => {
      if (!(target instanceof Element)) return false
      if (target.closest(':is([class$="_composerStack"], [class*="_composerStack "])') === null) return false
      return target.closest('button[class*="_add"], button[aria-label*="Добавить файлы"], button[aria-label*="выполнить команды"], button[aria-label*="Add files"], button[aria-label*="run commands"]') !== null
    }
    let restoreFocus = null
    const patchEditorFocus = () => {
      if (restoreFocus !== null) return
      const root = document.querySelector('[contenteditable="true"][data-composer-input]')
      if (root === null || document.activeElement === root) return
      const original = root.focus
      root.focus = () => {}
      restoreFocus = () => {
        if (root.isConnected && root.focus !== original) root.focus = original
        restoreFocus = null
      }
      // React обрабатывает mousedown и вызывает focus() сразу после него;
      // держим заглушку до окончания клика/открытия меню.
      window.setTimeout(() => restoreFocus?.(), 350)
    }
    const guard = (event) => {
      if (!isTrigger(event.target)) return
      patchEditorFocus()
      suppressTextFocusUntil = Date.now() + 900
    }
    const releaseOnEditor = (event) => {
      if (event.target instanceof Element && event.target.closest('[contenteditable="true"][data-composer-input]') !== null) restoreFocus?.()
    }
    document.addEventListener('pointerdown', guard, true)
    document.addEventListener('touchstart', guard, true)
    document.addEventListener('mousedown', guard, true)
    document.addEventListener('pointerdown', releaseOnEditor, true)
    // Второе нажатие на плюс должно закрывать меню, а не открывать его снова.
    document.addEventListener('click', (event) => {
      if (!isTrigger(event.target)) return
      const menu = [...document.querySelectorAll('[role=listbox], [role=menu]')]
        .find((element) => {
          const box = element.getBoundingClientRect()
          return box.width > 100 && box.height > 40
        })
      if (menu === undefined) return
      event.preventDefault()
      event.stopImmediatePropagation()
      closeClientPopover()
    }, true)
  }

  /** Клик по кнопке не оставляет клавиатуру. */
  function blurOnButtonClick() {
    document.addEventListener('click', (event) => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (target.closest('[contenteditable="true"], input, textarea')) return
      // Поле поиска по сессиям открывается само и сразу получает фокус. Общее
      // правило «кнопка убирает клавиатуру» срабатывало через 180 мс после
      // нажатия на поиск: клавиатура поднималась и тут же падала, а клиент
      // успевал закрыть окно поиска. Не трогаем фокус для всей группы поиска.
      if (target.closest(':is([class$="_search"], [class*="_search "]), :is([class$="_searchButton"], [class*="_searchButton "]), :is([class$="_searchInput"], [class*="_searchInput "])')) return
      // Пока поиск раскрыт, касания внутри боковой панели — это результаты
      // или скролл списка. Снимать фокус здесь нельзя: клиент закрывает окно
      // поиска, и список схлопывается прямо во время прокрутки.
      const query = document.querySelector('input[placeholder^="Поиск"]')
      if (query !== null && query.getBoundingClientRect().width > 100
        && target.closest(':is([class$="_sidebarCol"], [class*="_sidebarCol "])') !== null) return
      // Кнопки композера и меню «плюс» не должны снимать фокус: иначе
      // клавиатура моргает при каждом открытии/закрытии поповера.
      if (target.closest('[class*="_composerStack"], [class*="_composer"], [data-dshm-tool], [data-dshm-action], .dshm-tool, .dshm-dock-toggle, [aria-label*="Добавить файлы"], [aria-label*="выполнить команды"], [aria-label*="Add files"], [aria-label*="commands"]')) return
      // Крестик очистки, наоборот, должен убрать клавиатуру: поиск закрыт,
      // оставшийся фокус в невидимом поле снова поднимал бы её.
      if (target.closest(':is([class$="_clearButton"], [class*="_clearButton "])')) {
        scheduleBlur([0, 180])
        return
      }
      // Касание терминала — тоже click по div, и общее «клик убирает клавиатуру»
      // снимало фокус с xterm сразу после того, как он его получил: клавиатура
      // закрывалась через 180 мс (проверено: activeElement пуст, innerHeight 800).
      if (target.closest('.xterm, [data-sidebar-terminal]')) return
      scheduleBlur([180, 600])
    }, true)
  }

  /**
   * Открыть клавиатуру при касании терминала.
   *
   * xterm.js фокусирует свой скрытый textarea вне жеста касания, и Android-WebView
   * клавиатуру в этом случае не показывает, а наше «клик убирает клавиатуру» ещё и
   * снимало фокус. Слушатель один на документ (касание в терминале бывает редко):
   * раньше проверка `document.querySelectorAll('.xterm')` шла каждые 800 мс, и на
   * наборе текста это давало кадр 33 мс вместо 9. Фокус ставим с задержкой 80 мс и
   * повторяем в 300 мс, если xterm успел его снять, и просим мост показать клавиатуру.
   */
  function installTerminalKeyboard() {
    document.addEventListener('pointerdown', (event) => {
      const target = event.target
      if (!(target instanceof Element)) return
      const terminal = target.closest('.xterm')
      if (terminal === null) return
      const input = terminal.querySelector('textarea')
      if (input === null) return
      const showKeyboard = () => {
        input.focus()
        invokeBridge('keyboard.show', 'keyboard.show', {}, true)
      }
      setTimeout(showKeyboard, 80)
      setTimeout(() => {
        if (document.activeElement !== input) showKeyboard()
      }, 300)
    }, { capture: true })
  }

  /* ── 3b. НЕ АВТОФОКУСИТЬ ПОИСК ──────────────────────────────────────────
   * Клиент при раскрытии поиска ставит фокус в поле, из-за чего клавиатура
   * выезжает в середине анимации и вызывает заметный лаг. Поле должно
   * раскрыться без клавиатуры; человек сам коснётся его, когда захочет печатать.
   */
  let searchFocusGuardUntil = 0


  /**
   * Поднять раскрытый слот поиска над шапкой немедленно.
   *
   * rc.5 кладёт раскрытое поле в ту же сетку, что строку бренда: до применения
   * оверлея касание по полю попадает в логотип и поиск схлопывается. Ждать
   * 800-мс тикер нельзя, поэтому класс ставится прямо в обработчике нажатия.
   */
  function liftSearchSlot() {
    const slot = document.querySelector('[class*="_searchSlotExpanded"]')
    if (slot === null) return
    if (!slot.classList.contains('dshm-search-lifted')) slot.classList.add('dshm-search-lifted')
  }

  function installSearchFocusGuard() {
    document.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target : null
      if (target === null) return
      if (target.closest(':is([class$="_searchButton"], [class*="_searchButton "]), [data-dshm-action="search"]') === null) return
      searchFocusGuardUntil = Date.now() + 900
      // Раскрытое поле в rc.5 лежит под шапкой, пока мы не поднимем его
      // оверлеем; состояние поиска должно появиться раньше касания по полю.
      // Раскрытие идёт анимацией: пробуем поднять слот, пока он не появится,
      // а не один раз — иначе первое касание по полю успевает попасть в логотип.
      for (const delay of [0, 40, 80, 120, 200, 300, 450, 600, 900, 1200]) {
        window.setTimeout(() => { liftSearchSlot(); syncOverlayVisibility() }, delay)
      }
      window.setTimeout(() => {
        if (Date.now() < searchFocusGuardUntil) document.activeElement?.blur()
      }, 30)
      window.setTimeout(() => {
        if (Date.now() < searchFocusGuardUntil) document.activeElement?.blur()
      }, 180)
    }, true)
    document.addEventListener('pointerdown', (event) => {
      const target = event.target instanceof Element ? event.target : null
      if (target === null) return
      if (target.closest('input[placeholder^="Поиск"]') !== null) searchFocusGuardUntil = 0
    }, true)
    document.addEventListener('focusin', (event) => {
      if (Date.now() > searchFocusGuardUntil) return
      const target = event.target
      if (target instanceof HTMLInputElement && target.placeholder === 'Поиск сессий') target.blur()
    }, true)
    // Поиск открывается анимацией, а состояние «поиск открыт» раньше выставлял
    // только 800-мс тикер: нижняя панель успевала мигнуть поверх результатов.
    // События фокуса редкие, поэтому пересчитываем видимость сразу по ним.
    for (const type of ['focusin', 'focusout']) {
      document.addEventListener(type, () => { window.setTimeout(syncOverlayVisibility, 0) }, true)
    }
  }

  /* ── 4. НАВИГАЦИЯ И СИСТЕМНАЯ «НАЗАД» ───────────────────────────────────
   * Приложение шлёт странице cancelable-событие dsh-mobile:native-back и
   * уходит только если никто не позвал preventDefault. Порядок закрытия:
   * наша панель Remote, поповер клиента, правая панель, модальное окно,
   * диалог, детальный экран, вторичная страница, боковое меню. В самом
   * диалоге «назад» открывает меню — привычный жест.
   */

  /**
   * Вернуться из вторичного экрана в диалог и открыть меню.
   *
   * «Назад» на телефоне возвращает туда, откуда пришли: человек открыл «Плагины»
   * из бокового меню — назад ждёт то же меню, а не выход из приложения. Клиент не
   * использует history API (замер: history.length = 1 на любой странице), поэтому
   * переход делается нажатием на строку текущей сессии — тот же путь, которым он
   * ходит в диалог сам.
   *
   * @returns {boolean} удалось ли вернуться (false — строки текущей сессии нет).
   */
  function returnToChat() {
    let current = ''
    try { current = JSON.parse(localStorage.getItem('dsh.sessions.current') || '{}').sessionId || '' } catch {}
    /** Найти строку текущей сессии среди отрисованных. */
    const findRow = () => document.querySelector(`[role=treeitem][data-row-key="session:${current}"]`)
    /**
     * Перейти в переписку нажатием строки — тем же путём, которым ходит клиент.
     *
     * @param {Element} row строка текущей сессии.
     * @returns {boolean} всегда true: жест обработан.
     */
    const go = (row) => {
      suppressAutofocus()
      suppressCloseUntil = Date.now() + 1500
      // Меню открываем ДО перехода: клиент рисует переписку около секунды и
      // блокирует главный поток, а выезд панели идёт на композиторе. Открытая
      // сразу панель — это немедленный отклик на «назад»; иначе человек секунду
      // смотрит на замерший экран и только потом видит анимацию. Замер до правки:
      // переход в переписку 1073 мс, меню 1265 мс после нажатия.
      setDrawer(true)
      bypassPickedUntil = Date.now() + 200
      row.click()
      // Страховка: если клиент всё-таки сбросит состояние, вернуть меню.
      setTimeout(() => { if (!paused() && !drawerOpen) setDrawer(true) }, 700)
      return true
    }
    const row = findRow()
    if (row !== null) return go(row)
    // Строка не отрисована: текущая сессия может лежать в свёрнутой рабочей
    // области или за «Показать ещё». Раскрываем группы и пробуем снова — без
    // этого «назад» со вторичного экрана оставлял человека на «Плагины» с
    // открытым меню (проверено: текущая сессия в свёрнутой области).
    const collapsed = [...document.querySelectorAll('[role=treeitem][aria-expanded="false"]')]
    if (collapsed.length > 0) {
      setDrawer(true)
      suppressCloseUntil = Date.now() + 1500
      for (const group of collapsed) group.click()
      setTimeout(() => {
        if (paused()) return
        const late = findRow()
        if (late !== null) go(late)
      }, 350)
      return true
    }
    // Строки нет совсем (например, сессия скрыта фильтром): остаёмся в меню,
    // чтобы человек выбрал чат сам, и не даём оболочке закрыть приложение.
    setDrawer(true)
    return true
  }

  /**
   * Видимое модальное окно клиента (настройки и подобные).
   *
   * @returns {Element|undefined} окно или undefined, если модалок на экране нет.
   */
  function visibleClientModal() {
    return [...document.querySelectorAll('[data-shortcut-modal]')].find((element) => visible(element))
  }

  /** Закрыть модальное окно клиента — кнопкой, которую он сам рисует. */
  function closeClientModal() {
    const modal = visibleClientModal()
    if (modal === undefined) return false
    // Две схемы имён: client-модули дают `_hash_close`, примитивы — `_close_hash_line`.
    const close = modal.querySelector('[class*="_close"]')
      ?? findButton(/^(Закрыть|Close|关闭)$/u, modal)
    if (close === null || close === undefined) return false
    close.click()
    return true
  }

  /**
   * Закрыть диалог клиента, у которого нет своей кнопки закрытия-крестика.
   *
   * Диалоги вроде «Переименовать сессию» объявляют `role="dialog"` и закрываются
   * кнопкой «Отмена». Без этого «назад» закрывал боковое меню под диалогом, а сам
   * диалог оставался висеть поверх диалога — и следующее нажатие снова открывало
   * меню. Настройки сюда не попадают: у них `data-shortcut-modal` и свой крестик,
   * их закрывает [closeClientModal].
   *
   * @returns {boolean} закрыли ли диалог.
   */
  function closeClientDialog() {
    const dialogs = [...document.querySelectorAll('[role=dialog]')].filter((element) => {
      if (element.id === 'dshm-remote-panel') return false
      if (element.hasAttribute('data-shortcut-modal')) return false
      return visible(element)
    })
    // Диалоги накладываются друг на друга (статистика, токены, контекст, команда
    // агентов открываются из панели и не закрываются сами): «назад» должен снять
    // верхний, а не искать первый в DOM.
    const dialog = dialogs[dialogs.length - 1]
    if (dialog === undefined) return false
    const cancel = findButton(/^(Отмена|Cancel|Закрыть|Close|取消|关闭)$/u, dialog, { text: true })
    if (cancel !== undefined) {
      cancel.click()
      return true
    }
    const close = dialog.querySelector('[class*="_close"], button[aria-label*="Закрыть"], button[aria-label*="Close"], button[aria-label*="关闭"]')
    if (close !== null) {
      close.click()
      return true
    }
    // У панелей статистики нет своей кнопки: клиент закрывает их по Escape.
    // Событие уходит в документ, поэтому страница ведёт себя как от нажатия Esc.
    dialog.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true,
    }))
    return true
  }

  /**
   * Вернуться из детального экрана в его список.
   *
   * У страницы плагина/задачи есть своя кнопка-крошка «К списку плагинов»; системная
   * «назад» до неё не доходит и без этого открывала боковое меню поверх деталей.
   *
   * @returns {boolean} был ли детальный экран.
   */
  function closeClientDetail() {
    const back = buttons().find((element) => {
      if (!visible(element)) return false
      const label = (element.getAttribute('aria-label') || element.innerText || '').trim()
      // Детали автозадачи закрываются кнопкой «Закрыть подробности», у плагина —
      // крошкой «К списку …».
      return /^(К списку|Back to |Закрыть подробности|Close details|返回|关闭详情)/u.test(label)
    })
    if (back === undefined) return false
    back.click()
    return true
  }

  /**
   * Вторичный экран клиента: плагины, автоматические задачи и подобные страницы.
   *
   * Своего признака маршрута у них нет (адрес остаётся /m), но есть заголовок
   * страницы — его рисуют только такие экраны. У чата заголовка страницы нет.
   */
  function onSecondaryScreen() {
    for (const selector of [':is([class$="_pageTitle"], [class*="_pageTitle "])', ':is([class$="_pageHeading"], [class*="_pageHeading "])']) {
      const element = document.querySelector(selector)
      if (element !== null && rect(element).width > 0) return true
    }
    return false
  }

  /**
   * Закрыть открытый поповер клиента — меню команд, выбора модели и подобные.
   *
   * Системная «назад» до поповеров клиента не доходит: он закрывает их касанием
   * в любом другом месте страницы. Без этого «назад» с открытым меню композера
   * открывал поверх него боковое меню приложения. Шлём pointerdown в шапку —
   * безопасную точку: своего обработчика у неё нет, а меню закрывается.
   *
   * @returns {boolean} был ли открыт поповер.
   */
  function closeClientPopover() {
    const popover = [...document.querySelectorAll('[role=menu],[role=listbox]')]
      .find((element) => {
        // Меню/списки внутри модалки настроек — часть модалки, а не отдельный
        // поповер. Иначе «назад» закрывал невидимый role=menu и оставлял
        // настройки висеть.
        if (element.closest('[data-shortcut-modal]') !== null) return false
        const box = rect(element)
        return visible(element) && box.x < window.innerWidth && box.right > 0
      })
    if (popover === undefined) return false
    const neutral = document.querySelector('header') ?? document.body
    neutral.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      pointerType: 'touch',
      clientX: 180,
      clientY: 60,
    }))
    return true
  }

  /**
   * Закрыть правую панель, если она открыта на экране.
   *
   * Панель открывается тапом по файлу/вкладке и накрывает диалог; на телефоне у
   * неё нет привычного места, а системная «назад» должна возвращать в диалог, а
   * не открывать боковое меню поверх панели.
   *
   * @returns {boolean} была ли панель открыта и закрыта.
   */
  function closeRightPanel() {
    const toggle = [...document.querySelectorAll('[data-sidebar-right-toggle]')]
      // Только та, что действительно на экране: кнопка существует и когда панель
      // разложена, но лежит за правым краем (x ≈ 670 при экране 360).
      .find((element) => onScreen(element))
    if (toggle === undefined) return false
    toggle.click()
    return true
  }

  /**
   * Закрыть правую панель, если в ней не осталось ни одной вкладки.
   *
   * Проверено: после закрытия последней вкладки (терминал) клиент оставляет панель
   * открытой пустой — ни гида «Начало», ни вкладок, только полноэкранная пустота
   * поверх чата. Новый гид клиент сам не сеет (и после перезагрузки тоже). Пустую
   * панель закрываем: человек возвращается в чат, а нужную поверхность открывает
   * обычной карточкой входа.
   */
  function closeEmptyRightPanel() {
    const toggle = [...document.querySelectorAll('[data-sidebar-right-toggle]')]
      .find((element) => onScreen(element, false))
    if (toggle === undefined) return
    if (document.querySelectorAll('[data-dockkit-tab]').length > 0) return
    const panel = document.querySelector('[data-sidebar-right-panel]')
    if (panel === null) return
    if ((panel.innerText || '').trim() !== '') return
    closeRightPanel()
  }

  /**
   * Горизонтальная лента вкладок настроек должна доскролливаться до выбранной
   * вкладки. На узком экране «Пресеты агента» и «Встроенные» находятся за краем.
   */
  function bindSettingsTabsScroll() {
    document.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target : null
      const cell = target?.closest('[class*="_navCell"]')
      if (cell === null || cell === undefined) return
      window.setTimeout(() => {
        const active = [...document.querySelectorAll('[class*="_navCell"][class*="_active"]')]
          .find((element) => element.getBoundingClientRect().width > 0)
        if (active === undefined) return
        active.scrollIntoView({ block: 'nearest', inline: 'center' })
      }, 30)
    }, true)
  }

  /**
   * На телефоне одно касание строки сессии должно открывать сессию.
   *
   * Клиент на настольном hover сначала показывает действия строки, и первое
   * касание только выделяет строку. Второе открывает её. На телефоне это
   * выглядит как «кнопка не работает». Для обычного тапа (без скролла и без
   * нажатия на action-кнопки) повторяем клик программно.
   */
  function bindSessionRowTap() {
    let start = null
    let suppressUntil = 0
    document.addEventListener('click', (event) => {
      if (Date.now() > suppressUntil) return
      if (event.target instanceof Element && event.target.closest('[role=treeitem]') !== null) {
        event.preventDefault()
        event.stopPropagation()
      }
    }, true)
    document.addEventListener('pointerdown', (event) => {
      if (event.pointerType !== 'touch') return
      const target = event.target instanceof Element ? event.target : null
      if (target === null) return
      const row = target.closest('[role=treeitem]')
      if (row === null || !String(row.className).includes('sessionRow')) return
      if (target.closest('button, [role=button], a') !== null) return
      const state = { x: event.clientX, y: event.clientY, row, long: false, moved: false, timer: 0 }
      state.timer = window.setTimeout(() => {
        state.long = true
        // Долгое нажатие — это действия строки (закрепить/архивировать).
        state.row.click()
        suppressUntil = Date.now() + 800
      }, 450)
      start = state
    }, true)
    document.addEventListener('pointermove', (event) => {
      if (start === null || start.moved) return
      if (Math.abs(event.clientX - start.x) <= 10 && Math.abs(event.clientY - start.y) <= 10) return
      start.moved = true
      window.clearTimeout(start.timer)
      suppressUntil = Date.now() + 500
    }, true)
    document.addEventListener('pointercancel', () => {
      if (start === null) return
      window.clearTimeout(start.timer)
      start = null
      suppressUntil = Date.now() + 500
    }, true)
    document.addEventListener('pointerup', (event) => {
      if (start === null) return
      const current = start
      start = null
      window.clearTimeout(current.timer)
      if (current.long) return
      if (current.row !== document.body && !current.row.isConnected) return
      if (current.moved || Math.abs(event.clientX - current.x) > 8 || Math.abs(event.clientY - current.y) > 8) {
        // Это скролл списка, а не касание строки. Браузер может прислать click
        // после окончания жеста; не даём ему открыть сессию.
        suppressUntil = Date.now() + 350
        return
      }
      // Первый клиентский click выделяет строку и показывает действия; второй
      // уже открывает сессию.
      current.row.click()
      window.setTimeout(() => {
        if (current.row.isConnected) current.row.click()
      }, 20)
    }, true)
  }

  /**
   * На вторичных страницах контент прокручивается под статус-бар и кнопку меню.
   * Пока страница прокручена, закрываем верхний край мягким скримом.
   */


  /**
   * Системная кнопка «назад».
   *
   * Приложение не закрывает экран само: оно шлёт странице cancelable-событие
   * `dsh-mobile:native-back` и уходит только если никто не позвал preventDefault.
   * Мой слой это событие не слушал — и «назад» оставлял панель открытой вместе со
   * списком сессий (проверено: после нажатия drawer оставался true).
   */
  function bindBackButton() {
    window.addEventListener('dsh-mobile:native-back', (event) => {
      // Settings is a full-screen modal. Close it explicitly before any
      // popover/right-panel heuristics: 0.2.2's settings contains role=menu
      // navigation, which used to swallow the back gesture.
      const settings = [...document.querySelectorAll('[data-shortcut-modal="settings"]')]
        .find((element) => visible(element))
      if (settings !== undefined) {
        const close = settings.querySelector('[class*="_close"]')
          ?? [...settings.querySelectorAll('button')].find((button) => /^(Закрыть|Close|关闭)$/u.test((button.innerText || '').trim()))
        if (close !== null && close !== undefined) {
          close.click()
          event.preventDefault()
          return
        }
      }
      const moreMenu = document.querySelector('.dshm-more-menu')
      if (moreMenu !== null) {
        document.querySelector('.dshm-more-scrim')?.click()
        moreMenu.remove()
        event.preventDefault()
        return
      }
      const onboarding = document.querySelector('.dshm-onboard')
      if (onboarding !== null) {
        onboarding.querySelector('.dshm-onboard-skip')?.click()
        event.preventDefault()
        return
      }
      const panel = document.getElementById('dshm-remote-panel')
      if (panel !== null && getComputedStyle(panel).display !== 'none') {
        const scrim = document.getElementById('dshm-remote-scrim')
        if (scrim !== null) scrim.click()
        event.preventDefault()
        return
      }
      // Сетка инструментов закрывается раньше всего.
      if (document.querySelector('.dshm-grid') !== null) {
        closeToolGrid()
        event.preventDefault()
        return
      }
      // Поповер клиента (меню команд, выбор модели) закрывается первым: он
      // висит поверх содержимого и поверх правой панели.
      if (closeClientPopover()) {
        event.preventDefault()
        return
      }
      // Правая панель (файлы) закрывается следующей: она накрывает диалог.
      if (closeRightPanel()) {
        event.preventDefault()
        return
      }
      // Модальное окно клиента (настройки и подобные) закрывается своей кнопкой.
      if (closeClientModal()) {
        event.preventDefault()
        return
      }
      // Обычный диалог клиента («Переименовать сессию» и подобные) — кнопкой «Отмена».
      if (closeClientDialog()) {
        event.preventDefault()
        return
      }
      // Детальный экран (плагин, задача) возвращается сначала в свой список.
      if (closeClientDetail()) {
        event.preventDefault()
        return
      }
      // С вторичной страницы «назад» возвращает в диалог и открывает меню —
      // иначе человеку приходится искать кнопку меню заново.
      if (onSecondaryScreen() && returnToChat()) {
        event.preventDefault()
        return
      }
      if (document.documentElement.hasAttribute('data-dshm-drawer')) {
        closeDrawerLight()
        event.preventDefault()
        return
      }
      // В самом диалоге «назад» открывает боковое меню: это ожидаемый жест и
      // способ добраться до списка чатов, не поднимая палец к кнопке.
      setDrawer(true)
      event.preventDefault()
    })
  }

  /**
   * На телефоне в правой панели должна быть одна активная вкладка на всю ширину.
   *
   * Dockkit строит вкладки как grid: при двух открытых вкладках (гайд + разговор
   * субагента) получались две колонки по 180 px, и текст чата сжимался в полоску.
   * У клиента ширина колонок задана inline-стилем, поэтому CSS с !important
   * недостаточно надёжен — выставляем inline-important сами.
   */
  function singleColumnRightPanel() {
    if (innerWidth > 600) return
    /** Выставить inline-important только если значение реально меняется. */
    const set = (element, property, value) => {
      if (element.style.getPropertyValue(property) !== value) element.style.setProperty(property, value, 'important')
    }
    for (const panel of document.querySelectorAll('[data-sidebar-right-panel]')) {
      // Опираемся на публичные data-атрибуты Dockkit, а не на хешированные
      // классы: в 0.3.0 они сменили и имя, и формат (`_tabCell_<hash>_<line>` →
      // `<hash>_tabCell`), а data-атрибуты остались прежними.
      const cells = [...panel.querySelectorAll('[data-dockkit-host="dock"]')]
      if (cells.length === 0) continue
      const layouts = new Set(cells.map((cell) => cell.parentElement).filter((element) => element !== null))
      for (const layout of layouts) {
        if (layout.style.getPropertyValue('grid-template-columns') !== '1fr') {
          set(layout, 'grid-template-columns', '1fr')
        }
      }
      // Одновременно «активными» могут быть несколько pane (старые вкладки
      // остаются смонтированными). Видимой должна быть только та ячейка, в
      // tab-strip которой выбран активный таб; иначе два заголовка складываются
      // друг на друга.
      const activeCells = cells
        .filter((cell) => cell.querySelector('[data-dockkit-pane-active="true"]') !== null)
      const selected = activeCells.find((cell) => [...cell.querySelectorAll('[data-dockkit-tab]')]
        .some((tab) => hasLocalClass(tab, 'tabActive')))
        ?? activeCells[activeCells.length - 1]
        ?? null
      for (const cell of cells) {
        const isActive = cell === selected
        set(cell, 'display', isActive ? 'block' : 'none')
        if (isActive) {
          set(cell, 'grid-area', '1 / 1 / 2 / 2')
          set(cell, 'width', '100%')
          // Cell height must stay inside the panel: иначе body раскрывается на
          // 3000+ px, панель обрезает его, а внутренний scroll остаётся нулевой
          // высоты — чат нельзя пролистать.
          set(cell, 'height', '100%')
          set(cell, 'max-height', '100%')
          set(cell, 'overflow', 'hidden')
          const host = cell.querySelector('[data-dockkit-pane]')
            ?? cell.querySelector('[data-dockkit-content]')
          if (host !== null) {
            set(host, 'height', '100%')
            set(host, 'max-height', '100%')
            set(host, 'display', 'flex')
            set(host, 'flex-direction', 'column')
            set(host, 'overflow', 'hidden')
            // Body — второй ребёнок host после заголовка; в 0.3.0 после него
            // может идти слой drop-hints, поэтому lastElementChild ненадёжен.
            const hostBody = host.children[1] ?? host.lastElementChild
            if (hostBody !== null) {
              set(hostBody, 'flex', '1 1 auto')
              set(hostBody, 'min-height', '0')
              set(hostBody, 'height', 'auto')
              set(hostBody, 'overflow-y', 'auto')
              // Панель тянется под системную навигацию; оставляем нижний отступ,
              // чтобы композер и последние строки не уезжали под кнопки Android.
              set(hostBody, 'padding-bottom', 'calc(env(safe-area-inset-bottom) + .5rem)')
              set(hostBody, 'box-sizing', 'border-box')
            }
          }
        }
      }
      // Разделитель между колонками на телефоне не нужен.
      for (const divider of panel.querySelectorAll('[data-dockkit-divider]')) {
        set(divider, 'display', 'none')
      }
    }
  }

  /**
   * Следить за правой панелью по её стабильным data-атрибутам, а не по тексту
   * aria-label: подписи переводятся, и русская проверка ломалась бы в en/zh.
   * Состояние читаем из DOM после клика: `data-sidebar-right-open` есть, пока
   * панель развёрнута.
   */
  function trackRightPanel() {
    if (document.documentElement.hasAttribute('data-dshm-right-tracked')) return
    document.documentElement.setAttribute('data-dshm-right-tracked', '')
    const sync = () => {
      rightPanelVisible = document.querySelector('[data-sidebar-right-open]') !== null
      // Правая панель на телефоне полноэкранная; плавающая кнопка меню иначе
      // накрывает её заголовок и кнопку закрытия.
      setAttrIfChanged(document.documentElement, 'data-dshm-right-open', rightPanelVisible ? '' : null)
      if (rightPanelVisible) singleColumnRightPanel()
      if (rightPanelVisible && document.documentElement.hasAttribute('data-dshm-drawer')) closeDrawerLight()
    }
    document.addEventListener('click', (event) => {
      const target = event.target instanceof Element
        ? event.target.closest('[data-sidebar-right-expand], [data-sidebar-right-toggle], [data-sidebar-right-mode], [data-sidebar-right-panel] button')
        : null
      if (target === null) return
      window.setTimeout(sync, 0)
    }, true)
    // Панель могли восстановить открытой после перезагрузки — прочитать сразу.
    window.setTimeout(sync, 300)
  }

  function closeOnNavigate() {
    const column = document.querySelector(':is([class$="_sidebarCol"], [class*="_sidebarCol "])')
    if (column === null || column.hasAttribute('data-dshm-bound')) return
    column.setAttribute('data-dshm-bound', '')
    column.addEventListener('click', (event) => {
      if (Date.now() < suppressCloseUntil) return
      const target = event.target instanceof Element ? event.target.closest('button, a, [role=treeitem]') : null
      if (target === null) return
      const label = (target.getAttribute('aria-label') || '').trim()
      if (/^(Поиск сессий|Очистить поиск|Добавить рабочую область|Настройки|Параметры вида|Параметры просмотра|Открепить сессию|Закрепить сессию)$/u.test(label)) return
      // 0.4.0: «Действия с рабочим пространством …», «Действия с сессией …»,
      // «Открепить от боковой панели: …» — это управление списком, не переход.
      if (/^(Действия (рабочей области|с рабочим пространством|сеанса|с сессией)|Открепить от боковой панели)/u.test(label)) return
      // Вся шапка «Рабочие области» — это управление списком, а не переход:
      // крестик поиска и шестерёнка не должны закрывать боковую панель.
      if (target.closest(':is([class$="_sectionHeader"], [class*="_sectionHeader "]), :is([class$="_searchSlot"], [class*="_searchSlot "])') !== null) return
      // «Вы вошли в DeepSeek» открывает настройки модалкой. Панель при этом не
      // должна сворачиваться: человек вернётся из настроек в ту же панель.
      if (/учётной записи|account menu|账号菜单/iu.test(label)) return
      // Внутренние действия списка не уводят с экрана: группа рабочей области
      // раскрывается/сворачивается, «Показать ещё» догружает строки — меню
      // должно остаться открытым. Раньше любое такое касание закрывало его, и
      // человек терял место, до которого листал.
      if (target.closest('[role=treeitem][aria-expanded]') !== null) return
      if (target.closest(':is([class$="_sessionOverflowButton"], [class*="_sessionOverflowButton "])') !== null) return
      // Переход в другой экран не должен поднимать клавиатуру: клиент фокусирует
      // композер при открытии сессии, и это выглядит как моргнувшая клавиатура.
      suppressAutofocus()
      setTimeout(closeDrawerLight, 120)
      scheduleBlur([300, 900, 1800])
    })
  }

  /** Закрыть боковую панель клавишей Escape — привычный жест на телефоне с клавиатурой. */
  function bindEscapeClose() {
    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && document.documentElement.hasAttribute('data-dshm-drawer')) {
        closeDrawer()
        event.preventDefault()
      }
    })
  }

  /* ── 5. ТЕМА И РАБОЧАЯ ОБЛАСТЬ ──────────────────────────────────────────
   * Тема читается у клиента (color-scheme на <html>), а не угадывается по
   * системным цветам: они не переключаются на лету и дают чёрный текст на
   * тёмном фоне. Последняя рабочая область запоминается и предлагается одной
   * кнопкой: клиент не помнит выбор между перезагрузками.
   */

  /**
   * Тема: читаем у клиента и выставляем своей разметке.
   *
   * Клиент держит её в `color-scheme` на <html>. Системные цвета брать нельзя — они не
   * переключаются на лету, и в светлой теме получался чёрный текст на тёмном фоне.
   */
  /** @param {string} value CSS-цвет. @returns {number[]|null} [r,g,b,a] или null. */
  function parseCssColor(value) {
    const match = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/u.exec(String(value).trim())
    if (match === null) return null
    return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] === undefined ? 1 : Number(match[4])]
  }

  /** @param {number[]|null} rgb цвет. @returns {number} относительная яркость 0..255. */
  function luminance(rgb) {
    if (rgb === null) return -1
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]
  }

  function applyTheme() {
    // Цвет берём у клиента, но только если он согласуется с объявленной темой.
    // В DSH 0.3.0 body.backgroundColor остаётся белым по умолчанию даже в тёмной
    // теме (фон рисует другой контейнер), и прежняя проверка делала нашу нижнюю
    // навигацию белой на тёмном экране. Сверяем яркость: тёмной теме нужен тёмный
    // surface и светлый ink, светлой — наоборот; иначе оставляем CSS-фолбэки.
    const scheme = String(getComputedStyle(document.documentElement).colorScheme || '')
    const theme = scheme.includes('light') ? 'light' : 'dark'
    const body = getComputedStyle(document.body)
    const surface = parseCssColor(body.backgroundColor)
    const ink = parseCssColor(body.color)
    const dark = theme === 'dark'
    const root = document.documentElement.style
    const setVar = (name, value) => {
      if (root.getPropertyValue(name) === value) return
      root.setProperty(name, value)
    }
    const surfaceOk = surface !== null && surface[3] > 0
      && (dark ? luminance(surface) < 96 : luminance(surface) > 200)
    if (surfaceOk) setVar('--dshm-surface', body.backgroundColor)
    else if (root.getPropertyValue('--dshm-surface') !== '') root.removeProperty('--dshm-surface')
    const inkOk = ink !== null && ink[3] > 0 && (dark ? luminance(ink) > 128 : luminance(ink) < 128)
    if (inkOk) setVar('--dshm-ink', body.color)
    else if (root.getPropertyValue('--dshm-ink') !== '') root.removeProperty('--dshm-ink')
    if (document.documentElement.getAttribute('data-dshm-theme') !== theme) {
      document.documentElement.setAttribute('data-dshm-theme', theme)
      // The Android system bars are outside CSS; ask the native shell to follow
      // the page theme so light mode does not leave white icons on a white bar.
      invokeBridge('ui.bars', 'ui.bars', { light: theme === 'light' })
    }
  }

  /**
   * Последняя рабочая область — и кнопка «продолжить в ней».
   *
   * Клиент не запоминает выбор между перезагрузками (в localStorage лежит только
   * dsh.sessions.current), поэтому после каждого запуска человек заново проходит выбор
   * каталога. Слой запоминает последнюю область и предлагает её одной кнопкой: он сам
   * открывает диалог, находит строку с тем же именем и нажимает «Открыть».
   */
  const WORKSPACE_KEY = 'dsh-remote.workspace'

  function rememberedWorkspace() {
    try { return JSON.parse(localStorage.getItem(WORKSPACE_KEY) ?? 'null') } catch { return null }
  }

  function rememberWorkspace(name) {
    if (typeof name !== 'string' || name.length === 0) return
    const current = rememberedWorkspace()
    if (current !== null && current.name === name) return
    localStorage.setItem(WORKSPACE_KEY, JSON.stringify({ name }))
  }

  /**
   * Запомнить область, по которой человек нажал в диалоге.
   *
   * Подпись рядом с композером читать нельзя: у кнопки пустой textContent и даже
   * innerText — видимое имя рисует вложенный элемент. Зато строка диалога, по которой
   * нажали, содержит имя прямо в тексте.
   */
  function captureWorkspaceClick() {
    document.addEventListener('click', (event) => {
      const dialog = document.querySelector('[role=dialog]')
      if (dialog === null || !/каталог|directory|workspace/i.test(dialog.innerText ?? '')) return
      const row = event.target instanceof Element ? event.target.closest('*') : null
      let node = row
      for (let depth = 0; depth < 4 && node !== null; depth += 1) {
        const text = (node.innerText ?? '').trim()
        if (text.length > 0 && text.length < 64 && !/Открыть|Отмена|Новая папка|скрытые|Open|Cancel|New folder|hidden/i.test(text)) {
          rememberWorkspace(text.split('\n')[0].trim())
          return
        }
        node = node.parentElement
      }
    }, true)
  }

  /** Пройти диалог выбора каталога за человека. */
  function resumeWorkspace(name) {
    const chooser = findButton(/рабочую область|workspace/i)
    if (chooser === undefined) return false
    chooser.click()
    setTimeout(() => {
      const dialog = document.querySelector('[role=dialog]')
      if (dialog === null) return
      const row = [...dialog.querySelectorAll('*')]
        .filter((e) => (e.textContent ?? '').trim() === name && e.children.length < 3)
        .pop()
      if (row !== undefined) row.click()
      setTimeout(() => {
        const open = [...(dialog.querySelectorAll('button') ?? [])].find((b) => /Открыть|Open/i.test(b.textContent ?? ''))
        if (open !== undefined) open.click()
      }, 900)
    }, 1200)
    return true
  }

  /** Кнопка предложения, когда композер просит область. */
  function rememberBar() {
    const existing = document.getElementById('dshm-resume')
    const editor = document.querySelector('[contenteditable]')
    const disabled = editor !== null && editor.getAttribute('contenteditable') === 'false'
    if (!disabled) {
      if (existing !== null) existing.remove()
      return
    }
    const saved = rememberedWorkspace()
    if (!disabled || saved === null) {
      if (existing !== null) existing.remove()
      return
    }
    if (existing !== null) return
    const bar = document.createElement('button')
    bar.id = 'dshm-resume'
    bar.type = 'button'
    bar.className = 'dshm-resume'
    bar.textContent = `Продолжить в «${saved.name}»`
    bar.addEventListener('click', () => { resumeWorkspace(saved.name); bar.remove() })
    document.body.appendChild(bar)
  }

  /* ── 6. НАБЛЮДЕНИЕ ЗА СТРАНИЦЕЙ: СТАТИСТИКА ХОДА ───────────────────────
   * Один тикер вместо пяти: каждый проход делает срочное, а редкое — по
   * счётчику. Частый полный обход DOM на длинной переписке давал кадры по
   * 58–117 мс, поэтому строку статистики ищем в доке композера, а не по всей
   * странице.
   */

  /**
   * Держать страницу в порядке.
   *
   * Клиент при запуске может помнить раскрытую панель, и тогда она накрывает экран
   * телефона при каждом открытии. Один раз при старте приводим её в закрытое состояние —
   * дальше состоянием управляем мы.
   */
  function watch() {
    trackRightPanel()
    bindSessionRowTap()
    bindSettingsTabsScroll()
    let closedOnce = false
    const tick = () => {
      // Панель могла восстановиться открытой без клика; держим одну колонку.
      singleColumnRightPanel()
      markStats()
      syncOverlayVisibility()
      // Ящик мог открыться до отрисовки колонки или остаться после перехода.
      // Пустую панель закрываем; поле поиска внутри ящика не трогаем.
      if (drawerOpen && Date.now() - drawerOpenedAt > 700 && !hasSidebarContent()
        && document.activeElement?.closest(':is([class$="_sidebarCol"], [class*="_sidebarCol "])') === null) {
        closeDrawerLight()
      }
      if (!closedOnce && !drawerOpen && document.documentElement.hasAttribute('data-dshm-drawer')) {
        document.documentElement.removeAttribute('data-dshm-drawer')
      }
      closedOnce = true
    }
    // Пока человек ни к чему не прикасался, клавиатуру не показываем.
    //
    // Клиент при загрузке ставит фокус в поле ввода, и приложение открывается сразу с
    // поднятой клавиатурой — для человека это выглядит как «приложение само начало
    // печатать». Любое касание снимает это правило: дальше решает он.
    let userTouched = false
    const markTouched = () => { userTouched = true }
    for (const type of ['pointerdown', 'touchstart', 'keydown']) {
      window.addEventListener(type, markTouched, { once: true, capture: true, passive: true })
    }
    // Пустой ящик не должен висеть на экране даже один тик: проверяем часто,
    // пока он открыт, и закрываем, как только содержимое пропало.
    if (drawerOpen) ensureDrawerGuard()

    const focusGuard = setInterval(() => {
      if (userTouched) {
        clearInterval(focusGuard)
        return
      }
      const active = document.activeElement
      if (isTextEntry(active)) active.blur()
    }, 300)
    // Один тикер вместо пяти: каждый проход делает срочное, а редкое — по счётчику.
    //
    // Было: 800 мс (пометки/вопросы/завершение/карточка плана), 1500 мс
    // (closeOnNavigate — на самом деле одноразовая привязка обработчика, его
    // достаточно вызвать при старте), 2500 мс (убрать настольные кнопки),
    // 1200 мс (панель клиента), 1200 мс (строка «Продолжить»). Каждый обход — это
    // поиск по всему DOM, и на длинной переписке они складывались.
    let passes = 0
    setInterval(() => {
      if (paused()) return
      tick()
      notifyQuestion()
      watchCompletion()
      keepPlanCardVisible()
      closeEmptyRightPanel()
      passes += 1
      if (passes % 2 === 0) {
        // closeOnNavigate вешает обработчик на колонку клиента; после перерисовки
        // колонка может замениться, поэтому привязку проверяем периодически.
        closeOnNavigate()
        keepClientPanelOpen()
        rememberBar()
      }
      if (passes % 4 === 0) hideLegacyMobileAccess()
    }, 800)
    blurOnButtonClick()
    guardComposerMenuFocus()
    installTerminalKeyboard()
    installQuestionEnterNewline()
    tick()
  }

  /**
   * Пометить строку статистики хода (токены/с, попадание в кэш).
   *
   * Раньше здесь был полный обход `div, p, span` всей страницы с чтением
   * `getBoundingClientRect` у каждого кандидата — каждые 800 мс, и это давало
   * редкие кадры по 58–117 мс на длинной переписке (замер с выключенными
   * таймерами слоя: 42 мс против 117). Строка живёт в доке композера: девять
   * узлов вместо тысяч, и английский шаблон заменён на оба языка — русский
   * интерфейс раньше не помечался вовсе.
   */
  /**
   * Закрыть нижнюю шторку клиента (команда агентов/субагенты/фоновые задачи).
   *
   * Клиент закрывает такие панели по Escape; кнопка «×» в шторке делает то же.
   */
  function closeToolSheet() {
    const sheet = document.querySelector('[data-dshm-sheet]')
    if (sheet !== null) {
      const dispatchEscape = () => sheet.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true,
      }))
      dispatchEscape()
      sheet.removeAttribute('data-dshm-sheet')
      sheet.querySelectorAll('.dshm-sheet-close, .dshm-sheet-handle').forEach((element) => element.remove())
      for (const scrim of document.querySelectorAll('.dshm-sheet-scrim')) {
        scrim.dataset.dshmShow = '0'
        window.setTimeout(() => scrim.remove(), 220)
      }
      // Страховка: некоторые панели клиента не слушают Escape. Тогда закрываем
      // их собственной кнопкой, чтобы шторка не осталась висеть.
      window.setTimeout(() => {
        if (!sheet.isConnected) return
        const close = sheet.querySelector('[class*="_close"], button[aria-label*="Закрыть"], button[aria-label*="Close"]')
        if (close !== null) close.click()
      }, 120)
    }
    for (const button of document.querySelectorAll('.dshm-tool[aria-expanded="true"]')) {
      button.setAttribute('aria-expanded', 'false')
    }
  }

  /**
   * Найти панель клиента, которую только что открыла скрытая кнопка, и превратить
   * её в нижнюю шторку: выпадашка привязана к кнопке в скрытой шапке и рисуется в
   * левом верхнем углу без прокрутки.
   *
   * @param {Element} source скрытая кнопка шапки.
   * @param {Element} tool наша кнопка панели.
   */
  function markToolSheet(source, tool) {
    // Модуль клиента по хешу класса: кнопка `_2tNPVa_trigger` открывает панель
    // `_2tNPVa_panel`, `Z0Zh9q_trigger` — меню `Z0Zh9q_menu`. Так мы никогда не
    // примем за шторку уже открытую правую панель или чужой диалог.
    const firstClass = (String(source.className).split(/\s+/u)[0] ?? '').replace(/^_/u, '')
    const modulePrefix = firstClass.split('_')[0]
    const snapshot = new Set(document.querySelectorAll('[role=dialog], [class*="_menu"], [class*="_panel"]'))
    const pool = modulePrefix === ''
      ? '[role=dialog], [class*="_menu"], [class*="_panel"]'
      : `[role=dialog], [class*="${modulePrefix}"], [class*="_menu"], [class*="_panel"]`
    const ours = (element) => element.closest('[class*="_composerStack"]') !== null
      || element.closest('[class*="_sidebarCol"]') !== null
      || element.closest('[data-sidebar-right-panel]') !== null
      || element.closest('[class*="tabHost"]') !== null
      || element.closest('[data-queue-dock]') !== null
      || element.closest('[data-shortcut-modal]') !== null
    source.click()
    window.setTimeout(() => {
      const candidates = [...document.querySelectorAll(pool)]
        .filter((element) => {
          if (element.hasAttribute('data-dshm-sheet')) return false
          if (ours(element)) return false
          const className = String(element.className)
          const isNew = !snapshot.has(element)
          const sameModule = modulePrefix !== '' && className.includes(modulePrefix)
          // Модульный хеш — предпочтительный признак; если клиент сменил хеш,
          // спасает сравнение «что появилось после клика».
          if (!isNew && !sameModule) return false
          const rect = element.getBoundingClientRect()
          const style = getComputedStyle(element)
          return rect.width > 200 && rect.height > 60 && rect.bottom > 0 && rect.top < window.innerHeight
            && (style.position === 'fixed' || style.position === 'absolute')
        })
        .sort((a, b) => (Number(String(b.className).includes(modulePrefix)) - Number(String(a.className).includes(modulePrefix))))
      const sheet = candidates[0]
      if (sheet === undefined) return
      sheet.setAttribute('data-dshm-sheet', '')
      sheet.dataset.dshmSheetToken = SHEET_TOKEN
      const scrim = document.createElement('div')
      scrim.className = 'dshm-sheet-scrim'
      scrim.dataset.dshmShow = '0'
      scrim.addEventListener('click', closeToolSheet)
      document.body.appendChild(scrim)
      window.requestAnimationFrame(() => { scrim.dataset.dshmShow = '1' })
      const close = document.createElement('button')
      close.type = 'button'
      close.className = 'dshm-sheet-close'
      close.setAttribute('aria-label', tr('Закрыть'))
      close.addEventListener('click', (event) => {
        event.preventDefault()
        event.stopPropagation()
        closeToolSheet()
      })
      sheet.appendChild(close)
      const handle = document.createElement('div')
      handle.className = 'dshm-sheet-handle'
      sheet.appendChild(handle)
      let dragStart = null
      let dragY = 0
      handle.addEventListener('pointerdown', (event) => {
        dragStart = event.clientY
        dragY = 0
        sheet.style.transition = 'none'
        handle.setPointerCapture?.(event.pointerId)
      })
      handle.addEventListener('pointermove', (event) => {
        if (dragStart === null) return
        dragY = Math.max(0, event.clientY - dragStart)
        sheet.style.transform = `translateY(${String(dragY)}px)`
        const sheetScrim = document.querySelector('.dshm-sheet-scrim')
        if (sheetScrim !== null) sheetScrim.style.opacity = String(Math.max(0.1, 1 - dragY / 260))
      })
      const endDrag = () => {
        if (dragStart === null) return
        dragStart = null
        if (dragY > 110) {
          sheet.style.transition = 'transform .18s ease-in'
          sheet.style.transform = 'translateY(110%)'
          const sheetScrim = document.querySelector('.dshm-sheet-scrim')
          if (sheetScrim !== null) sheetScrim.style.opacity = '0'
          window.setTimeout(closeToolSheet, 180)
        } else {
          sheet.style.transition = 'transform .28s cubic-bezier(.2,1.15,.3,1)'
          sheet.style.transform = ''
          const sheetScrim = document.querySelector('.dshm-sheet-scrim')
          if (sheetScrim !== null) sheetScrim.style.opacity = ''
        }
        dragY = 0
      }
      handle.addEventListener('pointerup', endDrag)
      handle.addEventListener('pointercancel', endDrag)
      tool.setAttribute('aria-expanded', 'true')
    }, 140)
  }

  /**
   * Создать кнопку нижней панели, которая открывает скрытую кнопку шапки шторкой.
   *
   * @param {string} key стабильный ключ кнопки.
   * @param {RegExp} ariaPattern поиск скрытой кнопки шапки по aria-label.
   * @param {string} label подпись/aria для нашей кнопки.
   * @param {string} svg иконка.
   * @param {Element} dock контейнер нижней панели.
   * @returns {Element|undefined} созданная кнопка.
   */
  function createToolButton(key, ariaPattern, label, svg, dock) {
    const existing = dock.querySelector(`[data-dshm-tool="${key}"]`)
    const findSource = () => [...document.querySelectorAll('button')]
      .find((candidate) => !candidate.classList.contains('dshm-tool')
        && ariaPattern.test(candidate.getAttribute('aria-label') ?? ''))
    const source = findSource()
    if (existing !== null) {
      // Кнопка, у которой больше нет исходной кнопки клиента, — мёртвая. Но
      // источник может исчезнуть на время анимации ящика/диалога: не дёргаем DOM
      // каждый тик, а убираем кнопку после нескольких подряд пропусков. Иначе
      // открытие панели само создаёт длинные задачи (замер: десятки long tasks).
      if (source !== undefined) {
        delete existing.dataset.dshmMissing
        return existing
      }
      const misses = Number(existing.dataset.dshmMissing ?? 0) + 1
      existing.dataset.dshmMissing = String(misses)
      if (misses < 5) return existing
      existing.remove()
    }
    if (source === undefined) return undefined
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.dshmTool = key
    button.className = 'dshm-tool'
    // Подпись наша и переводимая: число в aria-метке клиента меняется на каждом тике.
    button.setAttribute('aria-label', label)
    button.title = label
    button.innerHTML = svg
    button.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      tapHaptic()
      if (button.getAttribute('aria-expanded') === 'true') {
        closeToolSheet()
        return
      }
      closeToolSheet()
      const source = findSource()
      if (source === undefined) return
      markToolSheet(source, button)
    })
    dock.appendChild(button)
    return button
  }

  /**
   * Короткий тактильный отклик на нажатие инструмента.
   *
   * Сначала пробуем нативный мост (`haptic.tap`), иначе Vibration API. Наличие
   * возможности кешируем, чтобы не опрашивать мост на каждое касание.
   */
  let nativeHaptic = null
  let lastHapticAt = 0

  function tapHaptic() {
    // A tap that lands during a layout transition can be delivered several
    // times; one short pulse per gesture is enough.
    const now = Date.now()
    if (now - lastHapticAt < 150) return
    lastHapticAt = now
    const bridge = window.__DSH_MOBILE_NATIVE__
    if (bridge !== undefined && typeof bridge.invoke === 'function') {
      if (nativeHaptic === null && typeof bridge.capabilities === 'function') {
        bridge.capabilities().then((caps) => {
          nativeHaptic = Array.isArray(caps) && caps.includes('haptic.tap')
        }).catch(() => { nativeHaptic = false })
      }
      if (nativeHaptic === true) {
        try {
          const result = bridge.invoke('haptic.tap', { duration: 8 })
          if (result !== undefined && typeof result.catch === 'function') result.catch(() => { nativeHaptic = false })
          return
        } catch { nativeHaptic = false }
      }
    }
    if (navigator.vibrate) navigator.vibrate(6)
  }

  /** Ключ закрепления для источника сетки ('' — источник не закрепляется). */

  /**
   * Найти именно док композера.
   *
   * В `composerStack` бывает несколько доков: InputBar (data-composer-dock),
   * GoalBar (data-goal-bar, только при активной цели) и QueueDock (data-queue-dock,
   * только при непустой очереди). Раньше брали первый `:is([class$="_dock"], [class*="_dock "])` и при
   * активной цели вставляли кнопки в чужой бар — двойная реализация панели.
   *
   * @returns {Element|null} док композера.
   */
  function composerDock() {
    // В правой панели бывает встроенный разговор со своим composer-dock.
    // Выбираем док активной поверхности, а не первый в документе: иначе слой
    // вставляет кнопки в скрытый основной чат и проверки видят «два дока».
    const docks = [...document.querySelectorAll('[data-composer-dock="true"]')]
    if (docks.length > 0) {
      // Активной панель считаем только когда она реально открыта. После закрытия
      // dockkit оставляет её DOM (и встроенный composer-dock) в документе; если
      // брать его всегда, слой переносит инструменты в скрытую панель, а в
      // основном чате остаются стандартные кнопки.
      const activePanel = document.querySelector('[data-sidebar-right-open]') === null
        ? null
        : document.querySelector('[data-sidebar-right-panel] [data-dockkit-pane-active="true"]')
      let exact = activePanel === null
        ? undefined
        : docks.find((dock) => activePanel.contains(dock))
      if (exact === undefined) {
        exact = docks.find((dock) => visible(dock) && dock.closest('[data-sidebar-right-panel]') === null)
          ?? docks.find((dock) => visible(dock))
          ?? docks[0]
      }
      return exact
    }
    const fallback = [...document.querySelectorAll('[class*="_composerStack"] :is([class$="_dock"], [class*="_dock "])')]
      .find((element) => !element.hasAttribute('data-queue-dock') && !element.hasAttribute('data-goal-bar'))
    if (fallback === undefined) return null
    fallback.setAttribute('data-dshm-composer-dock', '')
    return fallback
  }

  /**
   * Записать data-атрибут только если значение реально меняется.
   *
   * Тикер ходит каждые 800 мс; запись того же значения — лишняя мутация DOM,
   * лишний ResizeObserver/React-шум и риск гонок. Особенно заметно на
   * data-dshm-collapsed/context/dock-hidden.
   *
   * @param {Element} element элемент.
   * @param {string} name имя dataset-ключа.
   * @param {string|null} value новое значение; null — удалить.
   */
  function setAttrIfChanged(element, name, value) {
    if (value === null) {
      if (element.hasAttribute(name)) element.removeAttribute(name)
      return
    }
    if (element.getAttribute(name) !== value) element.setAttribute(name, value)
  }

  /**
   * Убрать наши кнопки и состояние из чужих доков (цель/очередь), если старый слой
   * успел их туда вставить.
   *
   * @param {Element} dock настоящий док композера.
   */
  function cleanupForeignDocks(dock) {
    for (const foreign of document.querySelectorAll(':is([class$="_dock"], [class*="_dock "])')) {
      if (foreign === dock) continue
      foreign.querySelectorAll('.dshm-tool, .dshm-dock-toggle, [data-dshm-grid]').forEach((element) => element.remove())
      for (const name of ['dshmScroll', 'dshmCollapsed', 'dshmDragging', 'dshmBound', 'dshmEnter', 'dshmSeen', 'dshmTips', 'dshmDragBound', 'dshmReady', 'dshmTouched']) {
        delete foreign.dataset[name]
      }
    }
  }

  /** Ключ скрытых из дока инструментов. */
  const HIDDEN_KEY = 'dshm.dockHidden'

  /** Прочитать скрытые из дока инструменты. */
  function readHidden() {
    try {
      const value = JSON.parse(localStorage.getItem(HIDDEN_KEY) || '[]')
      return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : []
    } catch { return [] }
  }

  /** Записать скрытые из дока инструменты. */
  function writeHidden(list) {
    try { localStorage.setItem(HIDDEN_KEY, JSON.stringify(list)) } catch {}
  }

  /** Ключ инструмента для скрытия/показа: стат-кнопки тоже участвуют. */
  function dockKey(source) {
    const key = sourceKey(source)
    if (key !== '') return key
    const aria = (source.getAttribute('aria-label') || '').trim()
    if (/^Ходов|Turns\b/iu.test(aria)) return 'stat:activity'
    if (/токен|oken/iu.test(aria)) return 'stat:tokens'
    if (/контекст|context/iu.test(aria)) return 'stat:context'
    return ''
  }

  /** Ключ «док свёрнут». */
  const COLLAPSED_KEY = 'dshm.dockCollapsed'

  /** Прочитать состояние «док свёрнут». */
  function readCollapsed() {
    try { return localStorage.getItem(COLLAPSED_KEY) === '1' } catch { return false }
  }

  /** Записать состояние «док свёрнут». */
  function writeCollapsed(value) {
    try { localStorage.setItem(COLLAPSED_KEY, value ? '1' : '0') } catch {}
  }

  /** Ключ сохранённого порядка дока. */
  const ORDER_KEY = 'dshm.dockOrder'

  /** Прочитать сохранённый порядок инструментов. */
  function readOrder() {
    try {
      const value = JSON.parse(localStorage.getItem(ORDER_KEY) || '[]')
      return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : []
    } catch { return [] }
  }

  /** Записать порядок инструментов. */
  function writeOrder(list) {
    try { localStorage.setItem(ORDER_KEY, JSON.stringify(list)) } catch {}
  }

  /** Ключ источника для сетки/закрепления. */
  function sourceKey(source) {
    if (source.dataset.dshmTool !== undefined) return source.dataset.dshmTool
    if (source.dataset.dshmAction !== undefined) return source.dataset.dshmAction
    return ''
  }

  /**
   * Короткая подпись для плитки сетки инструментов.
   *
   * @param {Element} source кнопка дока или клиента.
   * @returns {string} подпись.
   */
  function toolLabel(source) {
    const aria = (source.getAttribute('aria-label') || source.title || '').trim()
    if (/^(Ходов|Turns)[:\s]/iu.test(aria)) return tr('Статистика')
    if (/субагент|subagent/iu.test(aria)) return tr('Субагенты')
    if (/фоновая задача|background task/iu.test(aria)) return tr('Фоновые задачи')
    if (/токен|oken/i.test(aria)) return tr('Токены')
    if (/контекст|context/i.test(aria)) return tr('Контекст')
    return aria.length > 28 ? `${aria.slice(0, 27)}…` : aria
  }

  /** Токен экземпляра слоя: помечает шторки, созданные именно этим слоем. */
  const SHEET_TOKEN = `${String(Date.now())}-${String(Math.random()).slice(2, 8)}`

  /** Показывался ли брифинг в этой загрузке страницы. */
  let onboardingShown = false

  /**
   * Показать короткий брифинг первого запуска.
   *
   * @param {boolean} force показать заново, даже если уже видели.
   */
  function showOnboarding(force = false) {
    if (!force) {
      if (onboardingShown || document.querySelector('.dshm-onboard') !== null) return
      try { if (localStorage.getItem('dshm.onboardingSeen') === '1') return } catch { return }
    } else {
      document.querySelector('.dshm-onboard')?.remove()
    }
    onboardingShown = true
    const steps = [
      { icon: '⌘', title: 'DDeck — это ваш компьютер', text: 'Чаты, файлы, терминал и настройки работают на Mac. Телефон только показывает и управляет.' },
      { icon: '⋯', title: 'Нижняя панель — быстрые инструменты', text: 'Листайте её влево-вправо. Кнопка с точками открывает все инструменты; свайп вверх по панели делает то же самое.' },
      { icon: '☑', title: 'Соберите панель под себя', text: 'В сетке нажмите «Изменить» и коснитесь плитки: инструмент убирается из панели или возвращается. Лишние остаются в меню.' },
      { icon: '↔', title: 'Порядок и управление', text: 'Долгое нажатие на иконке — перетащить. Шеврон справа сворачивает панель. Настройки — «Вы вошли в DeepSeek».' },
    ]
    let step = 0
    const overlay = document.createElement('div')
    overlay.className = 'dshm-onboard'
    overlay.dataset.dshmShow = '0'
    overlay.setAttribute('role', 'dialog')
    overlay.setAttribute('aria-modal', 'true')
    overlay.setAttribute('aria-label', tr('Как пользоваться DDeck'))
    const card = document.createElement('div')
    card.className = 'dshm-onboard-card'
    const icon = document.createElement('div')
    icon.className = 'dshm-onboard-icon'
    const title = document.createElement('div')
    title.className = 'dshm-onboard-title'
    const text = document.createElement('p')
    text.className = 'dshm-onboard-text'
    const foot = document.createElement('div')
    foot.className = 'dshm-onboard-foot'
    const dots = document.createElement('div')
    dots.className = 'dshm-onboard-dots'
    const actions = document.createElement('div')
    actions.className = 'dshm-onboard-actions'
    const skip = document.createElement('button')
    skip.type = 'button'
    skip.className = 'dshm-onboard-skip'
    skip.textContent = tr('Пропустить')
    const next = document.createElement('button')
    next.type = 'button'
    next.className = 'dshm-onboard-next'
    actions.append(skip, next)
    foot.append(dots, actions)
    card.append(icon, title, text, foot)
    overlay.append(card)

    const finish = () => {
      try { localStorage.setItem('dshm.onboardingSeen', '1') } catch {}
      overlay.dataset.dshmShow = '0'
      window.setTimeout(() => overlay.remove(), 220)
    }
    const render = () => {
      const current = steps[step]
      icon.textContent = current.icon
      title.textContent = tr(current.title)
      text.textContent = tr(current.text)
      dots.replaceChildren(...steps.map((_, index) => {
        const dot = document.createElement('span')
        dot.className = 'dshm-onboard-dot'
        if (index === step) dot.dataset.dshmActive = '1'
        return dot
      }))
      next.textContent = step === steps.length - 1 ? tr('Понятно') : tr('Далее')
      skip.textContent = step === steps.length - 1 ? tr('Закрыть') : tr('Пропустить')
    }
    skip.addEventListener('click', finish)
    next.addEventListener('click', () => {
      if (step === steps.length - 1) {
        finish()
        return
      }
      step += 1
      render()
    })
    render()
    document.body.appendChild(overlay)
    window.requestAnimationFrame(() => { overlay.dataset.dshmShow = '1' })
  }

  /** Закрыть сетку инструментов. */
  function closeToolGrid() {
    const grid = document.querySelector('.dshm-grid')
    const scrim = document.querySelector('.dshm-grid-scrim')
    if (grid !== null) grid.dataset.dshmShow = '0'
    if (scrim !== null) scrim.dataset.dshmShow = '0'
    window.setTimeout(() => {
      grid?.remove()
      scrim?.remove()
    }, 220)
  }

  /**
   * Открыть сетку всех инструментов: док листается, а сетка показывает всё сразу.
   */
  function openToolGrid() {
    if (document.querySelector('.dshm-grid') !== null) {
      closeToolGrid()
      return
    }
    const dock = composerDock()
    if (dock === null) return
    const scrim = document.createElement('div')
    scrim.className = 'dshm-grid-scrim'
    scrim.dataset.dshmShow = '0'
    scrim.addEventListener('click', closeToolGrid)
    const grid = document.createElement('div')
    grid.className = 'dshm-grid'
    grid.setAttribute('role', 'dialog')
    grid.setAttribute('aria-label', tr('Все инструменты'))
    grid.dataset.dshmShow = '0'
    const header = document.createElement('div')
    header.className = 'dshm-grid-header'
    const title = document.createElement('div')
    title.className = 'dshm-grid-title'
    title.textContent = tr('Инструменты')
    const edit = document.createElement('button')
    edit.type = 'button'
    edit.className = 'dshm-grid-edit'
    edit.textContent = tr('Изменить')
    edit.setAttribute('aria-label', tr('Настройка нижней панели'))
    const reset = document.createElement('button')
    reset.type = 'button'
    reset.className = 'dshm-grid-edit dshm-grid-reset'
    reset.textContent = tr('Сбросить')
    reset.setAttribute('aria-label', tr('Вернуть все инструменты в панель'))
    reset.dataset.dshmHidden = '1'
    edit.addEventListener('click', () => {
      const active = grid.dataset.dshmEdit === '1'
      grid.dataset.dshmEdit = active ? '0' : '1'
      edit.dataset.dshmActive = active ? '0' : '1'
      edit.textContent = active ? tr('Изменить') : tr('Готово')
      reset.dataset.dshmHidden = active ? '1' : '0'
    })
    reset.addEventListener('click', () => {
      writeHidden([])
      for (const cell of grid.querySelectorAll('.dshm-grid-cell')) {
        cell.dataset.dshmDockHidden = '0'
      }
    })
    const info = document.createElement('button')
    info.type = 'button'
    info.className = 'dshm-grid-info'
    info.setAttribute('aria-label', tr('Как пользоваться'))
    info.textContent = '?'
    info.addEventListener('click', () => {
      closeToolGrid()
      window.setTimeout(() => showOnboarding(true), 120)
    })
    const close = document.createElement('button')
    close.type = 'button'
    close.className = 'dshm-grid-close'
    close.setAttribute('aria-label', tr('Закрыть'))
    close.textContent = '×'
    close.addEventListener('click', closeToolGrid)
    header.append(title, edit, reset, info, close)
    const search = document.createElement('input')
    search.className = 'dshm-grid-search'
    search.type = 'search'
    search.placeholder = tr('Поиск инструмента')
    search.setAttribute('aria-label', tr('Поиск инструмента'))
    const cells = document.createElement('div')
    cells.className = 'dshm-grid-cells'

    const sources = [
      ...[...dock.querySelectorAll('button')].filter((button) => button.dataset.dshmTool === undefined
        && button.dataset.dshmAction === undefined && button.dataset.dshmGrid === undefined
        && !button.classList.contains('dshm-dock-toggle')),
      ...[...dock.querySelectorAll('[data-dshm-tool], [data-dshm-action]')],
    ]
    const synonyms = uiLang() === 'en'
      ? {
          menu: 'sidebar sessions drawer',
          newSession: 'new chat session',
          search: 'search find',
          plugins: 'plugins extensions',
          tasks: 'automations schedule tasks',
          files: 'files terminal right panel',
          agents: 'agent team agents',
          subagents: 'subagents agents',
          jobs: 'background tasks jobs',
        }
      : {
          menu: 'сессии ящик боковая панель',
          newSession: 'новый чат сессия',
          search: 'поиск найти',
          plugins: 'плагины расширения',
          tasks: 'автозадачи расписание автоматические',
          files: 'файлы терминал правая панель',
          agents: 'команда агентов команда',
          subagents: 'субагенты агенты',
          jobs: 'фоновые задачи фон',
        }
    const hidden = readHidden()
    for (const source of sources) {
      const key = dockKey(source)
      const cell = document.createElement('button')
      cell.type = 'button'
      cell.className = 'dshm-grid-cell'
      cell.dataset.dshmKey = key
      cell.dataset.dshmPinnable = key === '' ? '0' : '1'
      const label = toolLabel(source)
      const extra = key === '' ? '' : (synonyms[key] ?? '')
      cell.dataset.dshmLabel = `${label} ${extra}`.toLowerCase()
      cell.dataset.dshmDockHidden = key !== '' && hidden.includes(key) ? '1' : '0'
      const icon = source.querySelector('svg')
      if (icon !== null) cell.appendChild(icon.cloneNode(true))
      const labelElement = document.createElement('span')
      labelElement.textContent = label
      cell.appendChild(labelElement)
      cell.addEventListener('click', () => {
        tapHaptic()
        if (grid.dataset.dshmEdit === '1') {
          if (cell.dataset.dshmPinnable !== '1') return
          const list = readHidden()
          const index = list.indexOf(key)
          if (index >= 0) list.splice(index, 1)
          else list.push(key)
          writeHidden(list)
          cell.dataset.dshmDockHidden = list.includes(key) ? '1' : '0'
          return
        }
        closeToolGrid()
        window.setTimeout(() => source.click(), 120)
      })
      cells.appendChild(cell)
    }
    if (cells.children.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'dshm-grid-empty'
      empty.textContent = tr('Инструменты появятся, когда откроется чат')
      cells.appendChild(empty)
    }
    search.addEventListener('input', () => {
      const query = search.value.trim().toLowerCase()
      for (const cell of cells.querySelectorAll('.dshm-grid-cell')) {
        cell.dataset.dshmHidden = query !== '' && !cell.dataset.dshmLabel.includes(query) ? '1' : '0'
      }
    })
    grid.append(header, search, cells)
    document.body.append(scrim, grid)
    window.requestAnimationFrame(() => {
      scrim.dataset.dshmShow = '1'
      grid.dataset.dshmShow = '1'
    })
  }

  /**
   * Долгое нажатие с перетаскиванием: инструменты дока можно менять местами.
   *
   * Короткое нажатие остаётся нажатием, горизонтальный свайп — обычная прокрутка.
   * После удержания 300 мс кнопка «приподнимается», движение меняет порядок, отпускание
   * сохраняет его в localStorage.
   *
   * @param {Element} dock контейнер дока.
   */
  function bindDockDrag(dock) {
    if (dock.dataset.dshmDragBound === '1') return
    dock.dataset.dshmDragBound = '1'
    // Android WebView открывает меню выделения/контекстное меню на долгом
    // нажатии и отбирает жест — перетаскивание не начиналось. Гасим его.
    dock.addEventListener('contextmenu', (event) => event.preventDefault(), { capture: true })
    let candidate = null
    let dragging = null
    let timer = 0
    let startX = 0
    let startY = 0
    let suppressClickUntil = 0
    // Горизонтальная прокрутка дока: touch-action:none нужен для долгого
    // нажатия/перетаскивания, поэтому прокрутку ведём вручную, с инерцией.
    let scrolling = false
    let lastX = 0
    let velocity = 0
    let momentumFrame = 0

    /** Все переставляемые кнопки, кроме несъёмной сетки. */
    const movable = () => [...dock.querySelectorAll('[data-dshm-tool], [data-dshm-action]')]
      .filter((button) => !button.hasAttribute('data-dshm-grid'))

    const stopMomentum = () => {
      if (momentumFrame !== 0) {
        window.cancelAnimationFrame(momentumFrame)
        momentumFrame = 0
      }
    }
    const startMomentum = () => {
      stopMomentum()
      const step = () => {
        momentumFrame = 0
        if (Math.abs(velocity) < 0.5) return
        dock.scrollLeft += velocity
        velocity *= 0.92
        momentumFrame = window.requestAnimationFrame(step)
      }
      if (Math.abs(velocity) >= 0.5) momentumFrame = window.requestAnimationFrame(step)
    }

    const finish = () => {
      window.clearTimeout(timer)
      if (scrolling) startMomentum()
      scrolling = false
      edgeDirection = 0
      if (edgeFrame !== 0) {
        window.cancelAnimationFrame(edgeFrame)
        edgeFrame = 0
      }
      if (dragging !== null) {
        dragging.classList.remove('dshm-dragging')
        dock.dataset.dshmDragging = '0'
        dock.style.touchAction = ''
        writeOrder(movable().map((button) => sourceKey(button)).filter((key) => key !== ''))
        suppressClickUntil = Date.now() + 350
      }
      candidate = null
      dragging = null
    }

    dock.addEventListener('pointerdown', (event) => {
      stopMomentum()
      scrolling = false
      velocity = 0
      const target = event.target instanceof Element ? event.target.closest('[data-dshm-tool], [data-dshm-action]') : null
      if (target === null || target.hasAttribute('data-dshm-grid')) return
      candidate = target
      startX = event.clientX
      startY = event.clientY
      lastX = event.clientX
      // Захват указателя: движение продолжает приходить в док, даже если палец
      // ушёл за пределы кнопки/контейнера.
      try { target.setPointerCapture(event.pointerId) } catch { /* старые WebView */ }
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        if (candidate === null) return
        stopMomentum()
        dragging = candidate
        tapHaptic()
        dragging.classList.add('dshm-dragging')
        dock.dataset.dshmDragging = '1'
        dock.style.touchAction = 'none'
        for (const tip of document.querySelectorAll('.dshm-tip')) tip.dataset.dshmShow = '0'
      }, 250)
    }, { passive: true })

    /** Переставить перетаскиваемую кнопку под координату x с FLIP-анимацией соседей. */
    const reorderAt = (x) => {
      const order = movable()
      const before = new Map(order.map((button) => [button, button.getBoundingClientRect()]))
      const target = order.find((button) => {
        if (button === dragging) return false
        const rect = button.getBoundingClientRect()
        return x < rect.left + rect.width / 2
      })
      if (target === undefined) dock.appendChild(dragging)
      else dock.insertBefore(dragging, target)
      // FLIP: остальные кнопки плавно доезжают на новое место.
      for (const [button, oldRect] of before) {
        if (button === dragging) continue
        const newRect = button.getBoundingClientRect()
        const delta = oldRect.left - newRect.left
        if (Math.abs(delta) < 1) continue
        button.animate(
          [{ transform: `translateX(${String(delta)}px)` }, { transform: 'translateX(0)' }],
          { duration: 140, easing: 'cubic-bezier(.2,.8,.2,1)' },
        )
      }
    }

    // Магнит к краям: у края дока прокрутка продолжается сама, чтобы перетащить
    // инструмент через весь список.
    let edgeDirection = 0
    let edgeFrame = 0
    let lastPointerX = 0
    const edgeStep = () => {
      edgeFrame = 0
      if (dragging === null || edgeDirection === 0) return
      const before = dock.scrollLeft
      dock.scrollLeft += edgeDirection * 14
      if (dock.scrollLeft !== before) reorderAt(lastPointerX)
      edgeFrame = window.requestAnimationFrame(edgeStep)
    }
    const updateEdge = (x) => {
      const rect = dock.getBoundingClientRect()
      const next = x < rect.left + 36 ? -1 : x > rect.right - 36 ? 1 : 0
      if (next === edgeDirection) return
      edgeDirection = next
      if (next !== 0 && edgeFrame === 0) edgeFrame = window.requestAnimationFrame(edgeStep)
    }

    dock.addEventListener('pointermove', (event) => {
      if (dragging !== null) {
        if (event.cancelable) event.preventDefault()
        lastPointerX = event.clientX
        reorderAt(lastPointerX)
        updateEdge(lastPointerX)
        return
      }
      if (scrolling) {
        if (event.cancelable) event.preventDefault()
        const delta = lastX - event.clientX
        dock.scrollLeft += delta
        velocity = delta
        lastX = event.clientX
        suppressClickUntil = Date.now() + 350
        return
      }
      if (candidate === null) return
      const dx = event.clientX - startX
      const dy = event.clientY - startY
      if (Math.abs(dx) > 10 && Math.abs(dx) >= Math.abs(dy)) {
        window.clearTimeout(timer)
        candidate = null
        scrolling = true
        lastX = event.clientX
        velocity = 0
        suppressClickUntil = Date.now() + 350
        if (event.cancelable) event.preventDefault()
        return
      }
      if (Math.abs(dy) > 14 || Math.abs(dx) > 14) {
        window.clearTimeout(timer)
        candidate = null
      }
    }, { passive: false })

    dock.addEventListener('pointerup', finish)
    dock.addEventListener('pointercancel', finish)
    dock.addEventListener('click', (event) => {
      if (Date.now() < suppressClickUntil) {
        event.preventDefault()
        event.stopPropagation()
      }
    }, true)
  }

  /**
   * Кнопка-действие нижней панели: нажатие просто вызывает скрытую кнопку клиента.
   *
   * Так в док попадают навигация и панели без дублирования логики клиента.
   *
   * @param {string} key стабильный ключ.
   * @param {string} label подпись/aria.
   * @param {string} svg иконка.
   * @param {() => Element|undefined|null} findSource поиск исходной кнопки.
   * @param {Element} dock контейнер дока.
   * @returns {Element|undefined} созданная кнопка.
   */
  function createActionButton(key, label, svg, findSource, dock) {
    const existing = dock.querySelector(`[data-dshm-action="${key}"]`)
    const source = findSource()
    if (existing !== null) {
      if (source !== null && source !== undefined) {
        delete existing.dataset.dshmMissing
        return existing
      }
      const misses = Number(existing.dataset.dshmMissing ?? 0) + 1
      existing.dataset.dshmMissing = String(misses)
      if (misses < 5) return existing
      existing.remove()
    }
    if (source === null || source === undefined) return undefined
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.dshmAction = key
    button.className = 'dshm-tool'
    button.setAttribute('aria-label', label)
    button.title = label
    button.innerHTML = svg
    button.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      tapHaptic()
      const dockElement = button.parentElement
      if (dockElement !== null) delete dockElement.dataset.dshmUnread
      if (key === 'search' && !drawerOpen) {
        // Открываем native drawer ДО клика по поиску: иначе поиск создаётся
        // внутри ещё закрытого ящика и поле остаётся за viewport.
        setDrawer(true)
        window.setTimeout(() => findSource()?.click(), 300)
      } else {
        const source = findSource()
        if (source === null || source === undefined) return
        source.click()
      }
      // Подсветка «инструмент открыт»: панель/ящик появляются после клика,
      // поэтому состояние снимаем чуть позже.
      const sync = () => {
        if (key === 'menu') {
          button.setAttribute('aria-expanded', document.documentElement.hasAttribute('data-dshm-drawer') ? 'true' : 'false')
        } else if (key === 'files') {
          button.setAttribute('aria-expanded', rightPanelVisible ? 'true' : 'false')
        }
      }
      for (const delay of [80, 300, 800]) window.setTimeout(sync, delay)
    })
    dock.appendChild(button)
    return button
  }


  /**
   * Кнопка-шеврон в строке композера, как у нативных меню модели/доступа.
   *
   * Сам док при сворачивании исчезает целиком; шеврон остаётся на своём месте
   * и меняет направление стрелки. Раньше он жил внутри дока и исчезал вместе с
   * ним, поэтому свернуть/развернуть можно было только сеткой «Все инструменты».
   */
  function ensureDockToggle(dock) {
    const trailing = [...document.querySelectorAll(':is([class$="_trailing"], [class*="_trailing "])')]
      .find((element) => element.closest('[class*="_composerStack"]') !== null
        && element.getBoundingClientRect().width > 0
        && element.querySelector('button') !== null)
    const oldDockToggle = dock?.querySelector('.dshm-dock-toggle')
    if (oldDockToggle !== null && oldDockToggle !== undefined) oldDockToggle.remove()
    if (trailing === undefined) {
      document.querySelector('.dshm-dock-toggle')?.remove()
      return
    }
    let toggle = trailing.querySelector('.dshm-dock-toggle')
    if (toggle === null) {
      toggle = document.createElement('button')
      toggle.type = 'button'
      toggle.className = 'dshm-dock-toggle'
      toggle.innerHTML = '<span class="dshm-dock-toggle-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M4 12h10M4 17h16"/></svg></span><span class="dshm-dock-toggle-arrow" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg></span>'
      toggle.addEventListener('click', (event) => {
        event.preventDefault()
        event.stopPropagation()
        tapHaptic()
        const next = document.documentElement.getAttribute('data-dshm-dock-collapsed') !== '1'
        writeCollapsed(next)
        setAttrIfChanged(document.documentElement, 'data-dshm-dock-collapsed', next ? '1' : '0')
      })
    }
    const activity = [...trailing.children]
      .find((element) => /activity/iu.test(String(element.className)))
    const primary = [...trailing.querySelectorAll('button')]
      .find((button) => /primary/iu.test(String(button.className)))
    const anchor = activity ?? primary ?? null
    if (toggle.parentElement !== trailing) trailing.insertBefore(toggle, anchor)
    else if (toggle.nextElementSibling !== anchor) trailing.insertBefore(toggle, anchor)
    const collapsed = readCollapsed()
    const label = collapsed ? tr('Развернуть панель инструментов') : tr('Свернуть панель инструментов')
    setAttrIfChanged(toggle, 'aria-expanded', collapsed ? 'false' : 'true')
    setAttrIfChanged(toggle, 'aria-label', label)
    setAttrIfChanged(toggle, 'title', label)
  }

  /**
   * Обновить градиенты-подсказки прокрутки дока по его позиции.
   *
   * @param {Element} dock контейнер дока.
   */
  function syncDockScroll(dock) {
    const max = dock.scrollWidth - dock.clientWidth
    const left = dock.scrollLeft
    const next = max <= 1 ? 'none' : left <= 8 ? 'start' : left >= max - 8 ? 'end' : 'middle'
    setAttrIfChanged(dock, 'data-dshm-scroll', next)
  }

  /**
   * Нижняя панель инструментов и кнопка сворачивания ящика.
   *
   * Владелец продукта: длинные подписи статистики не нужны — нужны кнопки. Клиент
   * уже даёт кнопки статистики с полным текстом в aria-label и открывает по нажатию
   * родные диалоги, поэтому подписи прячем, а кнопки делаем квадратными 44 px.
   * Скрытые кнопки шапки (команда агентов, субагенты, фоновые задачи) переносим в
   * панель: до них нельзя дотянуться, а их панели превращаем в нижние шторки.
   */
  /**
   * Подпись статистики субагентов в DSH.
   *
   * rc.1: «2 субагента» (число первым). rc.5: «Субагент 2» / «Субагенты 2»
   * (число последним, ключи count.total.one/other). Обе формы содержат слово
   * и цифру; tool-title «Создать субагент» цифры не содержит и не подходит.
   */
  const SUBAGENT_STAT = /^(?=.*(субагент|subagent))(?=.*\d).*$/iu

  /** То же для фоновых задач: rc.5 — «Фоновые задачи: 2». */
  const JOB_STAT = /^(?=.*(фонов|background))(?=.*\d).*$/iu

  function markStats() {
    const dock = composerDock()
    if (dock !== null) {
      cleanupForeignDocks(dock)
      for (const element of dock.querySelectorAll('[data-dshm-meta]')) element.removeAttribute('data-dshm-meta')
      const icons = {
        agents: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><path d="M9 11a4 4 0 1 0-4-4 4 4 0 0 0 4 4Zm7 0a3 3 0 1 0-3-3 3 3 0 0 0 3 3Zm-7 2c-3.3 0-6 1.8-6 4v2h12v-2c0-2.2-2.7-4-6-4Zm7 0c-.4 0-.9 0-1.3.1A5.7 5.7 0 0 1 17 17v2h5v-2c0-1.9-2.2-3.5-5-3.5Z"/></svg>',
        subagents: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="2.2"/><circle cx="5" cy="19" r="2.2"/><circle cx="19" cy="19" r="2.2"/><path d="M12 7.2V12M12 12H5v4.8M12 12h7v4.8"/></svg>',
        jobs: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
      }
      createToolButton('agents', /Команда агентов|Agent team/i, tr('Команда агентов'), icons.agents, dock)
      // DSH 0.2.2-rc.5 moved these counters into the session header and changed
      // the wording: «Субагенты 2» / «Фоновые задачи: 2» (count at the end).
      // Match by meaning + a digit, so both rc.1 and rc.5 forms work.
      createToolButton('subagents', SUBAGENT_STAT, tr('Субагенты'), icons.subagents, dock)
      createToolButton('jobs', JOB_STAT, tr('Фоновые задачи'), icons.jobs, dock)

      // Навигация и панели — рядом со статистикой, всё под большим пальцем.
      const navIcons = {
        menu: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M4 12h10M4 17h16"/></svg>',
        newSession: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
        search: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/></svg>',
        plugins: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/></svg>',
        tasks: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
        files: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><rect x="3.5" y="4" width="17" height="16" rx="2"/><path d="M9 4v16"/></svg>',
      }
      const findButton = (pattern) => [...document.querySelectorAll('button')]
        .find((button) => pattern.test((button.getAttribute('aria-label') || '').trim()))
      createActionButton('menu', tr('Боковое меню'), navIcons.menu, () => document.querySelector('.dshm-menu'), dock)
      createActionButton('newSession', tr('Новая сессия'), navIcons.newSession,
        () => findButton(/^(Новая сессия( в|$)|New session( in|$)|新建会话)/iu), dock)
      createActionButton('search', tr('Поиск сессий'), navIcons.search,
        () => findButton(/^(Поиск сессий|Поиск сеансов|Search sessions|搜索会话|搜索)$/iu), dock)
      createActionButton('plugins', tr('Плагины'), navIcons.plugins,
        () => findButton(/^(Плагины|Plugins|插件)$/iu), dock)
      createActionButton('tasks', tr('Автоматические задачи'), navIcons.tasks,
        () => findButton(/^(Автоматические задачи|Задачи автоматизации|Automations|自动任务)$/iu), dock)
      createActionButton('files', tr('Правая панель'), navIcons.files,
        () => {
          // Стабильные data-хуки вместо переводимых aria-label.
          const expand = document.querySelector('[data-sidebar-right-expand]')
          const close = [...document.querySelectorAll('[data-sidebar-right-toggle]')]
            .find((button) => button.getBoundingClientRect().width > 0)
          return rightPanelVisible ? (close ?? expand) : (expand ?? close)
        }, dock)

      // Бейджи-счётчики и подсветка открытых панелей: док показывает состояние,
      // а не только запускает действия.
      const setBadge = (button, count) => {
        if (button === null || button === undefined) return
        let badge = button.querySelector('.dshm-badge')
        if (count > 0) {
          if (badge === null) {
            badge = document.createElement('span')
            badge.className = 'dshm-badge'
            button.appendChild(badge)
          }
          badge.textContent = String(count)
        } else if (badge !== null) badge.remove()
      }
      const refreshCount = (key, pattern) => {
        const button = dock.querySelector(`[data-dshm-tool="${key}"]`)
        if (button === null) return
        const source = [...document.querySelectorAll('button')]
          .find((candidate) => !candidate.classList.contains('dshm-tool')
            && pattern.test(candidate.getAttribute('aria-label') ?? ''))
        if (source === undefined) return
        // Подпись кнопки остаётся локализованной; обновляем только счётчик.
        const aria = source.getAttribute('aria-label') || ''
        const match = /(\d+)/u.exec(aria)
        setBadge(button, match === null ? 0 : Number(match[1]))
      }
      refreshCount('subagents', SUBAGENT_STAT)
      refreshCount('jobs', JOB_STAT)
      // Кнопка-сетка: альтернатива свайпу вверх, всегда в начале дока.
      if (dock.querySelector('[data-dshm-grid]') === null) {
        const gridButton = document.createElement('button')
        gridButton.type = 'button'
        gridButton.dataset.dshmGrid = ''
        gridButton.className = 'dshm-tool'
        gridButton.setAttribute('aria-label', tr('Все инструменты'))
        gridButton.title = tr('Все инструменты')
        gridButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><circle cx="6" cy="6" r="2"/><circle cx="12" cy="6" r="2"/><circle cx="18" cy="6" r="2"/><circle cx="6" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="18" cy="12" r="2"/><circle cx="6" cy="18" r="2"/><circle cx="12" cy="18" r="2"/><circle cx="18" cy="18" r="2"/></svg>'
        gridButton.addEventListener('click', (event) => {
          event.preventDefault()
          event.stopPropagation()
          tapHaptic()
          if (dock !== null) delete dock.dataset.dshmUnread
          openToolGrid()
        })
        dock.insertBefore(gridButton, dock.firstChild)
      } else if (dock.firstElementChild?.dataset.dshmGrid === undefined) {
        dock.insertBefore(dock.querySelector('[data-dshm-grid]'), dock.firstChild)
      }

      ensureDockToggle(dock)
      setAttrIfChanged(document.documentElement, 'data-dshm-dock-collapsed', readCollapsed() ? '1' : '0')
      if (dock.dataset.dshmSeen !== '1') {
        dock.dataset.dshmSeen = '1'
        dock.dataset.dshmEnter = '1'
        window.setTimeout(() => { delete dock.dataset.dshmEnter }, 260)
      }

      // Первый запуск: брифинг и подсказка, что док листается и раскрывается.
      showOnboarding(false)
      try {
        if (localStorage.getItem('dshm.dockHintShown') !== '1') {
          localStorage.setItem('dshm.dockHintShown', '1')
          const hint = document.createElement('div')
          hint.className = 'dshm-dock-hint'
          hint.textContent = tr('Листайте панель · удерживайте иконку, чтобы переставить')
          document.body.appendChild(hint)
          window.requestAnimationFrame(() => { hint.dataset.dshmShow = '1' })
          window.setTimeout(() => {
            hint.dataset.dshmShow = '0'
            window.setTimeout(() => hint.remove(), 300)
          }, 5_500)
        }
      } catch {}

      // Бегущие фоновые задачи: пульсирующий бейдж.
      const jobsTool = dock.querySelector('[data-dshm-tool="jobs"]')
      if (jobsTool !== null) {
        setAttrIfChanged(jobsTool, 'data-dshm-running', /выполняется|running/i.test(jobsTool.getAttribute('aria-label') ?? '') ? '1' : '0')
      }

      // Живое состояние: идёт ход, заполнение контекста, вспышка завершения.
      const busy = [...document.querySelectorAll('button')]
        .some((button) => /^(Остановить|Stop|停止)\b/u.test((button.getAttribute('aria-label') ?? '').trim()))
      const wasBusy = dock.dataset.dshmBusy === '1'
      setAttrIfChanged(dock, 'data-dshm-busy', busy ? '1' : '0')
      if (wasBusy && !busy) {
        dock.dataset.dshmDone = '1'
        window.setTimeout(() => { delete dock.dataset.dshmDone }, 1_200)
        const away = document.documentElement.hasAttribute('data-dshm-drawer')
          || rightPanelVisible || onSecondaryScreen() || document.hidden
        if (away) dock.dataset.dshmUnread = '1'
      }
      const contextSource = [...dock.querySelectorAll('button')]
        .find((button) => /контекст|context/iu.test(button.getAttribute('aria-label') ?? ''))
      if (contextSource !== undefined) {
        setAttrIfChanged(contextSource, 'data-dshm-context-tool', '1')
        const match = /(\d+)\s*%/u.exec(contextSource.getAttribute('aria-label') ?? '')
        const percent = match === null ? 0 : Number(match[1])
        setAttrIfChanged(dock, 'data-dshm-context', percent >= 95 ? 'crit' : percent >= 80 ? 'warn' : 'ok')
      }

      // Скрытые в сетке инструменты не рисуются в доке (но остаются в меню).
      const hiddenKeys = readHidden()
      for (const element of dock.querySelectorAll('[data-dshm-tool], [data-dshm-action]')) {
        const key = sourceKey(element)
        setAttrIfChanged(element, 'data-dshm-dock-hidden', hiddenKeys.includes(key) ? '1' : null)
      }
      for (const button of dock.querySelectorAll('button')) {
        if (button.dataset.dshmTool !== undefined || button.dataset.dshmAction !== undefined) continue
        const key = dockKey(button)
        if (key === '') continue
        const wrapper = button.closest('[data-composer-stat]') ?? button.parentElement
        if (wrapper === null) continue
        setAttrIfChanged(wrapper, 'data-dshm-dock-hidden', hiddenKeys.includes(key) ? '1' : null)
      }

      // Стабильный порядок: скрытые не мешают, дальше сохранённый порядок и новые.
      const defaultOrder = ['agents', 'subagents', 'jobs', 'menu', 'newSession', 'search', 'plugins', 'tasks', 'files']
      const keyOf = (element) => element.dataset.dshmTool || element.dataset.dshmAction || ''
      const currentOrder = [...dock.children].map(keyOf).filter((key) => key !== '')
      rightPanelVisible = document.querySelector('[data-sidebar-right-open]') !== null
      setAttrIfChanged(document.documentElement, 'data-dshm-right-open', rightPanelVisible ? '' : null)
      const rightOpen = rightPanelVisible
      const contextual = rightOpen && currentOrder.includes('files') ? ['files'] : []
      const savedOrder = readOrder().filter((key) => currentOrder.includes(key) && !contextual.includes(key))
      const desired = [
        ...contextual,
        ...savedOrder,
        ...defaultOrder.filter((key) => currentOrder.includes(key)
          && !contextual.includes(key) && !savedOrder.includes(key)),
      ]
      if (currentOrder.join(',') !== desired.join(',')) {
        for (const key of desired) {
          const element = dock.querySelector(`[data-dshm-tool="${key}"], [data-dshm-action="${key}"]`)
          if (element !== null) dock.appendChild(element)
        }
      }
      bindDockDrag(dock)
      if (dock.dataset.dshmBound !== '') {
        dock.dataset.dshmBound = ''
        dock.addEventListener('scroll', () => syncDockScroll(dock), { passive: true })
        const touched = () => { dock.dataset.dshmTouched = '1' }
        dock.addEventListener('pointerdown', touched, { passive: true })
        dock.addEventListener('touchstart', touched, { passive: true })
        // Свайп вверх по доку раскрывает сетку всех инструментов.
        let swipeStart = null
        dock.addEventListener('touchstart', (event) => {
          const touch = event.touches[0]
          if (touch === undefined) return
          swipeStart = { x: touch.clientX, y: touch.clientY }
        }, { passive: true })
        dock.addEventListener('touchmove', (event) => {
          if (swipeStart === null) return
          const touch = event.touches[0]
          if (touch === undefined) return
          const dy = swipeStart.y - touch.clientY
          const dx = Math.abs(touch.clientX - swipeStart.x)
          if (dy > 36 && dy > dx * 1.6) {
            swipeStart = null
            if (event.cancelable) event.preventDefault()
            openToolGrid()
          }
        }, { passive: false })
        dock.addEventListener('touchend', () => { swipeStart = null }, { passive: true })
      }
      // Пока человек не трогал док, держим его в начале: новые кнопки при отрисовке
      // иначе уводили прокрутку к концу (scroll anchoring клиента).
      if (dock.dataset.dshmTouched !== '1') dock.scrollLeft = 0
      syncDockScroll(dock)

      // Иконки без подписей: долгое нажатие показывает название над кнопкой.
      if (dock.dataset.dshmTips !== '1') {
        dock.dataset.dshmTips = '1'
        let tip = null
        let timer = 0
        const hideTip = () => {
          window.clearTimeout(timer)
          if (tip !== null) tip.dataset.dshmShow = '0'
        }
        const showTip = (button) => {
          if (document.querySelector('.dshm-dragging') !== null) return
          const label = (button.getAttribute('aria-label') || button.title || '').trim()
          if (label === '') return
          if (tip === null) {
            tip = document.createElement('div')
            tip.className = 'dshm-tip'
            document.body.appendChild(tip)
          }
          tip.textContent = label
          const rect = button.getBoundingClientRect()
          tip.style.left = `${Math.min(Math.max(rect.left + rect.width / 2, 60), window.innerWidth - 60)}px`
          tip.style.top = `${Math.max(rect.top - 6, 8)}px`
          tip.dataset.dshmShow = '1'
        }
        dock.addEventListener('pointerdown', (event) => {
          const button = event.target instanceof Element ? event.target.closest('.dshm-tool') : null
          if (button === null) return
          window.clearTimeout(timer)
          timer = window.setTimeout(() => showTip(button), 420)
        }, { passive: true })
        for (const type of ['pointerup', 'pointercancel', 'pointerleave', 'scroll']) {
          dock.addEventListener(type, hideTip, { passive: true })
        }
      }
      // Если шторку закрыли системной «назад»/Escape, снимаем aria-expanded.
      const sheet = document.querySelector('[data-dshm-sheet]')
      for (const button of dock.querySelectorAll('.dshm-tool')) {
        if (button.getAttribute('aria-expanded') === 'true' && sheet === null) button.setAttribute('aria-expanded', 'false')
      }
      // Затемнение шторки не должно оставаться, если клиент закрыл панель сам.
      if (document.querySelector('[data-dshm-sheet]') === null) {
        for (const scrim of document.querySelectorAll('.dshm-sheet-scrim')) {
          scrim.dataset.dshmShow = '0'
          window.setTimeout(() => scrim.remove(), 220)
        }
      }

      // Чужой элемент с нашей меткой (например, правая панель от старой версии
      // слоя) не должен оставаться нижней шторкой.
      for (const marked of document.querySelectorAll('[data-dshm-sheet]')) {
        // Метка от прошлого экземпляра слоя (старая версия/перезагрузка) снимается;
        // шторки текущего экземпляра живут по токену, а не по хэшу клиента.
        if (marked.dataset.dshmSheetToken !== SHEET_TOKEN) {
          marked.removeAttribute('data-dshm-sheet')
          delete marked.dataset.dshmSheetToken
          marked.querySelectorAll('.dshm-sheet-close, .dshm-sheet-handle').forEach((element) => element.remove())
        }
      }
    }

    // Сворачивание ящика внизу, обычной строкой в подвале меню.
    const column = document.querySelector(':is([class$="_sidebarCol"], [class*="_sidebarCol "])')
    if (column !== null && column.querySelector('[data-dshm-collapse]') === null) {
      const collapse = document.createElement('button')
      collapse.type = 'button'
      collapse.dataset.dshmCollapse = ''
      collapse.className = 'dshm-collapse-row'
      collapse.setAttribute('aria-label', tr('Свернуть боковую панель'))
      collapse.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M4 12h10M4 17h16"/></svg><span>' + tr('Свернуть панель') + '</span>'
      collapse.addEventListener('click', (event) => {
        event.preventDefault()
        event.stopPropagation()
        closeDrawer()
      })
      const foot = column.querySelector('[class*="_footArea"]') ?? column.querySelector('[class*="_settingsArea"]')
      ;(foot ?? column).appendChild(collapse)
    }
  }

  /* ── 7. УВЕДОМЛЕНИЯ ЧЕРЕЗ НАТИВНЫЙ МОСТ ───────────────────────────────
   * Штатный мобильный слой на нашей странице не включается — её отдаёт наш
   * шлюз, и для плагина она выглядит настольной. Поэтому наблюдатель за
   * вопросами и завершением хода живёт здесь и зовёт нативный мост
   * приложения, только когда страница скрыта.
   */

  /**
   * Уведомления в фоне, пока страница скрыта.
   *
   * Почему это делает слой, а не плагин компьютера: штатный мобильный слой
   * `dsh-mobile` на нашей странице не включается — её отдаёт наш шлюз, и для
   * плагина она выглядит настольной (`__DSH_MOBILE_FRONTEND__` не равен
   * `dedicated`, host — частный IP). Поэтому его наблюдатель в фоне здесь не
   * работает: проверено — карточка `[data-question-key]` в фоне видна, а
   * вызовов моста ноль; завершение хода тоже молчит. Слой сам смотрит состояние
   * композера и карточки вопросов и зовёт нативный мост приложения.
   */
  const QUESTION_SELECTOR = '[data-question-key],[data-plan-review-key]'

  const seenQuestionKeys = new Set()

  const COMPLETION_GRACE_MS = 8000

  const COMPLETION_MIN_BUSY_MS = 20000

  let bridgeCapabilities = null

  let completionBusy = null

  let completionBusySince = 0

  let completionTimer = 0

  /**
   * Возможности нативного моста приложения.
   *
   * @param {boolean} fresh запросить заново, а не взять кэш.
   * @returns {Promise<unknown>} список возможностей; пустой, если моста нет.
   */
  function bridgeCapabilityList(fresh) {
    const bridge = window.__DSH_MOBILE_NATIVE__
    if (bridge === undefined || typeof bridge.invoke !== 'function') return Promise.resolve([])
    if (!fresh && bridgeCapabilities !== null) return bridgeCapabilities
    const list = Promise.resolve()
      .then(() => (typeof bridge.capabilities === 'function' ? bridge.capabilities() : []))
      .catch(() => [])
    if (!fresh) bridgeCapabilities = list
    return list
  }

  /**
   * Вызвать метод нативного моста, если приложение объявило его возможность.
   *
   * @param {string} capability имя возможности (`notification.notify`, `keyboard.show`).
   * @param {string} method имя метода моста.
   * @param {object} payload аргументы вызова.
   * @param {boolean} [fresh] запросить возможности заново вместо кэша.
   */
  function invokeBridge(capability, method, payload, fresh = false) {
    const bridge = window.__DSH_MOBILE_NATIVE__
    if (bridge === undefined || typeof bridge.invoke !== 'function') return
    void bridgeCapabilityList(fresh).then((capabilities) => {
      if (!Array.isArray(capabilities) || !capabilities.includes(capability)) return
      return bridge.invoke(method, payload)
    }).catch(() => {})
  }

  /**
   * Показать уведомление через нативный мост приложения, если он умеет.
   *
   * @param {string} title заголовок.
   * @param {string} body текст.
   * @param {string} tag метка, по которой Android схлопывает повторы.
   */
  /** Тексты уведомлений на языке интерфейса: страница знает локаль, мост — нет. */
  const NOTIFY_TEXT = {
    ru: { doneTitle: 'Задача завершена', doneBody: 'Задача в DSH завершена', questionTitle: 'Нужен ваш ответ', questionBody: 'DSH ждёт вашего выбора' },
    en: { doneTitle: 'Task finished', doneBody: 'Your DSH task finished', questionTitle: 'Input needed', questionBody: 'DSH waits for your choice' },
    zh: { doneTitle: '任务已完成', doneBody: 'DSH 任务已完成', questionTitle: '需要您的回答', questionBody: 'DSH 正在等待您的选择' },
  }

  /** Выбрать язык уведомлений по языку документа/системы. */
  function notifyStrings() {
    return NOTIFY_TEXT[uiLang()] ?? NOTIFY_TEXT.ru
  }

  /**
   * Человеческое имя текущей сессии для текста уведомления.
   *
   * document.title меняется вместе с чатом; служебный суффикс клиента убираем.
   * Если заголовок пустой/общий, не добавляем шум в уведомление.
   */
  function notificationSessionTitle() {
    const title = String(document.title ?? '')
      .replace(/\s+—\s+DeepSeek Harness$/u, '')
      .trim()
    if (title === '' || title === 'DeepSeek Harness' || title.length > 80) return ''
    return title
  }

  /** Добавить имя сессии к тексту события, не дублируя его. */
  function notifyBodyWithContext(body) {
    const title = notificationSessionTitle()
    return title === '' ? body : body + ' · ' + title
  }

  /**
   * Показать подсказку, если система не разрешает уведомления.
   *
   * Без этого отказ в POST_NOTIFICATIONS выглядел как исчезающие уведомления без
   * причины. Подсказка ведёт в системные настройки уведомлений приложения.
   */
  function showNotifyPermissionHint() {
    if (document.querySelector('.dshm-notify-hint') !== null) return
    const hint = document.createElement('button')
    hint.type = 'button'
    hint.className = 'dshm-notify-hint'
    hint.textContent = tr('Уведомления отключены — включите их в настройках приложения')
    hint.addEventListener('click', () => {
      invokeBridge('notification.settings', 'notification.settings', {})
      hint.remove()
    })
    document.body.appendChild(hint)
    window.setTimeout(() => hint.remove(), 10_000)
  }

  /**
   * Показать уведомление через нативный мост и отреагировать на отказ в разрешении.
   *
   * @param {string} title заголовок.
   * @param {string} body текст.
   * @param {string} tag метка, по которой Android схлопывает повторы.
   */
  function notifyThroughBridge(title, body, tag, kind = 'done') {
    const bridge = window.__DSH_MOBILE_NATIVE__
    if (bridge === undefined || typeof bridge.invoke !== 'function') return
    void bridgeCapabilityList().then((capabilities) => {
      if (!Array.isArray(capabilities) || !capabilities.includes('notification.notify')) return
      return Promise.resolve(bridge.invoke('notification.notify', { title, body, tag: tag.slice(0, 64), kind }))
    }).then((result) => {
      let parsed = result
      if (typeof result === 'string') { try { parsed = JSON.parse(result) } catch {} }
      if (parsed?.error?.code === 'permission_denied') showNotifyPermissionHint()
    }).catch((error) => {
      // Нативный мост бросает Error с текстом «уведомления отключены…», а не
      // возвращает код ошибки. Без этой ветки отказ снова был бы молчаливым.
      const message = String(error?.message ?? error)
      if (/уведомлен|notification|permission|отключен|denied|disabled/iu.test(message)) showNotifyPermissionHint()
    })
  }

  /**
   * Не дать автооткрытию плана накрыть карточку подтверждения.
   *
   * Клиент при появлении plan review сам открывает вкладку «План · Markdown»; на
   * телефоне правая панель презентуется во весь экран и закрывает кнопки
   * «Запросить изменения»/«Подтвердить» (проверено: elementFromPoint в центре
   * карточки отдавал список панели). Панель по-прежнему можно открыть ссылкой
   * «Открыть план целиком»; автоматически закрываем её только один раз на карточку,
   * чтобы не спорить с человеком.
   */
  const autoClosedPlanPanels = new Set()

  function keepPlanCardVisible() {
    const card = document.querySelector('[data-plan-review-key]')
    if (card === null) return
    const key = card.getAttribute('data-plan-review-key')
    if (key === null || key === '' || autoClosedPlanPanels.has(key)) return
    autoClosedPlanPanels.add(key)
    if (autoClosedPlanPanels.size > 10) {
      const oldest = autoClosedPlanPanels.values().next()
      if (!oldest.done) autoClosedPlanPanels.delete(oldest.value)
    }
    closeRightPanel()
  }

  /**
   * Уведомить о вопросе, который появился, пока страница скрыта.
   *
   * Вопрос, который человек видел на экране, не уведомляем: он его уже видел.
   */
  function notifyQuestion() {
    // Если штатный мобильный слой всё-таки включён (страница отдана им, а не
    // нашим шлюзом), у него есть свой наблюдатель — не дублируем уведомления.
    if (document.documentElement.classList.contains('dsh-native-mobile-active')) return
    const card = document.querySelector(QUESTION_SELECTOR)
    if (card === null) return
    const key = card.getAttribute('data-question-key') ?? card.getAttribute('data-plan-review-key')
    if (key === null || key === '') return
    if (!document.hidden) {
      seenQuestionKeys.add(key)
      return
    }
    if (seenQuestionKeys.has(key)) return
    seenQuestionKeys.add(key)
    if (seenQuestionKeys.size > 20) {
      const oldest = seenQuestionKeys.values().next()
      if (!oldest.done) seenQuestionKeys.delete(oldest.value)
    }
    const questionText = notifyStrings()
    notifyThroughBridge(questionText.questionTitle, notifyBodyWithContext(questionText.questionBody), `dsh-task-question-${key}`, 'question')
  }

  /**
   * Идёт ли ход агента — по состоянию композера или кнопке остановки.
   *
   * Кнопки ищем внутри композера, а не по всей странице: на длинной переписке
   * `querySelectorAll('button')` с проверкой каждой подписи каждые 800 мс давал
   * заметную работу (и редкие кадры по 60–120 мс вместе с остальным тиком).
   * Полный обход остаётся запасным путём, когда композера на экране нет.
   */
  function composerBusy() {
    const card = document.querySelector('[data-composer-card]')
    if (card !== null) {
      // Клиент не ставит aria-busy на композер: единственный честный признак —
      // кнопка остановки внутри карточки композера (ru/en/zh).
      return [...card.querySelectorAll('button')]
        .some((button) => /Останов|Stop|停止/iu.test(button.getAttribute('aria-label') || ''))
    }
    return [...document.querySelectorAll('button')]
      .some((button) => /Останов|Stop|停止/iu.test(button.getAttribute('aria-label') || ''))
  }

  /** Уведомить о завершении хода, если оно случилось, пока страница скрыта. */
  function notifyCompletedTurn() {
    completionTimer = 0
    if (document.documentElement.classList.contains('dsh-native-mobile-active')) return
    if (!document.hidden) return
    if (document.querySelector(QUESTION_SELECTOR) !== null) return
    const doneText = notifyStrings()
    notifyThroughBridge(doneText.doneTitle, notifyBodyWithContext(doneText.doneBody), 'dsh-task-done', 'done')
  }

  /**
   * Отследить переход «работает → свободен» и уведомить о завершении.
   *
   * Короткий ход ждёт паузу в несколько секунд: композер мигает между шагами, и
   * уведомление на каждом шаге было бы шумом. Ход, который держал композер
   * дольше двадцати секунд, уведомляет сразу — это уже не мигание.
   */
  function watchCompletion() {
    const busy = composerBusy()
    if (completionBusy === null) {
      completionBusy = busy
      if (busy) completionBusySince = Date.now()
      return
    }
    if (busy === completionBusy) return
    completionBusy = busy
    if (busy) {
      completionBusySince = Date.now()
      if (completionTimer !== 0) {
        clearTimeout(completionTimer)
        completionTimer = 0
      }
      return
    }
    if (!document.hidden) return
    if (Date.now() - completionBusySince >= COMPLETION_MIN_BUSY_MS) {
      notifyCompletedTurn()
      return
    }
    if (completionTimer === 0) completionTimer = setTimeout(notifyCompletedTurn, COMPLETION_GRACE_MS)
  }

  /* ── 8. КОМПОЗЕР, ОЧЕРЕДЬ И ПОДПИСИ ─────────────────────────────────────
   * Подсказка про Cmd/Ctrl+Enter — настольная: системная клавиатура телефона
   * такую комбинацию не присылает. Заменяем её на то, что произойдёт на самом
   * деле, и делаем это не чаще раза в секунду.
   */

  /**
   * Подсказка в поле ввода про Cmd/Ctrl+Enter — настольная.
   *
   * Пока агент работает и в очереди есть сообщения, клиент пишет в подсказке
   * «Cmd/Ctrl+Enter — отправить всю очередь с вмешательством». На телефоне такой
   * комбинации нет: системная клавиатура не присылает Ctrl, и подсказка обещает
   * жест, которого человек не может сделать. Заменяем на то, что произойдёт на
   * самом деле: очередь уйдёт после ответа.
   *
   * Подсказку рисует клиент, поэтому её текст — его узел. Замена идёт через
   * MutationObserver ниже, и чтобы поток переписки не гонял поиск по странице на
   * каждом кадре, у перевода есть шаг в секунду: подсказка не настолько срочная.
   */
  const QUEUE_HINT = /^Cmd\/Ctrl\+Enter/u

  const QUEUE_HINT_MOBILE = {
    ru: 'Очередь уйдёт после ответа',
    en: 'The queue will be sent after the reply',
    zh: '消息将在回复后发送',
  }

  let translatedAt = 0

  let placeholderNode = null

  function translateQueueHint() {
    // Узел подсказки кэшируем: поиск по окончанию класса обходит всю страницу, а
    // перевод идёт на каждое изменение DOM — не хочется платить за это на каждом
    // символе ввода. Если React пересоздал узел, ключ теряет связь и поиск повторяется.
    if (placeholderNode === null || !placeholderNode.isConnected) {
      placeholderNode = document.querySelector(':is([class$="_placeholder"], [class*="_placeholder "])')
    }
    const placeholder = placeholderNode
    if (placeholder === null) return
    const text = (placeholder.textContent ?? '').trim()
    if (!QUEUE_HINT.test(text)) return
    const language = uiLang()
    placeholder.textContent = QUEUE_HINT_MOBILE[language] ?? QUEUE_HINT_MOBILE.ru
  }

  /**
   * Поле поиска по сессиям: на телефоне полная подсказка «Поиск по названиям
   * сессий» не влезает между иконкой поиска и кнопкой очистки и обрезается.
   * Короткая подпись остаётся понятной, а поле — целым.
   */
  function shortenSessionSearchPlaceholder() {
    const pattern = /^(Поиск по названиям сессий|Search sessions by name|按名称搜索会话)$/iu
    for (const input of document.querySelectorAll('input[placeholder]')) {
      if (!pattern.test(input.placeholder)) continue
      const short = tr('Поиск сессий')
      if (input.placeholder !== short) input.placeholder = short
    }
  }

  /** Перевод и адаптация подписей, которые зависят от телефона. */
  function translate() {
    const now = Date.now()
    if (now - translatedAt < 1000) return
    translatedAt = now
    translateQueueHint()
    shortenSessionSearchPlaceholder()
  }

  /** Закрывать панель после перехода и не поднимать клавиатуру. */

  /* ── 9. КАРТОЧКА ВОПРОСА АГЕНТА ─────────────────────────────────────────
   * Enter в поле свободного ответа — перевод строки, а не отправка. Раньше это
   * поведение давал чужой компонент dsh-mobile-question-fixes; мы от него уходим
   * и сохраняем поведение своим слоем — только для касания и без модификаторов.
   */

  /**
   * Enter в поле свободного ответа карточки вопроса — перевод строки, не отправка.
   *
   * На телефоне Enter в textarea вопроса отправлял ответ: клиент вешает обработчик на
   * документ. Раньше это поведение давал чужой компонент `dsh-mobile-question-fixes`;
   * мы от него уходим, поэтому сохраняем поведение своим слоем (как и он — только для
   * касания и без модификаторов, до обработчика клиента).
   */
  function installQuestionEnterNewline() {
    const touchPrimary = window.matchMedia('(hover: none), (pointer: coarse)')
    document.addEventListener('keydown', (event) => {
      if (!touchPrimary.matches) return
      if (event.key !== 'Enter' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return
      if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return
      const target = event.target
      if (!(target instanceof HTMLTextAreaElement) || target.disabled || target.readOnly) return
      if (target.closest('[data-question-key]') === null) return
      event.stopPropagation()
    }, true)
  }

  /* ── 10. СКРЫТИЕ НАСТОЛЬНЫХ ЭЛЕМЕНТОВ ───────────────────────────────────
   * «Mobile access» заменён нашим «Remote», а «Открыть в Finder» и «Другие
   * способы открыть» открывают системный диалог компьютера — на телефоне они
   * бесполезны и занимают шапку чата.
   */

  /**
   * Спрятать то, что на телефоне не имеет смысла.
   *
   * «Mobile access» заменён нашим «Remote», а «Открыть в Finder» и «Другие способы открыть»
   * открывают системный диалог компьютера — на телефоне они бесполезны и занимают шапку
   * чата (замер: кнопки в точках 215 и 238 при ширине экрана 360).
   */
  const DESKTOP_ONLY = /^(Mobile access|DDeck|Открыть в Finder|Open in Finder|Другие способы открыть|Other ways to open|Показать расположение файла|Reveal in Finder)$/iu

  function hideLegacyMobileAccess() {
    for (const row of document.querySelectorAll(':is([class$="_panelRow"], [class*="_panelRow "]), button')) {
      const label = (row.getAttribute('aria-label') || '').trim()
      const text = (row.innerText || '').trim()
      if (!DESKTOP_ONLY.test(label) && !DESKTOP_ONLY.test(text)) continue
      if (row.getAttribute('data-dshm-hidden') === '') continue
      row.setAttribute('data-dshm-hidden', '')
      row.style.display = 'none'
    }
    ensureBottomSidebarNav()
  }

  /* ── 10b. ВТОРОЙ ТЕЛЕФОН ────────────────────────────────────────────────
   * Настольная панель DDeck умеет открыть окно сопряжения; телефону нужен
   * такой же путь, но с паролем, иначе любой, кто получил разблокированный
   * телефон, добавил бы себе ещё один. Пароль задаётся на компьютере.
   */


  /**
   * Запросить у сервера окно сопряжения после проверки пароля.
   *
   * Пароль не сохраняется и не уходит в лог: поле очищается сразу после запроса.
   */
  function openMobilePair() {
    if (document.getElementById('dshm-pair') !== null) return
    const overlay = document.createElement('div')
    overlay.id = 'dshm-pair'
    overlay.className = 'dshm-pair-overlay'
    overlay.setAttribute('role', 'dialog')
    overlay.setAttribute('aria-modal', 'true')
    overlay.setAttribute('aria-label', tr('Подключить телефон'))

    const card = document.createElement('div')
    card.className = 'dshm-pair-card'
    const title = document.createElement('div')
    title.className = 'dshm-pair-title'
    title.textContent = tr('Подключить телефон')
    const note = document.createElement('div')
    note.className = 'dshm-pair-note'
    note.textContent = tr('Введите пароль, который задан на компьютере')
    const input = document.createElement('input')
    input.type = 'password'
    input.className = 'dshm-pair-input'
    input.autocomplete = 'new-password'
    input.placeholder = tr('Пароль')
    input.setAttribute('aria-label', tr('Пароль'))
    const error = document.createElement('div')
    error.className = 'dshm-pair-error'
    error.setAttribute('role', 'alert')
    const submit = document.createElement('button')
    submit.type = 'button'
    submit.className = 'dshm-pair-submit'
    submit.textContent = tr('Открыть окно подключения')
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.className = 'dshm-pair-cancel'
    cancel.textContent = tr('Отмена')
    const result = document.createElement('div')
    result.className = 'dshm-pair-result'
    card.append(title, note, input, error, submit, cancel, result)
    overlay.appendChild(card)
    document.body.appendChild(overlay)
    const close = () => overlay.remove()
    cancel.addEventListener('click', close)
    overlay.addEventListener('click', (event) => { if (event.target === overlay) close() })
    // Не поднимаем клавиатуру автоматически: иначе диалог прыгает и «моргает».
    submit.addEventListener('click', async () => {
      const password = input.value
      if (password.length === 0) { error.textContent = tr('Введите пароль'); return }
      submit.disabled = true
      error.textContent = ''
      try {
        const response = await fetch('/dsh-remote/mobile-pair', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ password }),
        })
        const data = await response.json().catch(() => ({}))
        input.value = ''
        if (!response.ok || data.ok !== true) {
          if (data.error === 'pin_not_set') error.textContent = tr('Пароль не задан на компьютере. Откройте DDeck → «Подключить телефон» и задайте его.')
          else if (data.error === 'invalid_password') error.textContent = tr('Неверный пароль')
          else error.textContent = tr('Не удалось открыть подключение')
          submit.disabled = false
          return
        }
        title.textContent = tr('Покажите QR второму телефону')
        note.textContent = tr('Отсканируйте код камерой DDeck на втором телефоне.')
        input.remove()
        submit.remove()
        cancel.textContent = tr('Закрыть')
        const qr = document.createElement('div')
        qr.className = 'dshm-pair-qr'
        qr.innerHTML = String(data.qrSvg ?? '')
        const code = document.createElement('div')
        code.className = 'dshm-pair-code'
        code.textContent = `${tr('Код')}: ${String(data.code ?? '')}`
        const hint = document.createElement('div')
        hint.className = 'dshm-pair-note'
        hint.textContent = tr('Пароль хранится только на компьютере')
        result.append(qr, code, hint)
      } catch {
        input.value = ''
        error.textContent = tr('Не удалось открыть подключение')
        submit.disabled = false
      }
    })
  }

  /* ── 10c. КОМПАКТНАЯ НИЖНЯЯ НАВИГАЦИЯ ───────────────────────────────────
   * Настольные строки «Плагины», «Автоматические задачи» и «Ещё» занимают
   * верх панели, хотя на телефоне нужнее рабочие области. Переносим их в одну
   * иконную строку внизу; «Подключить телефон» и «Плагины» прячем в «Ещё».
   */

  let sidebarMoreOpen = false

  /** SVG иконки нижней навигации: только чёрно-белые, без подписей. */
  const BOTTOM_ICONS = {
    account: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="8" r="3.4"/><path d="M4.8 20c.5-3.3 3.2-5.3 7.2-5.3s6.7 2 7.2 5.3"/></svg>',
    automations: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.2"/><path d="M12 7.5V12l3 2"/><path d="M7 4.5 5 2.7M17 4.5l2-1.8"/></svg>',
    more: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5.5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="18.5" cy="12" r="1.7"/></svg>',
    phoneN: '<span class="dshm-phone-n"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="6.5" y="2.5" width="11" height="19" rx="2.4"/><path d="M10 5.2h4"/><path d="M10.5 19.4h3"/></svg><b>N</b></span>',
    computer: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="12" rx="2"/><path d="M8 21h8M12 17v4"/></svg>',
    plugins: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/></svg>',
  }

  /** Убедиться, что нативная боковая панель клиента открыта, а не только наш CSS-ящик. */
  function ensureNativeSidebarPanel() {
    // Clicking the native opener is a TOGGLE: don't close an already open
    // drawer just because a bottom-bar action wants to click a row inside it.
    const dialog = document.querySelector('[role=dialog][data-shortcut-modal="sidebar"]')
    if (dialog !== null && visible(dialog) && rect(dialog).x >= 0) return
    const toggle = findButton(/Открыть боковую панель|Open sidebar|打开侧边栏/iu)
    if (toggle === undefined) return
    suppressCloseUntil = Date.now() + 500
    toggle.click()
  }

  /** Click a native sidebar row, opening the drawer first only when needed. */
  function activateNativeSidebarRow(label) {
    const direct = [...document.querySelectorAll(
      '[role=dialog][data-shortcut-modal="sidebar"] button, [class*="_sidebarCol"] button',
    )].find((button) =>
      visible(button)
      && button.closest('.dshm-bottom-nav, .dshm-more-menu, .dshm-menu') === null
      && label.test((button.getAttribute('aria-label') || button.innerText || '').trim()))
    if (direct !== undefined) {
      direct.click()
      return
    }
    const existing = nativeSidebarButton(label)
    if (existing !== undefined) {
      existing.click()
      return
    }
    ensureNativeSidebarPanel()
    window.setTimeout(() => nativeSidebarButton(label, true)?.click(), 80)
  }

  /** Найти скрытую нативную кнопку по подписи.
   *
   * Только внутри native sidebar и никогда среди наших собственных кнопок.
   * Иначе кнопка «Автоматические задачи» в нашем нижнем баре находила саму
   * себя и зацикливала открытие меню (DSH 0.2.2).
   */
  function nativeSidebarButton(label, includeHidden = false) {
    const roots = [...document.querySelectorAll(
      '[role=dialog][data-shortcut-modal="sidebar"], [class*="_sidebarCol"]',
    )]
    const scope = roots.length > 0 ? roots : [document]
    for (const root of scope) {
      const button = [...root.querySelectorAll('button')].find((candidate) =>
        (includeHidden || visible(candidate))
        && candidate.closest('.dshm-bottom-nav, .dshm-bottom-button, .dshm-more-menu, .dshm-menu, .dshm-account-scrim') === null
        && label.test((candidate.getAttribute('aria-label') || candidate.innerText || '').trim()))
      if (button !== undefined) return button
    }
    return undefined
  }

  /** Открыть меню «Ещё» над нижней строкой. */
  function openSidebarMore() {
    if (sidebarMoreOpen) return
    sidebarMoreOpen = true
    const scrim = document.createElement('button')
    scrim.type = 'button'
    scrim.className = 'dshm-more-scrim'
    scrim.setAttribute('aria-label', tr('Закрыть'))
    const menu = document.createElement('div')
    menu.className = 'dshm-more-menu'
    menu.setAttribute('role', 'menu')
    const close = () => {
      sidebarMoreOpen = false
      scrim.remove()
      menu.remove()
    }
    scrim.addEventListener('click', close)
    const item = (label, icon, action) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'dshm-more-item'
      button.setAttribute('role', 'menuitem')
      button.innerHTML = `${icon}<span>${label}</span>`
      button.addEventListener('click', () => {
        close()
        action()
      })
      menu.appendChild(button)
    }
    // The 0.2.2 sidebar moves «Плагины» into an overflow row; its button is
    // display:none but clicking it still navigates. Search globally: the row
    // can live outside the currently rendered drawer subtree.
    const plugins = [...document.querySelectorAll('button')].find((button) =>
      button.closest('.dshm-bottom-nav, .dshm-more-menu, .dshm-menu') === null
      && /^(Плагины|Plugins|插件)$/u.test((button.getAttribute('aria-label') || button.innerText || '').trim()))
    if (plugins !== undefined) {
      item(tr('Плагины'), BOTTOM_ICONS.plugins, () => {
        activateNativeSidebarRow(/^(Плагины|Plugins|插件)$/iu)
      })
    }
    item(tr('Подключить телефон'), BOTTOM_ICONS.phoneN, openMobilePair)
    item(tr('Сменить компьютер'), BOTTOM_ICONS.computer, () => {
      invokeBridge('connect.open', 'connect.open', {}, true)
    })
    document.body.append(scrim, menu)
  }

  /** Убрать прозрачный перехватчик закрытия меню аккаунта. */
  function removeAccountScrim() {
    accountScrim?.remove()
    accountScrim = null
    setAccountButtonActive(false)
  }

  /** Прозрачный слой над нижней строкой: второе касание закрывает меню. */
  function ensureAccountScrim() {
    if (accountScrim !== null) return
    accountScrim = document.createElement('button')
    accountScrim.type = 'button'
    accountScrim.className = 'dshm-account-scrim'
    accountScrim.setAttribute('aria-label', tr('Закрыть'))
    accountScrim.addEventListener('click', () => {
      const menu = document.querySelector('[data-dshm-account-menu]')
      if (menu !== null) {
        menu.setAttribute('data-dshm-account-closed', '')
        menu.style.setProperty('display', 'none', 'important')
      }
      removeAccountScrim()
    })
    document.body.appendChild(accountScrim)
  }

  /** Число повторов открытия меню аккаунта во время анимации drawer. */
  let accountOpenRetries = 0

  /** Открыть нативное меню аккаунта и прижать его над нижней строкой. */
  /**
   * Open DSH Settings through the account launcher's React callback.
   *
   * In 0.2.2 the account menu is portalled outside the native drawer; opening it
   * closes the drawer and unmounts both, leaving no Settings entry on mobile.
   * The AccountMenu component still receives `openSettings`; walk the React fiber
   * from the native trigger to that callback. Guarded by try/catch so a future
   * DSH cannot break the button: the legacy account menu remains the fallback.
   *
   * @returns {boolean} whether Settings was opened.
   */
  function openSettingsViaAccountLauncher() {
    try {
      const trigger = [...document.querySelectorAll('button')]
        .find((button) => /^(Меню аккаунта|Меню учётной записи|Account menu|账户菜单)$/u.test((button.getAttribute('aria-label') || '').trim()))
      if (trigger === undefined) return false
      const fiberKey = Object.keys(trigger).find((key) => key.startsWith('__reactFiber$'))
      if (fiberKey === undefined) return false
      for (let fiber = trigger[fiberKey], depth = 0; fiber !== null && fiber !== undefined && depth < 20; fiber = fiber.return, depth += 1) {
        const props = fiber.memoizedProps
        if (props !== null && typeof props === 'object' && typeof props.openSettings === 'function') {
          closeDrawerLight()
          props.openSettings()
          return true
        }
      }
    } catch (error) {
      window.__dshmSettingsError = String(error && error.message || error)
    }
    return false
  }

  function openAccountMenu() {
    if (openSettingsViaAccountLauncher()) return
    const bridge = window.__DSH_MOBILE_NATIVE__
    if (bridge !== undefined && typeof bridge.capabilities === 'function') {
      bridge.capabilities().then((capabilities) => {
        if (!Array.isArray(capabilities) || !capabilities.includes('settings.open')) return openAccountMenuLegacy()
        closeDrawerLight()
        return bridge.invoke('settings.open', {})
      }).catch(() => openAccountMenuLegacy())
      return
    }
    openAccountMenuLegacy()
  }

  function openAccountMenuLegacy() {
    if (document.documentElement.hasAttribute('data-dshm-account-opening')) return
    const source = nativeSidebarButton(/Меню аккаунта|Меню учётной записи|Account menu|账户菜单/iu, true)
    if (source === undefined) return
    if (!nativeSidebarOpen()) {
      // The account button only exists inside the open drawer. If the tap lands
      // during its opening animation, retry without toggling the opener: calling
      // setNativeSidebar(true) here closed the drawer in 0.10.2.
      if (accountOpenRetries < 3) {
        accountOpenRetries += 1
        window.setTimeout(() => openAccountMenu(), 220)
      }
      return
    }
    accountOpenRetries = 0
    const hidden = document.querySelector('[data-dshm-account-closed]')
    if (hidden !== null) {
      hidden.removeAttribute('data-dshm-account-closed')
      hidden.style.removeProperty('display')
      setAccountButtonActive(true)
      ensureAccountScrim()
      return
    }
    const opened = [...document.querySelectorAll('[role=menu]')]
      .find((element) => /Настройки|Отзыв|Выйти|Settings|Feedback|Log out|Logout/u.test(element.textContent || ''))
    if (opened !== undefined && opened.getBoundingClientRect().height > 0) {
      // Тот же нативный триггер закрывает меню повторным нажатием.
      source.click()
      setAccountButtonActive(false)
      removeAccountScrim()
      return
    }
    document.documentElement.setAttribute('data-dshm-account-opening', '')
    setAccountButtonActive(true)
    source.click()
    // Меню позиционируется относительно скрытой родной кнопки аккаунта и
    // оказывается в левом верхнем углу. После открытия переносим его над
    // нашей нижней строкой.
    const place = () => {
      const menu = [...document.querySelectorAll('[role=menu]')]
        .find((element) => /Настройки|Отзыв|Выйти|Settings|Feedback|Log out|Logout/u.test(element.textContent || element.innerText || ''))
      if (menu === undefined) return false
      menu.dataset.dshmAccountMenu = ''
      menu.style.setProperty('top', 'auto', 'important')
      menu.style.setProperty('left', '.5rem', 'important')
      menu.style.setProperty('bottom', 'calc(env(safe-area-inset-bottom) + 3.75rem)', 'important')
      menu.style.setProperty('max-height', 'calc(100dvh - 5rem)', 'important')
      document.documentElement.removeAttribute('data-dshm-account-opening')
      setAccountButtonActive(true)
      ensureAccountScrim()
      return true
    }
    // Нативный портал может смонтироваться позже таймеров (особенно после
    // первого запуска). Ждём его появления наблюдателем и коротким опросом.
    let placed = false
    const finish = () => {
      document.documentElement.removeAttribute('data-dshm-account-opening')
      observer.disconnect()
      window.clearInterval(poll)
    }
    const tryPlace = () => {
      if (placed) return
      if (place()) {
        placed = true
        finish()
      }
    }
    const observer = new MutationObserver(tryPlace)
    observer.observe(document.body, { childList: true, subtree: true })
    const poll = window.setInterval(tryPlace, 50)
    tryPlace()
    window.setTimeout(() => {
      if (!placed) finish()
    }, 2000)
  }

  /**
   * Адресованный субагент — история выполнения, а не полноценный чат.
   * Клиент сам показывает read-only composer; делаем его заметной плашкой и
   * убираем из этой области плюс/док/микрофон, чтобы не было ложных действий.
   */
  function syncSubagentReadOnly() {
    const lineage = document.querySelector('[data-slot="conversation.session.header.lineage"]')
    const switcher = lineage?.querySelector('button[aria-label*="субагент"], button[aria-label*="subagent"], button[aria-label*="Switch subagent"]') ?? null
    const frame = [...document.querySelectorAll('[role=status]')]
      .find((element) => {
        const rect = element.getBoundingClientRect()
        if (rect.width < 80 || rect.height < 20) return false
        return /read.?only|readonly|只读|только.*чтени|one-shot subagent record/iu.test(element.innerText || '')
      })
    const composer = document.querySelector(':is([class$="_composerStack"], [class*="_composerStack "])')
    const editable = composer?.querySelector('[contenteditable="true"], textarea, input:not([type="hidden"])')
    const inComposer = frame?.closest(':is([class$="_composerStack"], [class*="_composerStack "])') !== null && frame !== undefined
    const readOnly = switcher !== null || (frame !== undefined && (inComposer || editable === undefined || editable === null))
    setAttrIfChanged(document.documentElement, 'data-dshm-subagent-readonly', readOnly ? '' : null)
    // Не даём печатать в карточку субагента и на телефоне: на десктопе это
    // история выполнения. Атрибут снимается при возврате в обычную сессию.
    for (const input of document.querySelectorAll('[data-dshm-readonly-editor]')) {
      if (readOnly) continue
      input.setAttribute('contenteditable', 'true')
      input.removeAttribute('data-dshm-readonly-editor')
    }
    if (readOnly) {
      for (const input of composer?.querySelectorAll('[contenteditable="true"]') ?? []) {
        input.setAttribute('contenteditable', 'false')
        input.setAttribute('data-dshm-readonly-editor', '')
      }
    }
    let banner = document.querySelector('.dshm-readonly-banner')
    if (!readOnly) {
      banner?.remove()
      return
    }
    if (banner === null) {
      banner = document.createElement('div')
      banner.className = 'dshm-readonly-banner'
      banner.setAttribute('role', 'status')
      if (frame !== undefined && frame.parentElement !== null) frame.parentElement.insertBefore(banner, frame)
      else if (composer?.parentElement !== null && composer?.parentElement !== undefined) composer.parentElement.insertBefore(banner, composer)
      else document.body.appendChild(banner)
    }
    banner.innerHTML = `<strong>${tr('Просмотр субагента')}</strong><span>${tr('Отправка сообщений недоступна — это история выполнения.')}</span>`
    if (frame !== undefined) frame.setAttribute('data-dshm-readonly-frame', '')
  }

  /** Быстро синхронизировать видимость нижней строки при поиске/диалогах. */
  function syncOverlayVisibility() {
    syncSubagentReadOnly()
    if (accountScrim !== null && document.querySelector('[data-dshm-account-menu]') === null) removeAccountScrim()
    // Верхняя маска вторичной страницы не должна оставаться на чате после
    // возврата: клиент мог уйти со страницы без события scroll. Считаем
    // состояние каждый тик по видимой прокрученной странице.
    const secondaryScrolled = onSecondaryScreen()
      && [...document.querySelectorAll('[class*="_page"], [class*="_scrollBody"], [class*="_options"], [class*="_body"]')]
        .some((page) => page.scrollTop > 4 && page.getBoundingClientRect().width > 0
          && getComputedStyle(page).display !== 'none')
    setAttrIfChanged(document.documentElement, 'data-dshm-page-scrolled', secondaryScrolled ? '' : null)
    // Настройки/другие полноэкранные диалоги клиента не должны держать над собой
  // нашу нижнюю строку иконок от боковой панели.
  // DSH 0.2.2 adds role="dialog" to the closed sidebar drawer; it is off-screen
  // but still in the DOM. Counting it as a modal hid our bottom nav and the
  // floating menu button on every screen. Only an on-screen client dialog counts.
  // DSH 0.2.2's native drawer owns .sidebarCol geometry. Disable the legacy
  // CSS drawer rules on this version; on 0.2.1 the marker stays absent.
  const nativeSidebar = document.querySelector('[role=dialog][data-shortcut-modal="sidebar"]')
  setAttrIfChanged(document.documentElement, 'data-dshm-native-sidebar', nativeSidebar !== null ? '' : null)
  // Native DSH drawer has no data-dshm-drawer. Mirror its open state for the
  // tests and for our own menu/back logic, without applying the old CSS drawer.
  const nativeDrawer = document.querySelector('[role=dialog][data-shortcut-modal="sidebar"]')
  if (nativeDrawer !== null) {
    const nativeOpen = visible(nativeDrawer) && rect(nativeDrawer).x >= 0
    if (nativeOpen !== drawerOpen) {
      drawerOpen = nativeOpen
      document.documentElement.toggleAttribute('data-dshm-drawer', nativeOpen)
    }
  }
  const modal = [...document.querySelectorAll('[role=dialog], [data-shortcut-modal="settings"]')].some((element) =>
    onScreen(element)
      // DSH 0.2.2 renders the navigation drawer as role=dialog too. It is a
      // client surface, not a blocking modal: the drawer has its own bottom
      // nav and the floating menu is hidden by data-dshm-drawer.
      && element.getAttribute('data-shortcut-modal') !== 'sidebar'
      && element.querySelector(':is([class$="_sidebarCol"], [class*="_sidebarCol "])') === null)
  setAttrIfChanged(document.documentElement, 'data-dshm-modal', modal ? '' : null)
  const searchInput = document.querySelector('input[placeholder^="Поиск"]')
  // Пока оверлей не применён, раскрытое поле может быть нулевой ширины или
  // лежать под шапкой; класс раскрытого слота остаётся достоверным признаком.
  const searchSlot = document.querySelector('[class*="_searchSlotExpanded"]')
  const searchSlotVisible = searchSlot !== null && searchSlot.getBoundingClientRect().width > 40
  const searchOpen = searchSlotVisible
    || (searchInput !== null
      && searchInput.getBoundingClientRect().width > 100
      && searchInput.getBoundingClientRect().x >= 0)
  setAttrIfChanged(document.documentElement, 'data-dshm-search-open', searchOpen ? '' : null)
  for (const slot of document.querySelectorAll('[class*="_searchSlotExpanded"]')) {
    if (searchOpen) slot.classList.add('dshm-search-lifted')
  }
  for (const stale of document.querySelectorAll('.dshm-search-lifted')) {
    if (searchOpen === false) stale.classList.remove('dshm-search-lifted')
  }
  // Поповеры (настройки рабочих областей, аккаунт) не должны пересекаться с
  // нижней строкой иконок; она нужна только на самой панели.
  }

  // Scroll events do not bubble, but a capture listener catches every scrollable
  // secondary page. This makes the top scrim appear immediately after the first
  // wheel/touch scroll, not only on the next 800 ms tick.
  document.addEventListener('scroll', () => {
    if (paused() || !onSecondaryScreen()) return
    const scrolled = [...document.querySelectorAll('[class*="_page"], [class*="_scrollBody"], [class*="_options"], [class*="_body"]')]
      .some((page) => page.scrollTop > 4 && page.getBoundingClientRect().width > 0
        && getComputedStyle(page).display !== 'none')
    setAttrIfChanged(document.documentElement, 'data-dshm-page-scrolled', scrolled ? '' : null)
  }, true)

  /** Одна строка иконок внизу боковой панели. */
  function ensureBottomSidebarNav() {
    const column = document.querySelector(':is([class$="_sidebarCol"], [class*="_sidebarCol "])')
    if (column === null) return
    // Верхние настольные строки больше не нужны — рабочие области поднимаются
    // сразу под «Новая сессия».
    for (const row of column.querySelectorAll(':is([class$="_panelRow"], [class*="_panelRow "])')) {
      const label = (row.getAttribute('aria-label') || row.innerText || '').trim()
      if (!/^(Плагины|Автоматические задачи|Задачи автоматизации|Ещё|Plugins|Automations|More|插件|自动化|更多)$/iu.test(label)) continue
      row.setAttribute('data-dshm-top-hidden', '')
      row.style.display = 'none'
    }
    for (const element of column.querySelectorAll('[class*="_footerActions"], [data-dshm-collapse]')) {
      element.setAttribute('data-dshm-footer-hidden', '')
    }
    // Родная строка аккаунта лежит не в footerActions, а в отдельном triggerRow.
    // Скрываем её, оставляя саму кнопку в DOM: нижняя иконка вызывает её click().
    for (const row of column.querySelectorAll('[class*="_triggerRow"]')) {
      if (row.querySelector('button[aria-label*="Меню аккаунта"], button[aria-label*="Меню учётной записи"], button[aria-label*="Account menu"]') === null) continue
      row.setAttribute('data-dshm-footer-hidden', '')
      row.style.display = 'none'
    }
    let nav = column.querySelector('.dshm-bottom-nav')
    if (nav === null) {
      nav = document.createElement('div')
      nav.className = 'dshm-bottom-nav'
      const make = (label, icon, onclick, shortLabel = label) => {
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'dshm-bottom-button'
        button.setAttribute('aria-label', shortLabel)
        button.setAttribute('data-dshm-full-label', label)
        button.setAttribute('data-dshm-short-label', shortLabel)
        button.title = label
        button.innerHTML = `${icon}<span class="dshm-bottom-label">${shortLabel}</span>`
        button.addEventListener('click', (event) => {
          event.preventDefault()
          event.stopPropagation()
          tapHaptic()
          onclick()
        })
        nav.appendChild(button)
        return button
      }
      accountButton = make(tr('Вы вошли в DeepSeek'), BOTTOM_ICONS.account, openAccountMenu, tr('Аккаунт'))
      make(tr('Автоматические задачи'), BOTTOM_ICONS.automations, () => {
        activateNativeSidebarRow(/^(Автоматические задачи|Задачи автоматизации|Automations|自动化)$/iu)
      }, tr('Задачи'))
      make(tr('Ещё'), BOTTOM_ICONS.more, openSidebarMore, tr('Ещё'))
      column.appendChild(nav)
    }
  }

  /* ── 10b. НАСТРОЙКИ НА ТЕЛЕФОНЕ ────────────────────────────────────────
   * Настройки — портал поверх страницы; нижний док сессии под ними не должен
   * просвечивать. Класс на <html> включает мобильную компоновку настроек и
   * скрывает док, пока модалка открыта.
   */
  function watchSettingsModal() {
    const apply = () => {
      const open = [...document.querySelectorAll('[data-shortcut-modal="settings"]')]
        .some((element) => visible(element))
      if (open) {
        document.documentElement.setAttribute('data-dshm-settings-open', '')
        // DSH's own 0.2.2 CSS wins over our stylesheet for the settings nav
        // (display:grid). Apply the mobile one-row layout inline.
        for (const modal of document.querySelectorAll('[data-shortcut-modal="settings"]')) {
          const list = modal.querySelector('[class*="_navList"]')
          if (list !== null) {
            list.style.setProperty('display', 'grid', 'important')
            list.style.setProperty('grid-template-columns', 'repeat(2, minmax(0, 1fr))', 'important')
            list.style.setProperty('gap', '8px', 'important')
            const cells = [...list.querySelectorAll('[class*="_navCell"]')]
            for (const cell of cells) {
              cell.style.setProperty('width', '100%', 'important')
              cell.style.setProperty('min-width', '0', 'important')
              cell.style.setProperty('min-height', '44px', 'important')
              cell.style.setProperty('white-space', 'normal', 'important')
            }
            cells.at(-1)?.style.setProperty('grid-column', '1 / -1', 'important')
          }
        }
        // Desktop keyboard shortcuts are meaningless on a phone.
        for (const setting of document.querySelectorAll('[data-shortcut-modal="settings"] [class*="_setting"]')) {
          if (/Сочетания клавиш|Keyboard shortcuts|键盘快捷键/u.test(setting.innerText || '')) {
            setting.setAttribute('data-dshm-shortcuts', '')
          }
        }
        // Mobile header: the desktop header is hidden by CSS; keep a real close
        // button wired to the dialog's own close control.
        for (const modal of document.querySelectorAll('[data-shortcut-modal="settings"]')) {
          if (!visible(modal) || modal.querySelector('.dshm-settings-close') !== null) continue
          const original = modal.querySelector('[class*="_close"]')
          if (original === null) continue
          const close = document.createElement('button')
          close.className = 'dshm-settings-close'
          close.type = 'button'
          close.setAttribute('aria-label', tr('Закрыть'))
          close.textContent = '×'
          close.addEventListener('click', (event) => {
            event.preventDefault()
            original.click()
          })
          modal.appendChild(close)
        }
      } else {
        document.documentElement.removeAttribute('data-dshm-settings-open')
        for (const close of document.querySelectorAll('.dshm-settings-close')) close.remove()
      }
    }
    apply()
    let settingsApplyQueued = false
    new MutationObserver(() => {
      if (settingsApplyQueued) return
      settingsApplyQueued = true
      window.requestAnimationFrame(() => {
        settingsApplyQueued = false
        apply()
      })
    }).observe(document.body, { childList: true, subtree: true })
    // Switching sections should start at the top of the new section, not at the
    // scroll offset left by the previous one.
    document.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target : null
      if (target === null || target.closest('[data-shortcut-modal="settings"] [class*="_navCell"]') === null) return
      for (const delay of [40, 120, 320]) {
        window.setTimeout(() => {
          const options = document.querySelector('[data-shortcut-modal="settings"] [class*="_options"]')
          if (options !== null) options.scrollTop = 0
        }, delay)
      }
    }, true)
  }

  /* ── 14a. ГОЛОСОВОЙ ВВОД: ПРЕДВАРИТЕЛЬНОЕ РАЗРЕШЕНИЕ ─────────────────────
   * DSH 0.2.2-rc.5 добавил экспериментальный плагин голосового ввода: микрофон
   * в композере вызывает getUserMedia, и WebView отдаёт его только при уже
   * выданном RECORD_AUDIO. Если разрешения нет, DSH рисует «Разрешите доступ к
   * микрофону» и молча висит: системный диалог запрашивается из
   * onPermissionRequest, то есть уже после того, как тулбар начал ждать.
   *
   * Здесь мы перехватываем первое нажатие на микрофон, спрашиваем Android
   * заранее (bridge `microphone.ensure`) и показываем свой короткий лист:
   * «Разрешить» либо «Открыть настройки», если система больше не спрашивает.
   * После выдачи разрешения повторяем исходный клик, и запись идёт штатным
   * путём DSH — свой рекордер не изобретаем.
   */

  /** Нажатие, которое мы пропускаем к DSH после выдачи разрешения. */
  let voiceBypassUntil = 0

  /** Разрешение уже подтверждено в этой сессии страницы. */
  let voicePermissionGranted = false

  /** Лист с объяснением, пока он открыт. */
  let voicePermissionSheet = null

  /** Микрофон DSH в композере (метка переводится). */
  const VOICE_MIC_LABEL = /^(Начать запись|Start recording|开始录音|録音を開始)$/u

  /**
   * Кнопка микрофона голосового ввода DSH.
   *
   * @param {Element|null} element кандидат.
   * @returns {boolean} это микрофон DSH, а не наша кнопка.
   */
  function isVoiceMic(element) {
    return element !== null
      && element.tagName === 'BUTTON'
      && element.closest('.dshm-bottom-nav, .dshm-tool, .dshm-more-menu, .dshm-grid') === null
      && VOICE_MIC_LABEL.test((element.getAttribute('aria-label') || '').trim())
  }

  /**
   * Спросить Android о RECORD_AUDIO до getUserMedia.
   *
   * @returns {Promise<'granted'|'requesting'|'denied'|'blocked'|'unsupported'>} состояние.
   */
  function ensureMicrophonePermission() {
    const bridge = window.__DSH_MOBILE_NATIVE__
    if (bridge === undefined || typeof bridge.capabilities !== 'function') return Promise.resolve('unsupported')
    return bridge.capabilities()
      .then((capabilities) => {
        if (!Array.isArray(capabilities) || !capabilities.includes('microphone.ensure')) return 'unsupported'
        return bridge.invoke('microphone.ensure', {})
      })
      .then((result) => {
        const state = result !== null && typeof result === 'object' ? result.state : undefined
        return typeof state === 'string' ? state : 'unsupported'
      })
      .catch(() => 'unsupported')
  }

  /** Закрыть лист разрешения. */
  function closeVoicePermissionSheet() {
    if (voicePermissionSheet === null) return
    voicePermissionSheet.remove()
    voicePermissionSheet = null
  }

  /**
   * Показать лист «нужен микрофон».
   *
   * @param {'requesting'|'blocked'} state что происходит сейчас.
   */
  function showVoicePermissionSheet(state) {
    closeVoicePermissionSheet()
    const scrim = document.createElement('div')
    scrim.className = 'dshm-voice-scrim'
    const card = document.createElement('div')
    card.className = 'dshm-voice-card'
    card.setAttribute('role', 'dialog')
    card.setAttribute('aria-modal', 'true')
    const title = document.createElement('strong')
    title.textContent = tr('Нужен доступ к микрофону')
    const text = document.createElement('p')
    text.textContent = state === 'blocked'
      ? tr('Разрешение отключено в настройках Android. Включите «Микрофон» для DDeck и вернитесь.')
      : tr('Подтвердите доступ в системном окне — после этого запись начнётся.')
    const actions = document.createElement('div')
    actions.className = 'dshm-voice-actions'
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.className = 'dshm-voice-cancel'
    cancel.textContent = tr('Отмена')
    cancel.addEventListener('click', () => closeVoicePermissionSheet())
    actions.appendChild(cancel)
    if (state === 'blocked') {
      const open = document.createElement('button')
      open.type = 'button'
      open.className = 'dshm-voice-open'
      open.textContent = tr('Открыть настройки')
      open.addEventListener('click', () => {
        const bridge = window.__DSH_MOBILE_NATIVE__
        if (bridge !== undefined && typeof bridge.invoke === 'function') void bridge.invoke('microphone.settings', {})
        closeVoicePermissionSheet()
      })
      actions.appendChild(open)
    } else {
      const retry = document.createElement('button')
      retry.type = 'button'
      retry.className = 'dshm-voice-open'
      retry.textContent = tr('Разрешить')
      retry.addEventListener('click', () => {
        closeVoicePermissionSheet()
        void ensureMicrophonePermission().then((next) => {
          if (next === 'granted') {
            voicePermissionGranted = true
            clickVoiceMic()
          } else if (next === 'requesting') {
            showVoicePermissionSheet('requesting')
          } else {
            showVoicePermissionSheet('blocked')
          }
        })
      })
      actions.appendChild(retry)
    }
    card.append(title, text, actions)
    scrim.appendChild(card)
    scrim.addEventListener('click', (event) => { if (event.target === scrim) closeVoicePermissionSheet() })
    document.body.appendChild(scrim)
    voicePermissionSheet = scrim
  }

  /** Нажать микрофон DSH ещё раз, уже минуя наш перехват. */
  function clickVoiceMic() {
    const mic = [...document.querySelectorAll('button')].find((button) => isVoiceMic(button))
    if (mic === undefined) return
    voiceBypassUntil = Date.now() + 1500
    mic.click()
  }

  /** Перехват первого нажатия на микрофон и ответ Android на запрос. */
  function bindVoicePermission() {
    window.__dshmMicrophoneResult = (state) => {
      if (state === 'granted') {
        voicePermissionGranted = true
        closeVoicePermissionSheet()
        clickVoiceMic()
      } else if (state === 'blocked') {
        showVoicePermissionSheet('blocked')
      } else {
        showVoicePermissionSheet('blocked')
      }
    }
    document.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target.closest('button') : null
      if (!isVoiceMic(target)) return
      if (voicePermissionGranted || Date.now() < voiceBypassUntil) return
      // Разрешение неизвестно: сначала спрашиваем Android, потом пускаем клик.
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      void ensureMicrophonePermission().then((state) => {
        if (state === 'granted' || state === 'unsupported') {
          // unsupported: не мешаем штатному пути DSH — пусть просит сам.
          if (state === 'granted') voicePermissionGranted = true
          clickVoiceMic()
          return
        }
        showVoicePermissionSheet(state === 'requesting' ? 'requesting' : 'blocked')
      })
    }, true)
  }
  /* ── 11. СТАРТ СЛОЯ ───────────────────────────────────────────────────── */

  /**
   * Поднять слой: тема, кнопка меню, переходы, «назад», фокус и уведомления.
   *
   * Ошибка на старте не должна оставлять страницу без слоя молча: текст кладётся в
   * window.__dshmStartError, по нему инструменты отличают «слой не поднялся» от
   * «слой работает, но правило не сработало».
   */
  function start() {
    try {
      applyTheme()
      watchLocale()
      captureWorkspaceClick()
      new MutationObserver(applyTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] })
      build()
      // CSRF-заголовок здесь больше не ставим: шлюз принимает same-origin запросы без него
      // (заголовок браузера подделать нельзя, Origin проверяется строго). Вызов оставляли —
      // и он валил старт слоя целиком, когда функцию убрали: ниже не выполнялось ничего.

      watch()
      watchSettingsModal()
      guardAutofocus()
      translate()
      new MutationObserver(translate).observe(document.body, { childList: true, subtree: true })
      closeOnNavigate()
      installSearchFocusGuard()
      bindPanelCollapse()
      bindSessionPicking()
      bindBackButton()
      // Закрытие по системной кнопке «назад» — единственный жест, который на телефоне
      // ожидают все: открыть панель и вернуться назад должно закрывать панель, а не сайт.
      bindEscapeClose()
      bindVoicePermission()
    } catch (error) { window.__dshmStartError = String(error && error.message || error) }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true })
  else start()
}())
