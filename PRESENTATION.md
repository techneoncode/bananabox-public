# Bananabox

**Everything an Epitech student needs to ship a project, in one place, inside their code editor.**

---

## 1. The problem

An Epitech student juggles many tools to deliver a single project:

- The **intranet** to find the subject, the deadline and the sessions to attend.
- **My Epitech** to run the grader, read the results and count the tokens left.
- A **coding style checker** that only runs from the terminal.
- A **calendar** to remember follow-ups, midterms and defenses.
- Their own memory to know which functions the subject allows, which files must be delivered, and whether the code they pushed is the code they tested.

Every switch costs time and attention, usually close to a deadline. Worse, mistakes are expensive: a grader run costs a token, and a token wasted on a forgotten file or a forbidden function cannot be recovered. A missed defense is worse still.

## 2. The answer

Bananabox brings all of this into the editor the student already works in. They open their project folder and Bananabox recognises it, then shows where they stand: what is due, what is booked, how the last grader run went, and whether the next one is worth a token.

**One promise: the student never has to leave the editor to know where they stand.**

It works in **VS Code** and in **CLion**, in **English and French**, and it is free and open source.

## 3. What Bananabox does

### Home: what needs you today
A single screen that answers "what should I do now?". It lists what needs the student's attention, the project open in the current window, and the sessions they are registered to.

### Projects at a glance
- Every project with its **deadline, best score and tokens left**.
- The project currently open is always on top. The others are sorted into **In progress, Upcoming and Done**.
- Each project shows a time bar to its deadline, coloured by the last grader score, so a student sees in one look which project is at risk.
- One tap gives the essentials: run the grader, run the checks, open the subject, open the repository, or open the folder.
- A **Locate repo** button finds the project's folder on the computer.

### The project screen
Everything about one project in one place: the grader, the preparation checklist, memory checks, score history, the subject, the related activities, and the project details (group, repository, dates).

### Grader without the browser
- Run the grader directly from the editor.
- Read each failing task clearly, compare attempts, and follow the score over time on a chart.
- Before spending a token, Bananabox shows **exactly which commit will be graded** and warns when the student's latest work is not pushed yet. This is the most common way students waste a token, and Bananabox prevents it.

### Checks before you spend a token
Bananabox runs, on the student's own machine, the checks that usually make a grader run fail:

- **Coding style**: are there style errors?
- **Build**: does the project compile?
- **Local tests**: do the unit tests pass?
- **Required files**: is everything the subject asks for delivered?
- **Allowed and forbidden functions**: Bananabox reads the subject itself and extracts the list of functions the student may or may not use. Calls to a forbidden function are flagged and underlined in the code. This was validated by hand against 43 real subjects, with the same result on every one.
- **No compiled files pushed**: binaries that should never be in the repository are caught.
- **Memory leaks**: an optional memory check for the project in progress.

### Preparation per milestone
Each project has several milestones, and each one has different expectations. Bananabox lists the coming ones, nearest first, and gives each its own checklist:

- **Follow-up**: code committed and pushed, builds, clean style, allowed functions only, no binary.
- **Midterm**: the same, plus memory checks and the presence of unit tests.
- **Final delivery**: everything, with passing tests.

Any check can be turned off for a given milestone when it does not apply.

### Agenda
- The student's week at a glance: sessions, free time between them, and overlapping sessions shown side by side.
- **Register, pick a time slot or unregister in one tap**, without opening the intranet.
- Optional **automatic registration**, so a student never misses a session they need.
- Days with a session still to register are clearly marked.

### Defense reminders
An optional, hard-to-miss **full-screen countdown 60, 30 and 15 minutes** before a defense, follow-up or midterm. It is off by default, the student turns it on in a single switch, and acknowledges it with a keyboard shortcut.

### Coding style as you type
- Style errors appear directly in the code while the student types, translated into French when the interface is in French.
- Bananabox proposes **corrections the student reviews before they apply**: nothing changes in their code without their consent.
- Works even without signing in.

### Personal space ("Me")
Account, language, colours, time format, an optional Bananabox colour theme, reminders, terms of use and sign out, all in one place.

### Easy sign-in
Students sign in with their usual school Microsoft account, in the browser of their choice. A help section and a guide side by side cover the cases where sign-in gets stuck, and the session renews by itself in the background.

### Smooth updates
Bananabox updates itself at a quiet moment: never during a grader run or while the student is typing. A short countdown warns first, the student can postpone it, and the update screen lists what changed before it installs.

## 4. Built for trust

- **Privacy is part of the product.** Bananabox does not read the student's code, projects, files, grades or messages. Credentials never leave the computer. Nothing is sent before the student accepts the terms of use, and those terms are written in plain language in English and French.
- **The student stays in control.** Code corrections, automatic registration and reminders are always opt-in.
- **Independent and transparent.** Bananabox is open source under the MIT license, made by students for students, and does not claim to be an official Epitech tool.
- **Both languages are equal.** Every screen ships in English and French; French is never an afterthought.

## 5. Operating the product

Bananabox comes with a private maintainer dashboard that gives the team:

- **Usage statistics**: adoption per promotion, per campus and per version, and activity over time.
- **Remote control**: turn a feature on or off for everyone, require a minimum version, and publish a new release in a few clicks.
- **Moderation**: restrict a person, a promotion or a campus if needed, with the reason explained clearly to the person affected.
- **An audit trail** of every administrative action.

This means problems can be contained within minutes, without waiting for every student to update.

## 6. Why it is a good project

1. **It solves a real, daily pain.** Students switch between four or five tools for every project, under deadline pressure. Bananabox gathers them in the one place they already spend their day.
2. **It saves something that cannot be bought back.** Grader tokens are limited. Every check Bananabox runs before a grader run is a token a student does not waste.
3. **It prevents costly mistakes.** Unpushed code, a forbidden function, a missing file, a forgotten defense: each one is caught before it hurts the student's grade.
4. **It respects its users.** Strong, visible privacy commitments and opt-in features build the trust a student tool needs to spread by word of mouth.
5. **It reaches students where they are.** Available on the two editors students use (VS Code and CLion), in both of their languages, free.
6. **It is mature and moving fast.** 18 releases between mid and late November 2026 alone, a major redesign in version 2.0, a second editor supported since 2.1, and a steady rhythm of improvements driven by real student needs.
7. **It is under control.** Remote switches, a required-version policy and a maintainer dashboard let the team run the product safely at the scale of a whole school.

## 7. In one sentence

**Bananabox turns the editor into the student's cockpit: deadlines, grader, checks, agenda and coding style in one place, so students spend their time building projects instead of chasing information.**
