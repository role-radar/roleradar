# HANDOFF: состояние на 2026-11-23

## Охват и фильтр (2026-11-23)
- **Фильтр локаций** (`src/filter.ts`, `isUSLocation`): узнаёт штаты, коды штатов («Austin, TX», «US-CA-Menlo Park», «Remote - CA»), крупные города США и «United States/USA/AMER». Вакансия с несколькими локациями проходит, если хоть одна в США («Toronto; New York»); гео-исключения тогда применяются только к названию. До правки белый список терял San Francisco, Seattle, Chicago, Boston, McLean и т. п.: на 96 бордах 316 совпадений → 514.
- **Greenhouse**: к `location.name` добавляются `offices` (у Cloudflare там «Hybrid», а города в offices).
- **Гражданство и допуск** (`dropCitizenOnly: true` в `tracks.yaml`, `citizenOnlyReason`): по тексту вакансии скрываются роли, где нужны U.S. citizenship или security clearance; «U.S. person», ITAR/export control, «citizen or green card», «clearance is not required / is a plus» остаются. Только для файлового store (в Supabase поле не хранится).
- **Треки**: новые названия (Deployed Engineer, Deployment Strategist, Post Sales Engineer/Consultant, Technical Consultant, Consultant Professional Services, Customer/Developer Success Engineer, Applied AI Architect); «Post Sales Engineer» больше не отсекается как sales; `pre[- ]?sales` исключается и в support-l3; «Internships» исключается.
- **Новые ATS**: `workday` (slug `host/tenant/site` со страницы карьеры; POST `/wday/cxs/{tenant}/{site}/jobs`, пауза 1,2 с, повтор на 429; через undici `fetch` хосты `*.myworkdayjobs.com` отвечают 429 на первый же запрос, поэтому `requestJson` идёт через `node:https`) и `smartrecruiters` (публичный Posting API, slug `Company[?country=us]`). У обоих список без описаний: `fetchDetails` вызывается лениво (`src/core/enrich.ts`) только для вакансий, совпавших по названию, при опросе, в `filter`, в пакете и в `backlog`. `probe` угадывает только greenhouse/lever/ashby/smartrecruiters.
- **Компании**: +40 (список под Solutions Architect → FDE): AI с FDE, софт для банков и страховых, ECM/BPM/интеграции, enterprise SaaS; из них 6 на Workday (Alkami, Q2, Guidewire, BlackLine, Workiva, Zendesk) и ServiceNow на SmartRecruiters. Всего 138 (136 активных).
- **`backlog`** (разовая команда): проходит все открытые вакансии по текущим правилам, создаёт недостающие совпадения, оценивает неоценённые, лучшие (≥8, до 15) шлёт обычными алертами с кнопками, остальные с порогом 6+ одной сводкой (до 80 строк). Нужна потому, что опрос сопоставляет вакансию только при первом появлении, а первый опрос новой компании молча пишет всё в `watched`. Запускать при остановленных `roleradar-poll.timer` и `roleradar-bot` (общий state.json). Сухой прогон 2026-11-23 на копии локального state: 136 бордов, 0 ошибок, 105 с без оценки, около 860 кандидатов.


## Пакеты откликов (2026-11-18)
Решение Данила 2026-11-18: бот готовит пакет под вакансию, отправляет Данил сам. Автоотправки нет и не планируется.
- Под каждым новым алертом кнопка «📦 Prepare package»; для любой ссылки команда `/prep <url>`; `/prep` показывает очередь, `/prep retry <id>` возвращает упавшую задачу в очередь. Старые алерты (до 2026-11-18) кнопки не имеют, для них `/prep <url>`; результат придёт ответом на исходный алерт.
- Очередь: `data/prep-queue.json` (`src/prep/queue.ts`), отдельно от `state.json`, чтобы цикл опроса не затирал запросы. Запись под коротким lock-каталогом.
- Сборщик не на VPS, а на ноутбуке Данила (папка Job_US, `tools/prep_runner.py`, launchd раз в 15 минут и сразу после пробуждения). Он ходит по ssh: `prep claim` отдаёт вакансию как opportunity envelope v1 (`src/prep/envelope.ts`: описание из store или с борда; для Greenhouse ещё вопросы анкеты), `prep done <id>` и `prep fail <id>` принимают JSON на stdin и пишут в Telegram.
- Аренда задачи 3 часа: если ноутбук выключили посреди сборки, задача вернётся в очередь. Не больше 3 попыток, потом `failed` и сообщение в Telegram.
- Поддержан только файловый store (продакшен). Для Supabase очередь пришлось бы перенести в таблицу.
- `config/resume.md` заменён 2026-11-18 на текущее резюме (Implementation/Support, генерируется в Job_US), без строки контактов: телефон и почта больше не уходят в OpenRouter. Старая версия: `data/resume-before-2026-11-18.md` (только на ноутбуке).

