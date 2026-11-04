# HANDOFF: состояние на 2026-11-04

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
