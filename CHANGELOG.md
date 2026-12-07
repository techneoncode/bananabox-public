# Changelog

All notable changes to Bananabox are documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [2.4.0] - 2026-12-07

### Added
- **Import JSON** in the Reproduce tab saves the commands of a recipes file exported by someone else, for the tests of the grader run with the same task and test name.
  - Before saving, GitHub Copilot checks the imported commands for anything harmful, and flagged ones are skipped. The request is shown before it is sent.
  - Without Copilot, you decide whether to import them without a check.
- **Make every kickoff required** (`bananabox.requireKickoffs`, off by default): the calendar treats the kick-offs of your promotion as required, even before you register to the module.

### Changed
- The calendar has a **week** and a **day** view drawn as a timetable, with one colour per unit.

### Fixed
- Your group is found again when the project list hides the logins, and its member count is shown.
- Opening a project no longer erases the registration already given by the project list.

## [2.3.0] - 2026-12-01

### Added
- **Defense** rehearsal. A new **Defense** section on the project screen has a **Prepare** button that opens a page where you practise the questions a teacher asks at an Epitech defense, about your own code.
  - GitHub Copilot reads a compact view of your local clone and writes 6 precise questions about real files and functions:
    - walk through the program from `main`
    - how an algorithm works
    - what you would change to add or replace a feature
    - how it is tested
    - what happens on bad input
  - Each question names its file and function. One click opens the code at that line.
  - Answer in your own words, then click **Check my answers**. Each answer gets a verdict (**Solid**, **Partial** or **Shaky**), a short correction, and what the teacher expects to hear.
  - Pick the language of the questions and corrections (**Français** or **English**) on the page, whatever the extension's language.
  - Questions, answers and corrections are kept per project and are still there after a restart.
  - **New questions** look at other functions than the previous set.
