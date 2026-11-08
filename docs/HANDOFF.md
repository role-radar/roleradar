# HANDOFF: состояние на 2026-11-08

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
- Следующие шаги: смотреть первые дни на шум/порог (`scoreThreshold: 6` в `config/tracks.yaml`); добавлять борды через `npm run probe` + `config/companies.yaml` + rsync; перепроверить Shield AI; Workday-компании (Rapid7, Malwarebytes, Hyland, Rubrik-подобные) по-прежнему вне охвата.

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
