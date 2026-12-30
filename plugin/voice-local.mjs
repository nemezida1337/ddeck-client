#!/usr/bin/env node
/**
 * DDeck: локальный голосовой ввод для DeepSeek Harness.
 *
 * В DSH 0.3.0 штатный голосовой бандл по умолчанию выбирает облачный DeepSeek
 * ASR, если выполнен вход в аккаунт или настроен API-ключ. DDeck отключает
 * облачный ряд `speech-to-text-deepseek` своим патчем и, если в профиле ещё нет
 * явного выбора распознавателя, записывает локальный:
 *
 *   - `gigaam-local`, когда установлен и включён `dsh-locale-russian`;
 *   - `sensevoice-local` во всех остальных случаях.
 *
 * Вместе с `defaultProvider` пишется локальный `autoOrder`: он страхует режим
 * «Автоматически» от облака, а на 0.3.0 ещё и обходит upstream-особенность, из-за
 * которой строка профиля без `autoOrder` ломает выбор «Автоматически». В
 * DSH 0.2.2-rc.5 это лишнее поле конфигурации игнорируется (проверено).
 *
 * Явный локальный выбор пользователя сохраняется. Явный `deepseek-asr` или
 * `auto` при включённом облаке перекрываются локальным значением: политика
 * DDeck — только локальное распознавание. Home-патч ($DSH_HOME/cordis.patch.yml)
 * применяется после профиля, поэтому его DDeck не меняет, а только
 * предупреждает, если он выбирает облако.
 *
 * Использование:
 *   node plugin/voice-local.mjs [--check] [--json] [--quiet] [<профиль>]
 *
 * Без аргумента берётся $DSH_PROFILE или ~/.dsh/profiles/desktop. `--check`
 * ничего не пишет и возвращает 1, если профиль нужно поправить.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** Бандл голосового ввода DSH: его строки `speech-to-text*` появляются только при включённом бандле. */
export const VOICE_BUNDLE = '@deepseek-ai/dsh-experimental-voice-input-bundle'
/** Необязательный бандл с русской локализацией и провайдером `gigaam-local`. */
export const LOCALE_BUNDLE = 'dsh-locale-russian'
/** Строка реестра распознавателей, в которую пишется выбор провайдера. */
export const SPEECH_ROW = 'speech-to-text'
/** Строка облачного провайдера DeepSeek (есть только в DSH 0.3.0). */
export const CLOUD_ROW = 'speech-to-text-deepseek'
/** Идентификатор облачного провайдера в реестре `speechToText`. */
export const CLOUD_PROVIDER = 'deepseek-asr'
/** Идентификатор локального GigaAM v3 из `dsh-locale-russian`. */
export const GIGAAM_PROVIDER = 'gigaam-local'
/** Идентификатор локального SenseVoiceSmall из штатного голосового бандла. */
export const SENSEVOICE_PROVIDER = 'sensevoice-local'
/** Известные локальные провайдеры, которые DDeck умеет выбирать сам. */
export const LOCAL_PROVIDERS = [GIGAAM_PROVIDER, SENSEVOICE_PROVIDER]

const PLUGIN_ROOT = dirname(fileURLToPath(import.meta.url))

/**
 * Убрать YAML-комментарий вне кавычек.
 *
 * @param {string} line строка YAML.
 * @returns {string} строка без комментария.
 */
export function stripYamlComment(line) {
  let quote = null
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    if (quote !== null) {
      if (quote === "'" && char === "'" && line[index + 1] === "'") {
        index += 1
        continue
      }
      if (char === quote && (quote === "'" || line[index - 1] !== '\\')) quote = null
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      continue
    }
    if (char === '#' && (index === 0 || /\s/u.test(line[index - 1]))) return line.slice(0, index)
  }
  return line
}

/**
 * Снять кавычки со скалярного значения YAML.
 *
 * @param {string} value сырое значение.
 * @returns {string} значение без кавычек и комментария.
 */
function unquote(value) {
  const text = stripYamlComment(value).trim()
  if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) {
    return text.slice(1, -1).replace(/''/gu, "'")
  }
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    try {
      return JSON.parse(text)
    } catch {
      return text.slice(1, -1)
    }
  }
  return text
}

