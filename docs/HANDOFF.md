# HANDOFF: состояние на 2026-11-23

## Ревью надёжности (2026-12-24)
Данил попросил проверить критичные узлы после ложных минусов оценщика («нет CS-диплома», «нет банковского опыта»).
- **Сделано и выкачено:**
  - Факты для оценщика: блок «Screening facts» в начале `config/resume.md` (грин-карта, переезд в любой город США, диплом, домены, код с ИИ-агентами с 2024 нейтрально, решение Данила). В `score.ts` портрета кандидата больше нет, запрос велит не писать минусы, противоречащие блоку. Проверка на 8 вакансиях: ложные минусы ушли, настоящие остались. Оценка с нечисловым `score` теперь ошибка, а не тихий NaN.
  - Потеря карточек: 11 вакансий прошли порог, но так и не ушли в Telegram (9 ещё открыты). Причина неустановима: журнал `Storage=volatile`, живёт около суток. Вероятнее всего сбой `sendMessage` (сервер регулярно теряет api.telegram.org, ETIMEDOUT), который ронял весь цикл, а вакансия уже числилась виденной. Исправления: `Telegram.call` с таймаутом 20 с и повторами (сеть, 429, 5xx); ошибка одной вакансии не роняет цикл; «исходящие» в начале каждого цикла досылают совпадения в статусе new без message id, выше порога, открытые, за 21 день (до 10 за цикл); доставка широкого поиска по одной. 9 потерянных досланы 2026-12-24 11:49 UTC.
  - Сторож: упавший цикл за 10 минут; `data/health.json` (пишет опрос: неотправленные карточки и пропущенные вакансии).
  - `FileStore.save`: временный файл с pid процесса (общий `state.json.tmp` давал ENOENT 2026-12-23 и мог склеить две записи).
- **База на SQLite (2026-12-24, выкачено):** `src/store/sqlite.ts` (встроенный `node:sqlite`, WAL, `busy_timeout` 30 с), `STORE=sqlite`, файл `data/roleradar.db` (41 МБ). Каждый вызов пишет только свои строки, поэтому отметки бота и `prep mark` во время опроса больше не затираются (проверено на копии: отметка посреди цикла сохранилась). Опрос: 35 с CPU и 2:49 вместо ~6 мин CPU и 8,5 мин. Перенос: `migrate:sqlite` (id совпадений сохранены, на них кнопки в Telegram); старый файл `data/state.json.bak-2026-12-24-sqlite`. Бэкап: `backup` + `roleradar-backup.timer` (04:10 Белград, gzip ~10 МБ, 7 копий в `data/backups/`), сторож ругается, если копии нет 2 дня. Компании, убранные из `companies.yaml` или переехавшие на другую ATS, выключаются (Cribl: greenhouse → ashby).
- **Важно про `.env`:** на сервер он приходит из локальной папки через rsync (не исключён). Правка `.env` только на сервере живёт до следующего деплоя: 2026-12-24 так вернулся `STORE=file`; теперь FileStore отказывается стартовать без `state.json` рядом с `roleradar.db`.
- **Резюме для оценщика** генерирует Job_US: `python3 tools/build_resume.py --scorer --deploy` (мастер-резюме, все строки навыков, блок фактов из `Job_US/tools/scorer_facts.md`, без контактов); обычная полная сборка пишет его локально и подсказывает задеплоить.
- **Мелочи из ревью, сделано:** элемент очереди пакетов с исчерпанными попытками и истёкшей арендой помечается failed; `prep_runner` выбрасывает отчёт по удалённому из очереди элементу; в журнал опроса пишутся только доски с новыми вакансиями и ошибки (журнал volatile, так он живёт дольше суток).
- **Карточки:** строка «📌 Already applied here» по совпадениям компании в статусе applied.
- **Потом в тот же день:** бэкапы хранятся 30 дней (~300 МБ); команда `rescore <компания> [--dry]` оценивает совпадения, не дошедшие до Telegram (молчаливое первое чтение доски, переезд на другую ATS), и шлёт прошедшие порог (Cribl: 3 карточки Solutions Engineer); у выключенной доски вакансии закрываются (иначе висели «открытыми» и попадали в выборки: 2 старые карточки Cribl с Greenhouse ушли и удалены). Чистка сервера: ноябрьские JSON-бэкапы, apt-кеш, журналы netdata (сентябрь, netdata не установлен) и образа (апрель), ~0,5 ГБ; JSON перед переездом лежит сжатым `data/state.json.bak-2026-12-24-sqlite.gz`. Раннер TriageAI и Outline на сервере не наши, не трогать.

