# DDeck — плагин (сторона компьютера)

**Совместимость:** DSH `0.2.1-rc.2+` и `0.2.2` (официальная сборка `0.2.2-rc.1`; `engines.dsh:
^0.1.5-rc.1 || ^0.2.1-rc.2 || ^0.2.2-alpha.2`). Проверено на 0.2.2-rc.1:
host-плагин загружается, маршрут `/dsh-remote/mobile-pair` отвечает 200.

Показывает код подключения, принимает телефон и поднимает TLS-шлюз, через который
приложение DDeck работает с DeepSeek Harness. Ставится в профиль DSH одной командой.

## Установка

### Из npm (рекомендуется)

```sh
dsh plugin --profile web add ddeck-remote
```

Для desktop-профиля:

```sh
dsh plugin --profile desktop add ddeck-remote
```

После установки перезапустите DeepSeek Harness. Пакет в npm:
[`ddeck-remote`](https://www.npmjs.com/package/ddeck-remote).

### Из репозитория

Нужен установленный DeepSeek Harness и один из вариантов: Python 3 на
macOS/Linux или PowerShell 5.1+ на Windows.

**macOS / Linux**

```sh
xcode-select --install              # macOS, если Command Line Tools ещё нет
# Debian/Ubuntu: sudo apt install python3

git clone https://github.com/nemezida1337/ddeck-client.git ddeck
cd ddeck
./plugin/install.sh                 # или: DSH_PROFILE=/путь ./plugin/install.sh
```

**Windows**

```powershell
git clone https://github.com/nemezida1337/ddeck-client.git ddeck
cd ddeck
powershell -ExecutionPolicy Bypass -File .\plugin\install.ps1
# или двойной клик по plugin\install.cmd
```

Нестандартный профиль:

```sh
./plugin/install.sh /путь/к/профилю
# Windows:
powershell -File .\plugin\install.ps1 -Profile C:\Users\me\.dsh\profiles\desktop
```

Оба установщика делают три записи профиля (`package.json`,
`dsh.profile.bundles`, `cordis.patch.yml`) и подключают плагин ссылкой на эту
папку (symlink на macOS/Linux, junction на Windows). `pnpm`/`npm install` не
нужны: QR и TLS-библиотека уже собраны в `lib/`.

Если в профиле включён голосовой ввод DSH, установщик также дописывает в
`cordis.patch.yml` локальный выбор распознавателя: `gigaam-local` при
установленном `dsh-locale-russian`, иначе `sensevoice-local` (с локальным
`autoOrder`). Уже выбранный локальный провайдер сохраняется, облачный
`deepseek-asr` перекрывается. Патч плагина отключает облачный ряд
`speech-to-text-deepseek` при любом способе установки, включая npm. Подробности,
матрица приоритетов и проверки — в [docs/VOICE-LOCAL.md](../docs/VOICE-LOCAL.md).

Обновление:

```sh
cd ddeck && git pull && ./plugin/install.sh
```

После установки **полностью перезапустите DeepSeek Harness**. Панель **DDeck**
появится в интерфейсе; в ней нажмите **«Новый код»**.

- повторный запуск обновляет установку;
- `plugin/uninstall.sh` удаляет плагин, не трогая данные сопряжений;
- бэкап профиля — в `~/.dsh/profiles/desktop/.dsh-remote-backups/<дата>`.

## Что появляется

- панель **DDeck** в интерфейсе DSH: QR, шестизначный код, список устройств;
- HTTPS-шлюз на `0.0.0.0:3449` (меняется `DSH_REMOTE_PORT`);
- страница `/m` — мобильный интерфейс для телефона;
- данные сопряжений — в `~/.dsh/dsh-remote`;
- голосовой ввод DSH — только локальное распознавание (`sensevoice-local` /
  `gigaam-local`); облачный DeepSeek ASR в DSH 0.3.0 отключён патчем плагина.

## Разработка

```sh
./plugin/install.sh
# зависимости для пересборки бандлов:
cd plugin && npm install
npx esbuild vendor/entry.js --bundle --format=esm --platform=node --target=node20 \
  --outfile=lib/gateway-bundle.js --external:@deepseek-ai/schemastery
```

Правки в `plugin/lib` при установке симлинком видны после перезапуска DSH; мобильный
слой (`lib/mobile/skin.*`) подхватывается при перезагрузке страницы.

## Лицензия

Apache-2.0. Вендоренный транспорт — Apache-2.0 (`NOTICE`, `vendor/gateway/VENDORED.md`);
лицензии встроенных библиотек — в `THIRD-PARTY-LICENSES.md`.