/**
 * Разобрать flow-список `[a, b]`; блочный список вернёт undefined, но его наличие
 * вызывающий проверяет отдельно.
 *
 * @param {string} value значение после `autoOrder:`.
 * @returns {string[]|undefined} элементы списка или undefined.
 */
function parseFlowList(value) {
  const text = stripYamlComment(value).trim()
  if (!text.startsWith('[') || !text.endsWith(']')) return undefined
  const inner = text.slice(1, -1).trim()
  if (inner === '') return []
  return inner.split(',').map((part) => unquote(part)).filter((part) => part !== '')
}

/**
 * Разбить верхнеуровневый YAML-список на элементы.
 *
 * @param {string} text содержимое `cordis.patch.yml`.
 * @returns {Array<{lines: string[]}>} элементы верхнего уровня.
 */
export function splitTopLevelItems(text) {
  const lines = String(text ?? '').split(/\r?\n/u)
  const items = []
  let current
  for (const line of lines) {
    if (/^-(?:\s|$)/u.test(line)) {
      if (current !== undefined) items.push(current)
      current = { lines: [line] }
    } else if (current !== undefined) {
      current.lines.push(line)
    }
  }
  if (current !== undefined) items.push(current)
  return items
}

/**
 * Привести строки элемента к общей базовой отступе.
 *
 * @param {string[]} lines строки элемента, начиная с `- `.
 * @returns {{lines: string[], base: number}} нормализованные строки и отступ ключей.
 */
function normalizedLines(lines) {
  const first = lines[0] ?? ''
  const match = /^-\s*(.*)$/u.exec(first) ?? [first, '']
  const rest = match[1]
  // Пробелы после дефиса задают колонку ключей: `- id:` — два пробела, `-  id:` — три.
  const prefix = match[0].length - rest.length
  const firstKey = lines.slice(1).find((line) => line.trim() !== '' && !line.trim().startsWith('#'))
  const base = rest === ''
    ? (firstKey !== undefined ? firstKey.length - firstKey.trimStart().length : 2)
    : prefix
  const normalized = [rest === '' ? '' : `${' '.repeat(base)}${rest}`, ...lines.slice(1)]
  return { lines: normalized, base }
}

/**
 * Разобрать один элемент патча: id, name, disabled и поля config.
 *
 * @param {{lines: string[]}} item элемент из {@link splitTopLevelItems}.
 * @returns {object} разобранные поля; `hasConfig` означает, что строка заменяет конфиг целиком.
 */
export function parsePatchItem(item) {
  const { lines, base } = normalizedLines(item.lines)
  const result = {
    id: undefined,
    name: undefined,
    disabled: undefined,
    disabledRaw: undefined,
    hasConfig: false,
    defaultProvider: undefined,
    autoOrderPresent: false,
    autoOrder: undefined,
    raw: item.lines.join('\n'),
  }
  let inConfig = false
  let configKeyIndent
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    const indent = line.length - line.trimStart().length
    const content = stripYamlComment(line).trimEnd()
    if (indent === base) {
      inConfig = false
      configKeyIndent = undefined
      const match = /^([A-Za-z0-9_-]+):\s*(.*)$/u.exec(content.trimStart())
      if (match === null) continue
      const [, key, value] = match
      if (key === 'id' && result.id === undefined) result.id = unquote(value)
      else if (key === 'name' && result.name === undefined) result.name = unquote(value)
      else if (key === 'disabled') {
        result.disabledRaw = value.trim()
        const parsed = unquote(value)
        result.disabled = parsed === 'true' ? true : parsed === 'false' ? false : undefined
      } else if (key === 'config') {
        result.hasConfig = true
        const inline = value.trim()
        if (inline.startsWith('{')) {
          const defaultProvider = /defaultProvider\s*:\s*([^,}]+)/u.exec(inline)
          if (defaultProvider !== null) result.defaultProvider = unquote(defaultProvider[1])
          result.autoOrderPresent = /\bautoOrder\s*:/u.test(inline)
        } else {
          inConfig = true
        }
      }
    } else if (inConfig && indent > base) {
      if (configKeyIndent === undefined) configKeyIndent = indent
      if (indent !== configKeyIndent) continue
      const match = /^([A-Za-z0-9_-]+):\s*(.*)$/u.exec(content.trimStart())
      if (match === null) continue
      const [, key, value] = match
      if (key === 'defaultProvider') result.defaultProvider = unquote(value)
      else if (key === 'autoOrder') {
        result.autoOrderPresent = true
        result.autoOrder = parseFlowList(value)
      }
    }
  }
  return result
}