## Широкий поиск и трек по навыкам (2026-12-14)
Задача Данила: закрыть пробел против WonsultingAI God Mode (широкая база вакансий США) и не терять вакансии с нестандартным названием, которые подходят по навыкам.
- **Список досок** (`src/discover/boards.ts`, `npm run cli -- discover`): из бесплатных публичных списков берём только адреса досок компаний: SimplifyJobs (new grad и стажировки, `listings.json`), datakit457/ats-company-slugs, ссылки в комментариях Hacker News за 90 дней (Algolia API). Агрегаторы как источник вакансий по-прежнему не парсим: сами вакансии читаются с доски компании. `data/boards.json`, обновление раз в неделю из `sweep`. На 2026-12-14: 2681 доска вне `companies.yaml` (Greenhouse 962, Ashby 1128, Lever 375, SmartRecruiters 216). Workday (~1700 досок в тех же списках) не читаем: список без описаний и 429 на частые запросы. Common Crawl index отвечал 504, не используется.
- **Проход** (`src/discover/sweep.ts`, `roleradar-sweep.timer` каждые 2 ч): тёплые доски (совпадение за 30 дней) на каждом запуске, холодные срезами по 350 (`SWEEP_COLD_PER_RUN`), каждая примерно раз в сутки. Первое чтение доски смотрит только вакансии за 14 дней (`SWEEP_BACKFILL_DAYS`). Треки прохода: `SWEEP_TRACKS` (по умолчанию implementation, skills, support-l3, entry). Оценка LLM с дневным лимитом `SWEEP_SCORE_CAP` (400; ~$0.0002 за оценку, ключ OpenRouter $5/мес, на 2026-12-14 потрачено $0.14 за месяц); неоценённые совпадения не помечаются просмотренными и ждут следующего дня. Просмотренные id в `data/sweep-seen.json`, счётчик в `data/sweep-budget.json`.
- **Передача в опрос**: проход не пишет `state.json` (там пишут опрос и бот). Прошедшие порог вакансии ложатся в `data/sweep-inbox.json` (lock-каталог), опрос в начале цикла берёт лучшие 6 (`SWEEP_ALERTS_PER_CYCLE`), сохраняет компанию неактивной (`source: discovery`, опрос её доску не читает) и только эту вакансию, шлёт обычную карточку с кнопками и строкой «🛰 New company from the wide search». Только файловый store.
- **Трек skills** (`config/tracks.yaml`, поле `description` в треке, `skillGroups` в `src/filter.ts`): название любое, кроме явно чужих семейств и ролей, которые судят другие треки; описание должно задеть группу `ai` и ещё минимум две из integration, customer, operations, automation. Порог LLM 7. Стоит последним, поэтому трек по названию побеждает. Workday-вакансии с названием вне треков ради него не дочитываются. Калибровка 2026-12-14 на наших 166 досках: 310 открытых вакансий только по навыкам. По её итогам в implementation добавлены Customer Engineer, Field Engineer, GTM Engineer, Applied AI Engineer, AI Enablement/Deployment Engineer, Agent Builder/Engineer, Deployed Architect, Automation Engineer, Technical Architect/Specialist.
- Пробный прогон 2026-12-14 по всем доскам без LLM: 2590 прочитано, 171 тыс. открытых, 34 тыс. за 14 дней, 896 совпадений (implementation 251, skills 130, support-l3 94, entry 421), у 356 досок первое совпадение.
- Команды: `discover [--dry]`, `sweep [--dry] [--all] [--no-score]`, `boards`. Логи: `ssh NL journalctl -u roleradar-sweep -f`.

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
- Монитор работает на VPS `NL` (ssh-алиас, Ubuntu 22.04, 1 CPU, 3.4 GB RAM, диск 20 GB и тесный: ~5 GB свободно, рядом крутится запасной GitHub runner). Без Supabase и trigger.dev: с 2026-12-24 `STORE=sqlite`, состояние в `/opt/roleradar/data/roleradar.db` (до того `STORE=file`, `data/state.json`).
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
