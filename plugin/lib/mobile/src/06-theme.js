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