/**
 * Разобрать все элементы патча.
 *
 * @param {string} text содержимое `cordis.patch.yml`.
 * @returns {object[]} элементы с полями из {@link parsePatchItem}.
 */
export function readPatchItems(text) {
  return splitTopLevelItems(text).map(parsePatchItem)
}

/**
 * Прочитать необязательный файл; отсутствие — пустая строка.
 *
 * @param {string} path путь.
 * @returns {string} содержимое или ''.
 */
function readOptional(path) {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return ''
    throw error
  }
}

/**
 * Список бандлов профиля.
 *
 * @param {object} manifest содержимое `package.json` профиля.
 * @returns {string[]} имена бандлов.
 */
export function profileBundles(manifest) {
  const bundles = manifest?.dsh?.profile?.bundles
  return Array.isArray(bundles) ? bundles.filter((name) => typeof name === 'string') : []
}

/**
 * Каталог `$DSH_HOME`, если профиль лежит в `<home>/profiles/<name>` или задан DSH_HOME.
 *
 * @param {string} profile абсолютный путь профиля.
 * @param {NodeJS.ProcessEnv} env окружение.
 * @returns {string|undefined} каталог home или undefined.
 */
export function resolveHome(profile, env = process.env) {
  if (typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim() !== '') return resolve(env.DSH_HOME)
  const parent = dirname(resolve(profile))
  if (basename(parent) === 'profiles') return dirname(parent)
  return undefined
}

/**
 * Проверить, установлен ли `dsh-locale-russian` с провайдером `gigaam-local`.
 *
 * @param {string} profile абсолютный путь профиля.
 * @param {object} manifest содержимое `package.json` профиля.
 * @returns {{available: boolean, reason: string, directory?: string}} результат проверки.
 */
export function detectLocaleProvider(profile, manifest) {
  if (!profileBundles(manifest).includes(LOCALE_BUNDLE)) return { available: false, reason: 'bundle-not-enabled' }
  let directory = join(profile, 'node_modules', LOCALE_BUNDLE)
  if (!existsSync(join(directory, 'package.json'))) {
    const dependency = manifest?.dependencies?.[LOCALE_BUNDLE]
    if (typeof dependency !== 'string' || !dependency.startsWith('link:')) return { available: false, reason: 'package-missing' }
    directory = resolve(profile, dependency.slice('link:'.length))
    if (!existsSync(join(directory, 'package.json'))) return { available: false, reason: 'package-missing' }
  }
  const patch = readOptional(join(directory, 'cordis.patch.yml'))
  const host = readOptional(join(directory, 'lib', 'index.js'))
  const hasGigaam = patch.includes(GIGAAM_PROVIDER)
    || host.includes(`'${GIGAAM_PROVIDER}'`)
    || host.includes(`"${GIGAAM_PROVIDER}"`)
  return hasGigaam
    ? { available: true, reason: 'available', directory }
    : { available: false, reason: 'no-gigaam', directory }
}

/**
 * Отключает ли патч DDeck облачный ряд.
 *
 * @param {string} [pluginPatchPath] путь к `plugin/cordis.patch.yml`.
 * @returns {boolean} true, если `speech-to-text-deepseek` отключён патчем DDeck.
 */
export function deckDisablesCloud(pluginPatchPath = join(PLUGIN_ROOT, 'cordis.patch.yml')) {
  const items = readPatchItems(readOptional(pluginPatchPath))
  let disabled = false
  for (const item of items) if (item.id === CLOUD_ROW && item.disabled !== undefined) disabled = item.disabled
  return disabled
}

/**
 * Спланировать локальную настройку голоса. Функция чистая: ничего не пишет.
 *
 * @param {object} input вход.
 * @param {boolean} input.voiceBundle включён ли голосовой бандл.
 * @param {boolean} [input.localeAvailable] доступен ли `gigaam-local`.
 * @param {object[]} [input.profileItems] элементы profile patch.
 * @param {object[]} [input.homeItems] элементы home patch.
 * @param {boolean} [input.deckCloudDisabled] отключает ли облако патч DDeck.
 * @returns {object} план: статус, действие, строки для добавления, предупреждения.
 */
