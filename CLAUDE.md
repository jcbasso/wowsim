# WoW Forever simulator

A static site: `index.html` contains the page and the simulator, the `*.json` files the game data. Published from `main` by GitHub Pages at https://jcbasso.github.io/wowsim/. It builds on [wowsims/forever](https://github.com/wowsims/forever) and adds levelling BiS lists and an upgrade roadmap.

**For every change, follow the `wowsim-ship` skill**: add a check for it, run `node tests/run.mjs`, push only if everything passes, then run `node tests/run.mjs --live`.

Work that is left, in order, with how to do it: `ROADMAP.md`.
