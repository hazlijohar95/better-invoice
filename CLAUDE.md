# Working on this project

## "Go get it all done"

When I say this, or something close to it, take the work all the way to production without asking at each step:

1. **Review** your own diff against `master` for bugs, security problems and leftovers, and fix what you find.
2. **Check**: `pnpm run check` has to pass.
3. **PR**: commit, push the branch and open a pull request to `master`. The repository is public, so leave out secrets, people's data and security problems that aren't fixed yet.
4. **Merge** it with a merge commit, once it has no conflicts and its checks, if any, pass.
5. **Deploy** `master` by `docs/deploy.md`: new migrations first, then the build with `BASE_URL=https://better-accountant.com`. Skip this when nothing that's deployed has changed, such as for docs.
6. **Verify** the live site without changing anyone's data, and tell me what's live and what you couldn't check.

Stop and ask only when a check fails and you can't fix it, when a step would delete or overwrite people's data, or when production runs something that isn't in `master`.

Without those words, ask before you merge or deploy.