export function planVoiceConfig({
  voiceBundle,
  localeAvailable = false,
  profileItems = [],
  homeItems = [],
  deckCloudDisabled = true,
} = {}) {
  const warnings = []
  const base = {
    voiceBundle: Boolean(voiceBundle),
    localeAvailable: Boolean(localeAvailable),
    selectedProvider: undefined,
    selectedMode: 'none',
    source: 'bundle',
    appends: [],
    warnings,
  }
  if (!voiceBundle) {
    return {
      ...base,
      status: 'no-voice-bundle',
      action: 'skipped',
      changed: false,
      cloudDisabled: undefined,
      cloudSource: 'none',
    }
  }

  let cloudDisabled = Boolean(deckCloudDisabled)
  let cloudSource = deckCloudDisabled ? 'ddeck-patch' : 'none'
  for (const item of profileItems) {
    if (item.id !== CLOUD_ROW) continue
    if (item.disabled === true || item.disabled === false) {
      cloudDisabled = item.disabled
      cloudSource = 'profile'
    } else if (item.disabledRaw !== undefined) {
      warnings.push('speech-to-text-deepseek.disabled в профиле задан выражением; проверить его нельзя')
    }
  }
  for (const item of homeItems) {
    if (item.id !== CLOUD_ROW) continue
    if (item.disabled === true || item.disabled === false) {
      cloudDisabled = item.disabled
      cloudSource = 'home'
    } else if (item.disabledRaw !== undefined) {
      warnings.push('speech-to-text-deepseek.disabled в home-патче задан выражением; проверить его нельзя')
    }
  }

  let override
  let speechDisabled
  for (const [source, items] of [['profile', profileItems], ['home', homeItems]]) {
    for (const item of items) {
      if (item.id !== SPEECH_ROW) continue
      if (item.hasConfig) override = { ...item, source }
      if (item.disabled === true || item.disabled === false) {
        speechDisabled = { value: item.disabled, source }
      } else if (item.disabledRaw !== undefined) {
        speechDisabled = { value: undefined, raw: item.disabledRaw, source }
      }
    }
  }
  if (speechDisabled?.value === true) {
    return {
      ...base,
      status: 'disabled',
      action: 'preserved',
      changed: false,
      cloudDisabled,
      cloudSource,
      source: speechDisabled.source,
      warnings,
    }
  }
  if (speechDisabled?.value === undefined && speechDisabled?.raw !== undefined) {
    warnings.push('speech-to-text.disabled задан выражением; считаю сервис включённым')
  }

  const choice = localeAvailable
    ? { provider: GIGAAM_PROVIDER, autoOrder: [GIGAAM_PROVIDER, SENSEVOICE_PROVIDER] }
    : { provider: SENSEVOICE_PROVIDER, autoOrder: [SENSEVOICE_PROVIDER] }

  const appends = []
  const addSpeech = (config, comment) => { appends.push({ kind: 'speech', config, comment }) }
  const addCloudDisable = (comment) => { appends.push({ kind: 'cloud-disable', comment }) }

  let cloudEnforced = cloudDisabled
  let cloudAppended = false
  if (!cloudDisabled) {
    if (cloudSource === 'home') {
      warnings.push('облачный провайдер включён home-патчем; DDeck не может переопределить его из профиля')
    } else {
      addCloudDisable('DDeck: облачный DeepSeek ASR отключён (только локальное распознавание).')
      cloudEnforced = true
      cloudAppended = true
      if (cloudSource === 'profile') {
        warnings.push('в профиле облачный провайдер был включён (disabled: false); DDeck снова его отключает')
      } else {
        warnings.push('патч DDeck не отключает облачный провайдер; добавляю disabled: true в профиль')
      }
    }
  }

  let action
  let status = 'local'
  let selectedMode = 'explicit'
  let selectedProvider
  let source = 'bundle'
  const defaultProvider = override?.defaultProvider
  const isLocal = LOCAL_PROVIDERS.includes(defaultProvider)
  const isAuto = defaultProvider === 'auto'
  const isCloud = defaultProvider === CLOUD_PROVIDER

  if (override === undefined) {
    addSpeech({ defaultProvider: choice.provider, autoOrder: choice.autoOrder },
      'DDeck: локальное распознавание речи (только локальные провайдеры, без облака).')
    action = 'added'
    selectedProvider = choice.provider
  } else if (override.source === 'home') {
    source = 'home'
    if (defaultProvider === undefined) {
      warnings.push('в home-патче строка speech-to-text без defaultProvider; исправьте её вручную')
      status = 'needs-home-edit'
      action = 'warned'
    } else if (isLocal) {
      selectedProvider = defaultProvider
      action = 'preserved'
      if (defaultProvider === GIGAAM_PROVIDER && !localeAvailable) {
        warnings.push('выбран gigaam-local, но dsh-locale-russian не установлен или не включает GigaAM; провайдер может быть недоступен')
      }
    } else if (isAuto) {
      selectedMode = 'auto'
      if (!cloudEnforced) {
        warnings.push('home-патч выбирает auto, а облачный провайдер включён; автоматический режим может отправить аудио в облако')
        status = 'needs-home-edit'
        action = 'warned'
      } else if (!override.autoOrderPresent) {
        warnings.push('home-патч выбирает auto без autoOrder — на DSH 0.3.0 выбор «Автоматически» упадёт; добавьте autoOrder в home-патч')
        status = 'needs-home-edit'
        action = 'warned'
      } else {
        action = 'preserved'
      }
    } else if (isCloud) {
      selectedProvider = defaultProvider
      status = 'needs-home-edit'
      action = 'warned'
      warnings.push(cloudEnforced
        ? 'home-патч выбирает deepseek-asr; провайдер отключён, поэтому распознавание будет падать, а не идти в облако. Исправьте home-патч на локальный провайдер'
        : 'home-патч выбирает облачный deepseek-asr; DDeck не может переопределить home-патч — исправьте его вручную')
    } else {
      selectedProvider = defaultProvider
      action = 'preserved'
      warnings.push(`провайдер «${defaultProvider}» из home-патча не входит в список известных локальных; проверьте, что он не облачный`)
    }
  } else {
    source = 'profile'
    if (defaultProvider === undefined) {
      addSpeech({ defaultProvider: choice.provider, autoOrder: choice.autoOrder },
        'DDeck: в строке speech-to-text не было defaultProvider — задан локальный провайдер.')
      action = 'added'
      selectedProvider = choice.provider
      warnings.push('в строке speech-to-text профиля не было defaultProvider; добавляю локальный выбор')
    } else if (isLocal) {
      selectedProvider = defaultProvider
      action = 'preserved'
      if (defaultProvider === GIGAAM_PROVIDER && !localeAvailable) {
        warnings.push('выбран gigaam-local, но dsh-locale-russian не установлен или не включает GigaAM; провайдер может быть недоступен')
      }
    } else if (isAuto) {
      selectedMode = 'auto'
      if (!cloudEnforced) {
        addSpeech({ defaultProvider: choice.provider, autoOrder: choice.autoOrder },
          'DDeck: облачный ASR включён вручную — фиксирую локальный провайдер.')
        action = 'overridden'
        selectedProvider = choice.provider
        selectedMode = 'explicit'
        warnings.push('в профиле включён облачный провайдер и выбран auto; заменяю на явный локальный выбор')
      } else if (override.autoOrderPresent) {
        action = 'preserved'
        selectedProvider = undefined
      } else {
        addSpeech({ defaultProvider: 'auto', autoOrder: choice.autoOrder },
          'DDeck: исправлен autoOrder для режима «Автоматически» (только локальные провайдеры).')
        action = 'fixed-auto-order'
        selectedProvider = undefined
        warnings.push('в строке speech-to-text нет autoOrder — на DSH 0.3.0 выбор «Автоматически» падал; добавляю локальный autoOrder')
      }
    } else if (isCloud) {
      addSpeech({ defaultProvider: choice.provider, autoOrder: choice.autoOrder },
        'DDeck: вместо облачного deepseek-asr выбран локальный провайдер.')
      action = 'overridden'
      selectedProvider = choice.provider
      warnings.push('в профиле был явно выбран облачный deepseek-asr; заменяю на локальный провайдер')
    } else {
      selectedProvider = defaultProvider
      action = 'preserved'
      warnings.push(`провайдер «${defaultProvider}» не входит в список известных локальных; проверьте, что он не облачный`)
    }
  }

  if (cloudAppended && (action === 'preserved' || action === 'warned')) action = 'cloud-disabled'
  appends.sort((left, right) => (left.kind === 'speech' ? 0 : 1) - (right.kind === 'speech' ? 0 : 1))
  return {
    ...base,
    status,
    action,
    changed: appends.length > 0,
    cloudDisabled: cloudEnforced,
    cloudSource,
    selectedProvider,
    selectedMode,
    source,
    appends,
    warnings,
  }
}

