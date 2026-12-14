# HANDOFF: управление RoleRadar через Telegram-бота (2026-11-09)

Отдельный хэндофф по одной задаче. Общий хэндофф проекта: `/Users/danil/Development/RoleRadar/docs/HANDOFF.md` (не трогался).

## Задача (запрос Данила, 2026-11-09 утро)
«Давай настроим управление. Сбор отчётов, дополнительные ответы на вопросы через телеграм-бота, чтобы бот мог ответить, например, сколько всего вакансий было просканировано за какой-то промежуток времени.»

## Что сделано
- Ничего в коде. Прошлый чат не начал задачу (истёк логин), этот чат только прочитал контекст и записал этот файл.
- Изучено текущее состояние бота (см. ниже), чтобы следующий чат начал сразу с проектирования.

## Что есть сейчас (по коду, 2026-11-09)
- `/Users/danil/Development/RoleRadar/src/bot.ts`: `handleUpdate` разбирает команды `/start` `/help`, `/recent [часы] [строк]`, `/night`, `/stats` и кнопки Applied/Skip (`m:<id>:applied|skipped`). Long polling, на VPS сервис `roleradar-bot`.
- `/Users/danil/Development/RoleRadar/src/core/digest.ts`: `buildDigest(store, hours, limit)` считает только **совпадения** (matches) за окно, не просканированные вакансии.
- `/stats` считает matches по статусам, без окна времени.
- Данные для «сколько просканировано»: `PollRun` в `/Users/danil/Development/RoleRadar/src/types.ts` (`companyId, startedAt, ok, jobsSeen, jobsNew, error`), пишется на каждый борд в каждом цикле (`logRun`, `/Users/danil/Development/RoleRadar/src/store/file.ts`).
- **Ограничение, важно для задачи**: файловый store обрезает `runs` до 3000 записей (`file.ts`, ~строка 137). При 97 бордах × 4 цикла в час это ~388 записей в час, то есть история прогонов живёт всего ~7–8 часов. Вопрос «сколько просканировано за неделю» на текущих данных не ответить. Вакансии (`jobs`) хранятся дольше, но закрытые несовпавшие старше 30 дней удаляются.

## На чём остановились / что в процессе
Остановились до проектирования. Набросок для обсуждения (не согласован):
1. Хранить агрегаты вместо сырых прогонов: дневные (или почасовые) счётчики `boardsPolled, jobsSeen, jobsNew, matches, scored, errors` в state.json. Места мало, история на месяцы.
2. Новые команды бота, например `/scanned [часы|дни]`, `/report [период]`, `/errors`, `/boards`; расширить `/stats` окном времени.
3. Вопросы свободным текстом («сколько вакансий за 3 дня по треку support?»): через ту же модель OpenRouter (GLM 5.3 Flash), которая отвечает по агрегатам/выборке из store. Дёшево, но нужен лимит на запросы.
4. Отчёты по расписанию: уже есть утренний дайджест 07:30 Белград (`roleradar-digest.timer`); можно добавить недельный отчёт.
5. Учесть известную гонку: бот и опрос пишут один JSON. Новые команды только читают, это безопасно; запись агрегатов делать в процессе опроса.

## Ждёт решения или ответа Данила [OPEN]
- Какие вопросы бот должен уметь: только фиксированные команды или ещё свободный текст через LLM?
- Какие отчёты и как часто: хватает утреннего дайджеста или нужен недельный/по запросу?
- Глубина истории для «сколько просканировано»: неделя, месяц, всё время?
- Оставляем файловое хранилище или переходим на Supabase (решило бы и гонку записи)?
- Отдельно, из прошлого чата: выбрать вакансии из первой пятёрки (Agiloft, Samsara, BigID, Planhat, Affirm) для сопроводительных. Шортлист: `/Users/danil/Personal/relocation-us/research/2026-11-08_fresh-roles-scan.md`.

## Где лежат файлы
- Репо: `/Users/danil/Development/RoleRadar` (github.com/role-radar/roleradar, последний коммит dfa6626).
- Бот: `/Users/danil/Development/RoleRadar/src/bot.ts`
- Дайджест: `/Users/danil/Development/RoleRadar/src/core/digest.ts`
- Хранилище: `/Users/danil/Development/RoleRadar/src/store/file.ts`, `/Users/danil/Development/RoleRadar/src/store/types.ts`, `/Users/danil/Development/RoleRadar/src/store/supabase.ts`
- Типы: `/Users/danil/Development/RoleRadar/src/types.ts`
- CLI: `/Users/danil/Development/RoleRadar/src/cli.ts`
- Деплой и юниты: `/Users/danil/Development/RoleRadar/deploy/` (README.md с rsync и рестартом)
- Конфиг: `/Users/danil/Development/RoleRadar/config/tracks.yaml`, `/Users/danil/Development/RoleRadar/config/companies.yaml`
- Общий хэндофф: `/Users/danil/Development/RoleRadar/docs/HANDOFF.md`; хэндофф переезда: `/Users/danil/Personal/relocation-us/plan/HANDOFF.md`
- На VPS (ssh-алиас `NL`, ключ `~/.ssh/vpnvps` через `ssh-add`): код `/opt/roleradar`, состояние `/opt/roleradar/data/state.json`, секреты в `/opt/roleradar/.env`.

## Правила, которые Данил давал
- Говорить с Данилом по-русски; код, комментарии, коммиты на английском.
- Коммитить и пушить только по команде Данила. Ничего не отправлять наружу без команды.
- Чужие HANDOFF.md не трогать и не перезаписывать (в частности `/Users/danil/reel-kit/HANDOFF.md`); хэндофф по задаче писать отдельным файлом.
- Секреты только в `.env` (локально и на VPS), не в репо и не в хэндоффах.
- RoleRadar и relocation-us личные, ничего из Leadhype/Yeda туда не тащить.
- Диск на VPS тесный: не раздувать state.json, journald ограничен 200 MB.
- Цены и факты помечать [VERIFIED]/[UNVERIFIED]/[OPEN], не выдумывать.
