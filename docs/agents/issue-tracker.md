# GitHub Issues

Use `gh` in this checkout for widget issues and specs. Before creating
the first issue in a session, verify that `gh repo view --json nameWithOwner`
returns `Evolve-Next/es-chat-widget`. Follow `AGENTS.md` for API changes.

- Publish with `gh issue create --title "..." --body-file -`.
- Fetch with `gh issue view <number> --json number,title,body,labels,comments`.
- List open issues with `gh issue list --state open`. Filter with `--label`.
- Change labels with `gh issue edit <number> --add-label` or `--remove-label`.
- Explain the resolution with `gh issue comment` before `gh issue close`.
- Use GitHub sub-issues and blocking dependencies. If unavailable, put
  `Part of #<parent>` and `Blocked by: #<number>` in the child issue body.

**PRs as a request surface: no.**
