# How we work

- `main` on GitHub is the source of truth. Nobody pushes to it directly.
- Every change gets its own branch (`feat/...`, `fix/...`, `docs/...`) and a pull request.
- Fontez reviews and merges the pull request.
- After a merge, update local `main`: `git switch main && git pull`.