/**
 * Добавить строки в конец патча, сохранив комментарии и переводы строк.
 *
 * @param {string} text текущее содержимое `cordis.patch.yml`.
 * @param {object[]} appends строки из плана (`speech` или `cloud-disable`).
 * @returns {string} новое содержимое.
 */
export function appendPatchRows(text, appends) {
  const eol = String(text ?? '').includes('\r\n') ? '\r\n' : '\n'
  let lines = String(text ?? '').split(/\r?\n/u)
  const meaningful = lines.filter((line) => line.trim() !== '' && !line.trim().startsWith('#'))
  if (meaningful.length > 0 && meaningful.every((line) => /^\[\]\s*(#.*)?$/u.test(line.trim()))) {
    lines = lines.filter((line) => !/^\s*\[\]\s*(#.*)?$/u.test(line))
  }
  while (lines.length > 0 && lines.at(-1).trim() === '') lines.pop()
  const block = []
  for (const append of appends) {
    if (block.length > 0) block.push('')
    if (append.comment) block.push(`# ${append.comment}`)
    if (append.kind === 'speech') {
      block.push(`- id: ${SPEECH_ROW}`)
      block.push('  config:')
      block.push(`    defaultProvider: ${append.config.defaultProvider}`)
      block.push(`    autoOrder: [${append.config.autoOrder.join(', ')}]`)
    } else {
      block.push(`- id: ${CLOUD_ROW}`)
      block.push('  disabled: true')
    }
  }
  const existing = lines.join(eol).replace(/[ \t]+$/gmu, '').replace(/(?:\r?\n)+$/u, '')
  const added = block.join(eol)
  if (existing.trim() === '') return `${added}${eol}`
  return `${existing}${eol}${eol}${added}${eol}`
}

/**
 * Прочитать и (если не check) поправить профиль.
 *
 * @param {object} options параметры.
 * @param {string} options.profileDir каталог профиля.
 * @param {boolean} [options.check] только проверить, не писать.
 * @param {NodeJS.ProcessEnv} [options.env] окружение.
 * @returns {object} план с путями и признаком записи.
 */
export function applyVoiceLocal({ profileDir, check = false, env = process.env }) {
  if (typeof profileDir !== 'string' || profileDir.trim() === '') throw new Error('не указан профиль DSH')
  const profile = resolve(profileDir)
  if (!existsSync(join(profile, 'package.json'))) throw new Error(`профиль DSH не найден: ${profile}`)
  const manifest = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8'))
  const profilePatch = join(profile, 'cordis.patch.yml')
  const profileText = readOptional(profilePatch)
  const home = resolveHome(profile, env)
  const homePatch = home === undefined ? undefined : join(home, 'cordis.patch.yml')
  const homeText = homePatch === undefined ? '' : readOptional(homePatch)
  const bundles = profileBundles(manifest)
  const voiceBundle = bundles.includes(VOICE_BUNDLE)
  const locale = voiceBundle ? detectLocaleProvider(profile, manifest) : { available: false, reason: 'not-checked' }
  const plan = planVoiceConfig({
    voiceBundle,
    localeAvailable: locale.available,
    profileItems: readPatchItems(profileText),
    homeItems: readPatchItems(homeText),
    deckCloudDisabled: deckDisablesCloud(),
  })
  if (voiceBundle && locale.reason === 'package-missing') {
    plan.warnings.unshift('dsh-locale-russian включён в bundles, но пакет не найден в профиле; выбран SenseVoice')
  } else if (voiceBundle && locale.reason === 'no-gigaam') {
    plan.warnings.unshift('dsh-locale-russian найден, но не регистрирует gigaam-local; выбран SenseVoice')
  }
  const result = {
    ...plan,
    profile,
    profilePatch,
    homePatch,
    locale,
    written: false,
    check,
  }
  if (!check && plan.changed) {
    writeFileSync(profilePatch, appendPatchRows(profileText, plan.appends), 'utf8')
    result.written = true
  }
  return result
}

/**
 * Человекочитаемая сводка плана.
 *
 * @param {object} plan результат {@link applyVoiceLocal}.
 * @returns {string[]} строки для вывода.
 */
export function describePlan(plan) {
  const lines = []
  if (plan.status === 'no-voice-bundle') {
    lines.push('голосовой ввод: бандл не включён в профиле — локальный провайдер не настраиваю (облачный ASR DDeck отключает патчем).')
  } else if (plan.status === 'disabled') {
    lines.push('голосовой ввод: строка speech-to-text отключена в профиле — не вмешиваюсь.')
  } else if (plan.status === 'needs-home-edit') {
    lines.push('голосовой ввод: действует home-патч; автоматически исправить его нельзя — поправьте вручную.')
  } else {
    const provider = plan.selectedProvider
    if (plan.action === 'added') lines.push(`голосовой ввод: задан локальный провайдер ${provider} (autoOrder: ${plan.appends.find((entry) => entry.kind === 'speech')?.config.autoOrder.join(', ') ?? '—'}).`)
    else if (plan.action === 'overridden') lines.push(`голосовой ввод: вместо облачного/неявного выбора задан локальный провайдер ${provider}.`)
    else if (plan.action === 'fixed-auto-order') lines.push('голосовой ввод: сохранён режим «Автоматически», добавлен локальный autoOrder.')
    else if (plan.action === 'cloud-disabled') lines.push('голосовой ввод: облачный DeepSeek ASR отключён в профиле.')
    else if (plan.selectedMode === 'auto') lines.push('голосовой ввод: сохранён режим «Автоматически» (облачный ASR отключён, выбор локальный).')
    else if (plan.selectedProvider !== undefined) lines.push(`голосовой ввод: сохранён выбор ${plan.selectedProvider} (${plan.source === 'home' ? 'home-патч' : 'профиль'}).`)
    else lines.push('голосовой ввод: локальная настройка не требуется.')
  }
  for (const warning of plan.warnings) lines.push(`внимание: ${warning}`)
  if (plan.written) lines.push(`изменён файл: ${plan.profilePatch}`)
  else if (plan.changed && plan.check) lines.push('требуется правка профиля (запустите без --check).')
  return lines
}

/**
 * Разобрать аргументы командной строки.
 *
 * @param {string[]} argv аргументы без node и имени файла.
 * @returns {{profile: string, check: boolean, json: boolean, quiet: boolean, help: boolean}} параметры.
 */
function parseArgs(argv) {
  const flags = new Set(argv.filter((arg) => arg.startsWith('--')))
  const positional = argv.filter((arg) => !arg.startsWith('--'))
  const profile = positional[0]
    ?? (process.env.DSH_PROFILE?.startsWith('/') || process.env.DSH_PROFILE?.startsWith('~')
      ? process.env.DSH_PROFILE
      : process.env.DSH_PROFILE !== undefined
        ? join(process.env.DSH_HOME ?? join(process.env.HOME ?? '', '.dsh'), 'profiles', process.env.DSH_PROFILE)
        : join(process.env.HOME ?? '', '.dsh', 'profiles', 'desktop'))
  return {
    profile,
    check: flags.has('--check'),
    json: flags.has('--json'),
    quiet: flags.has('--quiet'),
    help: flags.has('--help') || flags.has('-h'),
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    console.log('Использование: node plugin/voice-local.mjs [--check] [--json] [--quiet] [<профиль>]')
    console.log('Без профиля: $DSH_PROFILE или ~/.dsh/profiles/desktop.')
    return 0
  }
  try {
    const plan = applyVoiceLocal({ profileDir: args.profile, check: args.check })
    if (args.json) {
      console.log(JSON.stringify(plan, null, 2))
    } else if (!args.quiet) {
      for (const line of describePlan(plan)) console.log(line)
    }
    if (args.check) {
      if (plan.changed) return 1
      if (plan.status === 'needs-home-edit') return 1
    }
    return 0
  } catch (error) {
    console.error(`voice-local: ${error instanceof Error ? error.message : String(error)}`)
    return 2
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main()
}
