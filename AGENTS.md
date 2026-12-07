# Wherever - Agent Guidelines

Welcome, agent! When working on this codebase, please observe the following practices:

## 1. Always Create a Changeset When Done
This project uses `@changesets/cli` for versioning and package publishing. 
- After completing any implementation, feature, or bug fix, **always generate a changeset**.
- To generate a changeset, run:
  ```bash
  pnpm changeset
  ```
- Alternatively, you can create a custom changeset markdown file in `.changeset/` named randomly (or look at existing ones), containing:
  ```markdown
  ---
  "wherever-dev": patch
  ---

  <Good description of what was done>
  ```
- **Changeset Package Mapping Rules:**
  - For **web** and **server** changes, set `"wherever-dev": <bump-type>`.
  - Only for **extension** changes (`extension/`) do we set `"@wherever-dev/pi": <bump-type>`.
  - **Never** use `"@wherever-dev/web"`, as the `web` package is private and its built artifacts are included/served directly by `wherever-dev`.

## 2. Document Your Changes
If you modify APIs, protocols, or core behaviors, update `CONTEXT.md` or any relevant files under `docs/` so subsequent sessions stay perfectly aligned.

## 3. Never Stage or Commit Changes unless Explicitly Asked
Do not run `git add` or stage files, and never create a commit yourself unless the user explicitly asks you to do so. Leave all changed files unstaged in the working directory.

## 4. Never Revert or Perform Destructive Operations Without Asking
- If the user asks to "revert to the last working state", clarify which specific visual or logical state they want to restore.
- Never discard or stash code changes, and never do broad git reverts unless explicitly asked or confirmed by the user. Always err on the side of preserving progress.

## 5. Shipping

What "ship it" means here (the global rule in the user's AGENTS.md says when to cascade):

- Release: add a changeset (mapping rules in section 1), push to `main`, then merge the "Version Packages" PR.
- Consumers:
  - `../my-boxes` pins the wherever source in `flake.nix` (input pinned to the `wherever-dev@<version>` tag, with a dated comment saying what changed) and carries its `pnpmDepsHash`. Bump it on every release that changes `wherever-dev` (server or web).
  - `nixos-modules` packages `@wherever-dev/pi` for terminal sessions (`pkgs/wherever-dev-pi.nix`). Bump it only when `@wherever-dev/pi` (`extension/`) got a new version; otherwise note in the my-boxes comment that nixos-modules is unchanged.
  - When the release also moved `@shipmates/pi`, the `nixos-modules` bump for `shipmates-pi` goes into the same my-boxes commit (see shipmates' Shipping section).
- Deploy: the user runs `nix run .#converge -- telemaque` from `../my-boxes`. Never run it yourself: it restarts wherever and every session in it, yours included. End by giving the user that command.