- **Reproduce** has two tabs:
  - **Recipes**: everything you configure (scope, Copilot drafts, the build command, each test's scenario and editor).
  - **Results**: the last local run, test by test. A test opens its exit code, the output diff and stderr, and **Open its recipe** takes you back to it.
  - The **Results** tab shows a spinner while tests run, then the number of failures (or of passes).
  - **Run locally** switches to **Results** on its own.

### Changed
- Defense requests are kept small:
  - Only a map of your files and function names, a few function bodies chosen on your machine (always `main`, then the most branching, recursive or dispatching code), and a short excerpt of the subject are sent, with comments and indentation removed.
  - Checking answers sends no code at all: only the question, its answer key and your answer. Unchanged answers are never sent again.
  - As with recipes, every request is shown with its size before it is sent, and identical requests are answered from the cache.
- The Defense page only needs GitHub Copilot to be installed. `bananabox.copilotRecipes` still only controls the Reproduce tab.
- Links from the grader report into Reproduce open the **Recipes** tab on the chosen task.

## [2.2.0] - 2026-12-01

### Added
- **Reproduce** tab: replays the grader's tests on your machine, test by test, in the grader's order. Each test shows what the grader saw, what is prepared on disk, the command run and the expected exit code, then whether your program passes and whether it behaves like the grader. Open it from a project, the report or the comparison.
- **Suggest with Copilot** drafts the command of each grader test from the subject, the test names and the grader's report, with the GitHub Copilot model you pick. Every request is shown before it is sent, and nothing runs until you click Run locally. Turn it off with `bananabox.copilotRecipes`.
- Tests that need files run in a fresh temporary folder built from setup steps (folders, files, permissions including SUID, SGID and sticky bits, links, dates), deleted afterwards.
- Categories the grader does not detail before the final delivery get one test per counted test, described to Copilot by the category's achievement title.
- **Suggest anyway** asks Copilot again for tests that already have a command, for example with another model. **Replace guesses with Copilot** redoes every command guessed from the repository. **Fix with Copilot** corrects recipes that disagree with the grader, using their last local result.
- **Export JSON** opens every recipe of a grader run, with the grader's verdicts and the last local result, in one document to share.

### Changed
- Recipes and check settings are saved in Bananabox's own storage, never in the repository: nothing to add to `.gitignore`. An existing `.bananabox.json` is still read and used as the starting point.
- Run locally runs every task by default, including unsaved drafts as shown. The This task / All tasks choice is kept across restarts.
- The model picker lists only the Copilot models you can choose, Auto first.
- Report: tasks keep the grader's order, and search also matches test names and messages.

### Fixed
- Grader results load again: MyEpitech changed the address of a run's report and the shape of the run list.
- Results are read even when no registration was matched for the project.
- A test printing megabytes (large boards) is judged on its exit code instead of failing with "Output was too large"; only the start of its output is shown.

## [2.1.4] - 2026-11-30

### Added
- Projects: **Locate repo** points Bananabox to a folder where the project's repository is already cloned, instead of cloning it again. Bananabox checks the folder's remote first.
- Settings: `bananabox.timeFormat` picks the 12 or 24-hour clock for every time Bananabox shows. `auto` keeps following the interface language.

### Fixed
- Updates: when the new version cannot replace the running one in place, VS Code now reloads at a quiet moment (after waking up or a long idle period, with no unsaved document) so the update is really applied.
- Agenda: the auto-registration switch stays round in the sidebar.
- Season: "Projects at once" counts the ongoing projects instead of the peak over the whole timeline.

## [2.1.3] - 2026-11-27

### Added
- Sign-in: choose the browser for the Microsoft window. Installed Chrome, Edge, Brave, Chromium and Firefox are detected and shown with their logo.
- Sign-in: paste an access token directly on the page. A copied `Bearer ` prefix is accepted.

### Changed
- Redesigned sign-in page: short steps, a Microsoft / Token switch and a **Stuck?** section. **Expand** opens it in a full tab, guide and sign-in side by side.
- Severity colours are set in one place, the Style Lens colour settings, and the Bananabox views follow them.
- Agenda: in Day view the badge counts the selected day, and days with a session to register get their own dot.

### Fixed
- No more "Firefox is already running" error: a Firefox left open by an earlier sign-in is closed first.
- With Firefox, the session renews in the background again, so you no longer have to sign in every day.
- The project list no longer jumps back to the top when the session renews.
- Agenda and Me no longer open over a project opened from Projects or Home.

## [2.1.2] - 2026-11-25

### Fixed
- Bananabox no longer stays on an endless loading screen after updating to 2.1.1.

## [2.1.1] - 2026-11-25

### Changed
- Updates are considerably faster and smoother. The auto-updater now restarts only Bananabox, without reloading VS Code, at a quiet moment: never during a grader run or a debug session, nor while you are typing. A short countdown tells you first, and **Later** pushes it back by 5 minutes, up to three times.
- Defense reminders are now optional and off by default. Turn them on in **Me** to get the full-screen countdown before a defense, follow-up or midterm.
- New VS Code Marketplace page, with its own overview and current screenshots. The GitHub README is rewritten too.

## [2.1.0] - 2026-11-25

### Added
- CLion plugin: the shared extension code now runs as a CLion 2026.3 plugin. Download the plugin ZIP from the release page; the remote configuration exposes it as `clion_latest`.
- What's new: when an update is required, the update screen lists the changes between your version and the required one, so you see them before the update installs. GitHub release notes are taken from this file.

### Changed
- Packaged icons are smaller and the unused banner is dropped from the VSIX.

## [2.0.2] - 2026-11-24

### Changes
- Agenda: in narrow cards, labels such as "This session is full." wrap inside the card, titles break between words, and a row with many overlapping sessions scrolls sideways.

## [2.0.1] - 2026-11-24

### Changes
- Agenda: free time between sessions now shows as space proportional to its length, labelled with its duration (for example "4h" between a 9:30-12:00 session and a 16:00 session).
- Agenda: sessions that overlap are shown side by side, each card with its own times, instead of one under the other.
- Agenda: in narrow cards, labels such as "This session is full." wrap inside the card, titles break between words, and a row with many overlapping sessions scrolls sideways.

## [2.0.0] - 2026-11-24

### Highlights
- The sidebar is now an app. A tab bar at the bottom takes you to Home, Projects, Agenda and Me, and the sidebar switches to two panes (rail + list | project) when you make it wider than 600px.
- Projects: the project open in this window sits on top; the others are cards you swipe through by In progress, Upcoming and Done, each with a deadline rail and a bar coloured by your last grader score.
- Tap a card for a quick sheet: run the grader, check, subject, repo, open the folder in VS Code, or the arrow to open the project's screen.
- Agenda replaces the separate Calendar view: a week strip, the day's sessions as a list, and a sheet to register, pick a slot or unregister.

### Changes
- Project screen: big rows for Grader, Prepare, Valgrind, History, Subject, Activities and Details, with Check and Run kept above the tab bar. Details is now a set of clear lists.
- Before your first grader run, the Grader page shows the pushed commit that will be graded and warns when your local commit is not pushed.
- Home lists what needs you, the project open here, and the sessions you are registered to.
- Me: account, colours, language, settings, terms and sign out, plus a new "Banana theme" switch (setting `bananabox.bananaTheme`) that paints buttons in the Bananabox colours instead of your VS Code theme's.
- Valgrind only runs on the project open in this window.
- Faster: the last project list is shown at once after a window reload (Open folder), the sidebar no longer redraws when nothing changed, and clicks are no longer lost while data arrives. Lighter animations.
- French times read "2 j 13 h", and counts use singular and plural correctly.

## [1.8.0] - 2026-11-24

### Highlights
- Forbidden functions are now read from the subject too. A subject that allows the whole libC except a list (my_sudo: `getpw*`, `*fork`, `system`...) gives a forbidden list, with wildcards and lists that wrap across lines.
- Calls to a forbidden function are flagged in the "Allowed functions" check of Prepare and underlined in the editor. Your own functions (`my_fork`) are never flagged.
- The panel shows forbidden names apart, as red chips under "Forbidden by the subject". When the subject allows the whole libC, it says so instead of showing an empty list.

### Changes
- Wildcard exceptions such as my_radar's `sfShape_* (except _getLocalBounds and _getGlobalBounds)` join the forbidden list.
- A subject that gives both an allowed and a forbidden list applies both.
- Forbidden calls have no "Allow" button.
- Subjects read by an older version are read once more after the update to get their forbidden list.

## [1.7.1] - 2026-11-23

### Highlights
- Allowed functions are read from far more subjects. Checked against 43 real subjects (projects, bootstraps and C Pool days) read by hand, the extension now finds the same list for every one of them, where it used to find a list for only a few.
- New wordings understood: "Allowed system function(s):", "The only allowed system call for this project is write.", "The whole libC is forbidden, except ...", "You are only allowed to use the my_putchar function", "malloc, free, read and write are the only syscalls allowed.", and French "Fonctions autorisées".
- Long lists such as my_radar's CSFML list are read whole, across page breaks, with wildcards like `sfMusic_*`. Exceptions such as `sfShape_* (except _getLocalBounds and _getGlobalBounds)` stay forbidden.
- Admin dashboard: every chart now lives in a Graphs tab, which replaces the Simple/Advanced switch.

### Changes
- A subject that allows the whole libC except a forbidden list (my_sudo) gives no allowed list, and a "Forbidden functions:" line is never read as allowed.
- A subject that states several lists (my_putchar, then write) allows all of them.
- Every subject is read once more after the update, so projects read by an older version get the new list without any click.

## [1.7.0] - 2026-11-23

### Highlights
- Allowed functions are read from far more subjects. Checked against 43 real subjects (projects, bootstraps and C Pool days) read by hand, the extension now finds the same list for every one of them, where it used to find a list for only a few.
- New wordings understood: "Allowed system function(s):", "The only allowed system call for this project is write.", "The whole libC is forbidden, except ...", "You are only allowed to use the my_putchar function", "malloc, free, read and write are the only syscalls allowed.", and French "Fonctions autorisées".
- Long lists such as my_radar's CSFML list are read whole, across page breaks, with wildcards like `sfMusic_*`. Exceptions such as `sfShape_* (except _getLocalBounds and _getGlobalBounds)` stay forbidden.
- Admin dashboard: every chart now lives in a Graphs tab, which replaces the Simple/Advanced switch.

### Changes
- A subject that allows the whole libC except a forbidden list (my_sudo) gives no allowed list, and a "Forbidden functions:" line is never read as allowed.
- A subject that states several lists (my_putchar, then write) allows all of them.
- Subjects read before this version keep their old list until "Read the subject" is clicked; 1.7.1 reads them again by itself.

## [1.6.0] - 2026-11-23

### Highlights
- Admin dashboard, Promotions tab: people per promotion and per campus, a campus × promotion heatmap, version adoption per promotion, activity per cursus and launches per person.
- Admin dashboard, Admins tab: list, add, re-assign the whoami of and remove administrators with the Cloudflare root token, which is kept in memory only.
- Users list: each person is shown by first name and last-name initial, with promotion, campus and version.
- Bans target one person, a whole promotion or a whole campus. Each ban records the admin who decided, who can hide their name from the banned user.
- The restricted screen explains each ban: who it targets, the reason, who decided, since when, and which features still work.

### Changes
- A person is identified by a hash of the editor's machine id and the OS account UID instead of the OS account name. Bans made by name keep working.
- Once signed in, the extension reports the first name, last-name initial, promotion, cursus and campus. The full name never leaves the machine.

## [1.5.0] - 2026-11-20

### Highlights
- Prepare pages per event: under the deadline and score tiles (sidebar, Home and the project panel), a strip lists the coming events, nearest first: the next follow-up, the mid-term, then the delivery (which also prepares the defense). Each event opens its own Prepare page with its own checks:
  - Follow-up: committed and pushed, build, coding style, allowed functions, no binary.
  - Mid-term: the same, plus valgrind (up to 1 KB leaked) and unit tests that exist, passing or not.
  - Delivery: everything, with passing tests.
  - Style, allowed functions and binary checks only apply to C projects.
- Every check has a checkbox: turn any of them off per event (`bananabox.disabledChecks`).
- New check: no compiled binary (ELF, Mach-O, `.o`, `.a`, `.so`…) may be pushed. A binary listed in `.gitignore` passes.
- The Grader tab now only runs the grader and shows its results.

### For maintainers
- Admin dashboard, Policy tab: drop a `.vsix` (or pick one on disk) to publish it as a GitHub release with the GitHub account signed in to VS Code, which must be able to push to the repository. The API policy and `api.json` then point every install to it.
- Settings, commands, views and stored data now use the `bananabox` prefix instead of `epibox`. Settings, sign-in and saved state are migrated on the first start.

## [1.4.1] - 2026-11-18

### Highlights
- Terms of use: the sign-in page now asks to accept the terms before anything else, and nothing is sent to the API before you accept. The page only shows the link to the terms, a checkbox enabled once the link was opened, and the accept button. Fixes "Accept and continue" doing nothing when signed out.
- Statistics now include the computer account name (what `whoami` prints), so maintainers can ban an account by name. This is described in `docs/terms.md` (FR: `docs/terms.fr.md`) and only starts after you accept.
- Admin dashboard (maintainers only): a new sidebar icon, shown to the accounts listed as admins by the API and protected by an email and password sign-in. It shows animated statistics, the reported accounts, bans per feature, the authorized list, and switches Lens or the My interface off for everyone.

### For maintainers
- Admin accounts now have a `whoami`: required on `POST /v1/admins`, changeable with `PUT /v1/admins/:id`, listed as `admins` in `GET /v1/config`. `GET /v1/stats` returns a 30 day `timeline`. See `docs/remote-control.md`.

## [1.4.0] - 2026-11-18

### Highlights
- New Bananabox API on Cloudflare (Workers + D1). From this version the extension reads its remote policy (feature switches, required version, bans) from the API instead of the GitHub `api.json`. Releases are still published on GitHub.
- Bans are per account and per feature: an account can lose Lens, the MyEpitech integration, or both. The check still runs locally; your account name is never sent.
- Anonymous usage statistics (optional): a random installation ID, the extension version, the launch count and update events. No e-mail, no account name, no project data. A notice is shown once on the first launch after the update and nothing is sent before the next launch. Turn it off with the setting `epibox.anonymousStatistics`, which also deletes the data stored for your installation. Details in `docs/terms.md` (FR: `docs/terms.fr.md`).
- Each statistics write uses a single-use nonce, so a captured request cannot be replayed.

### For maintainers
- REST API v1 documented in `docs/remote-control.md`: `/v1/banned`, `/v1/authorized`, `/v1/policy`, `/v1/stats`, `/v1/versions`, `/v1/updates`.
- Admin accounts (`@epitech.eu` email, hashed password, 12 h session token) and an append-only audit log readable only with the Cloudflare admin token.
- Retention: installations 180 days after the last launch, update history 365 days, audit log 730 days.

### Fixes
- The package no longer ships the `worker/` folder or local `.vsix` files.

Versions up to 1.3.4 keep reading the GitHub `api.json`, which now points to this release, so they update automatically.

## [1.3.4] - 2026-11-18

- Valgrind step always visible in the delivery checklist (project page and sidebar)
- Coding style summary and hover translated ("Aucune violation"), plus the corrections UI, appearance page, dialogs, toasts, status bar and command titles
- Common clang compiler messages translated to French

## [1.3.3] - 2026-11-18

- Warn when a SRC entry of a Makefile is not a file (#7)
- SUSIE sessions now trigger the defense reminders (#4)
- New "Download subject binaries" button in the Subject section (#6)
- Valgrind step in the delivery checklist, using the saved command (#9)
- Coding style messages translated when the extension is in French (#5)

## [1.3.2] - 2026-11-16

Several coding style messages on the same line are now stacked in a bordered box on the cursor line (setting `bananalens.inline.box`), with a coloured hover card. The box is opaque and the inline text comes ahead of GitLens blame.

## [1.3.1] - 2026-11-16

Updates are now served from this repository. The remote configuration (api.json) lives here; older installs are moved over by the legacy endpoint.