## Продакшен: VPS NL (с 2026-11-08)
- Монитор работает на VPS `NL` (ssh-алиас, Ubuntu 22.04, 1 CPU, 3.4 GB RAM, диск 20 GB и тесный: ~5 GB свободно, рядом крутится запасной GitHub runner). Без Supabase и trigger.dev: `STORE=file`, состояние в `/opt/roleradar/data/state.json`.
- Код в `/opt/roleradar`, пользователь `roleradar`, Node 22 (NodeSource). systemd: `roleradar-poll.timer` (каждые 15 мин, oneshot `npm run poll`), `roleradar-bot.service` (long polling кнопок). Юниты и скрипт установки в `deploy/`, инструкция в `deploy/README.md`. Обновление: rsync из `deploy/README.md` + `systemctl restart roleradar-bot`.
- `.env` на VPS: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` (личный чат Данила), `OPENROUTER_API_KEY` (ключ с лимитом $5/мес, вписан 2026-11-08), `SCORING_MODEL=z-ai/glm-5.3-flash`.
- Скоринг: `src/core/score.ts` умеет OpenRouter (любая OpenAI-совместимая модель, по умолчанию `qwen/qwen3.7-plus`, в проде GLM 5.3 Flash: $0.034/$0.083 за млн токенов, ~$0.0003 за оценку) и Anthropic напрямую. Thinking-модели съедают бюджет токенов на рассуждения и возвращают пустой ответ, поэтому `reasoning.max_tokens=500`, `max_tokens=1500`, `response_format=json_object`. Калибровка 2026-11-08: Agiloft TSE 2 → 8, BigID PS Engineer → 6, Ramp FDE → 3, Kaseya sales → 3; порог 6. Без ключей совпадения уходят без оценки.
- Экономия диска: файловое хранилище пишет компактный JSON, хранит описания только у совпавших вакансий, удаляет закрытые несовпавшие вакансии старше 30 дней, `runs` обрезаны до 3000. Системный журнал не ограничен [OPEN: предложено `SystemMaxUse=200M` в journald, Данил не подтверждал].
- Конфиг 2026-11-08: 97 бордов (`config/companies.yaml`, +79 найдены `npm run probe`), трек `tpm` переведён в `watch`, `config/resume.md` = резюме Systems & Integration Engineer. Shield AI на Ashby отдаёт 404 [OPEN].
- Логи: `ssh NL journalctl -u roleradar-poll -u roleradar-bot -f`.
- Смотреть, что накапало: в Telegram боту `@roradar_bot` команды `/recent [часы] [строк]` (по умолчанию 24 ч, 15 строк), `/night` (12 ч), `/stats`; утром в 07:30 по Белграду приходит дайджест за сутки (`roleradar-digest.timer`). С ноутбука: `ssh NL 'cd /opt/roleradar && sudo -u roleradar npm run cli --silent -- digest 12 --dry'`.
- Известное ограничение файлового хранилища: бот и опрос пишут один JSON из разных процессов. Бот перечитывает файл на каждое обновление, но нажатие кнопки во время цикла опроса (~45 с каждые 15 мин) может быть перезаписано. Лечится переходом на Supabase store.
- journald на VPS ограничен 200 MB (`/etc/systemd/journald.conf.d/cap.conf`, 2026-11-08, по команде Данила).
- Следующие шаги (2026-11-08): смотреть первые дни на шум/порог (`scoreThreshold: 6` в `config/tracks.yaml`); добавлять борды через `npm run probe` + `config/companies.yaml` + rsync; перепроверить Shield AI. Workday и SmartRecruiters с 2026-11-23 читаются; iCIMS (Hyland, Docusign, Avalara, Atlassian) пока нет.

## Предыдущее состояние (2026-11-04)

Как возобновить: в новом чате из `~/Development/RoleRadar` сказать «прочитай docs/HANDOFF.md». Правила работы в `CLAUDE.md`.

## Где что лежит
- `~/Development/RoleRadar`: основной репо, github.com/role-radar/roleradar, приватный, запушен, описание и темы стоят, аватар орг поставлен руками. Переехал сюда 2026-11-04 из ~/Development/github/roleradar (до этого ~/Personal/job-monitor), история git сохранена.
- `site/`: лендинг (index.html EN/ES/RU, CTA = письмо на info@roleradar.work, CNAME). Отдельный репо, один коммит, remote нет, НЕ опубликован.
- Вне git (в .gitignore): `data/` (состояние монитора), `config/resume.md`, `.env`.
- Домен roleradar.work куплен на Spaceship 2026-11-02, пока не настроен.

## Следующие шаги по порядку
1. Опубликовать лендинг. Авторежим не дал создать публичный репо, поэтому команда для Данила:
   `cd ~/Development/RoleRadar/site && gh repo create role-radar/role-radar.github.io --public --source=. --remote=origin --push --description "roleradar.work landing page" --homepage "https://roleradar.work"`
   Затем Settings → Pages → Custom domain roleradar.work.
2. Домен и почта через Cloudflare, ничего не сделано: Add site (Free) → nameservers в Spaceship → DNS без прокси: A @ на 185.199.108.153/109/110/111, CNAME www → role-radar.github.io → Email Routing info@ → личный Gmail → Enforce HTTPS в Pages.
3. Первые три issue, все про надёжность: очередь повторной доставки в Telegram, zod-валидация ответа LLM + статус unscored, учёт токенов и дневной лимит. Всего в GitHub 16 issues с метками.

## Монитор
MVP собран 2026-11-01: адаптеры Greenhouse/Lever/Ashby, 18 бордов, базовый срез 1901 вакансия, фильтр по трекам, Telegram, оценка LLM, задачи trigger.dev. Локально работает с файловым хранилищем. Треки: implementation/support-l3/tpm активны, swe только наблюдение.

Чтобы запустить вживую: личный проект Supabase + миграция, токен BotFather + chat id, ключ Anthropic API, `npx trigger.dev login` + project ref, затем `npm run sync:config` и `npx trigger.dev deploy`.

## Решения
- Нейминг закрыт: RoleRadar / roleradar.work / орг role-radar. Проверено 2026-11-02: орг RoleRadar чужая и пустая, roleradar.app и .tech заняты другими продуктами, в USPTO «joblit»/«roleradar» не найдено одним поиском [UNVERIFIED]. Отвергнуты: joblit, hiregate (живой HR-продукт), dominy, vaka, porque.
- Бренд: `brand/` (мастера PNG, BRAND.md с палитрой navy #0A1A33 / ice #CFE3FF / signal #3B82F6, скрипт нарезки, export/ с аватарами, фавиконами, OG, 12 иконками). Также `docs/STORYBOARD.md`, `docs/STRATEGY.md`, LICENSE MIT.

## Ждёт решения Данила [OPEN]
Стратегия в `docs/STRATEGY.md`, это черновик: категория «список компаний с оценкой совпадения» против шумных алертов; клин для запуска: новоприбывшие в США, языки EN/ES/RU как интерфейс, не как позиционирование; killer-feature #1: пометка требований гражданства/clearance/спонсорства; каналы только LinkedIn и иммигрантские группы; соцсети лишь резервировать; порог эксперимента 20 запросов раннего доступа за 2 недели.

## Заметки
- Social preview репо в Settings не нашёлся, вероятно скрыт для приватных репо [UNVERIFIED].
- Patreon-страницу создавать без галочки 18+ (это пометка взрослого контента).
